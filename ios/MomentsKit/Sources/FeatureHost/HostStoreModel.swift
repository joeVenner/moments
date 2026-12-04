import Foundation
import MomentsAPI
import MomentsDomain
import Observation
import OSLog

/// What the App Store sells for hosting. The ids are App Store Connect's.
public enum HostCatalog {
    public static let extraEventID = "moments.extra_event"
    /// Smallest first.
    public static let plans: [(id: String, guests: Int)] = [
        ("moments.host_50", 50), ("moments.host_150", 150), ("moments.host_300", 300), ("moments.host_600", 600),
    ]
    public static var allIDs: [String] { plans.map(\.id) + [extraEventID] }
}

/// A product as the App Store describes it for this storefront.
public struct StoreProduct: Sendable, Hashable, Identifiable {
    public let id: String
    /// Localized, with currency, e.g. "$14.99".
    public let displayPrice: String

    public init(id: String, displayPrice: String) {
        self.id = id
        self.displayPrice = displayPrice
    }
}

/// A verified App Store transaction the server hasn't confirmed yet.
public struct StorePurchase: Sendable {
    public let transactionID: String
    public let productID: String
    /// The host it was bought for (nil: bought without one).
    public let appAccountToken: UUID?
    /// Tells the App Store the purchase was delivered. Only after the
    /// server has it: a consumable finished early is lost.
    public let finish: @Sendable () async -> Void

    public init(transactionID: String, productID: String, appAccountToken: UUID?, finish: @escaping @Sendable () async -> Void) {
        self.transactionID = transactionID
        self.productID = productID
        self.appAccountToken = appAccountToken
        self.finish = finish
    }
}

public enum StorePurchaseResult: Sendable {
    case purchased(StorePurchase)
    /// Waiting for an approval (Ask to Buy, bank): it arrives later through `updates()`.
    case pending
    case cancelled
}

/// StoreKit, as the model needs it (the app implements it; tests fake it).
public protocol PurchaseProvider: Sendable {
    func products(ids: [String]) async throws -> [StoreProduct]
    func purchase(productID: String, appAccountToken: UUID) async throws -> StorePurchaseResult
    /// Verified transactions not yet finished.
    func unfinished() async -> [StorePurchase]
    /// The subscriptions this Apple ID holds now (for Restore).
    func current() async -> [StorePurchase]
    /// Verified transactions as they arrive: renewals, approvals, purchases made elsewhere.
    func updates() -> AsyncStream<StorePurchase>
    /// Asks the App Store to refresh this Apple ID's purchases (Restore; may ask for the password).
    func sync() async throws
}

/// Buying and restoring hosting, for a host signed in with Apple.
///
/// The server decides what a purchase is worth: every transaction is
/// reported to it, and finished only once it answers with the plan. One
/// that can't be reported now (offline, Apple slow to know it) stays
/// unfinished and is reported again at the next launch or foreground.
@MainActor @Observable
public final class HostStoreModel {
    public enum Notice: Equatable, Sendable {
        /// Bought; waiting for an approval (Ask to Buy).
        case pending
        /// Paid, but the server couldn't confirm yet: it will, without paying again.
        case confirming
        /// This Apple ID's subscription belongs to another Moments account.
        case notYours
        /// An Extra event needs a plan first.
        case planRequired
        /// Restore found nothing to restore.
        case nothingToRestore
        /// Paid, not confirmed yet because the phone is offline.
        case offline
        /// Paid, but the session ended before the server heard: sign in again.
        case signInAgain
        /// The App Store refused or couldn't complete the purchase.
        case failed
    }

    public private(set) var products: [String: StoreProduct] = [:]
    public private(set) var isLoadingProducts = false
    /// The last load failed (offline, or the App Store has no products for this build).
    public private(set) var didFailLoadingProducts = false
    /// The product being bought, or nil.
    public private(set) var purchasingID: String?
    public private(set) var isRestoring = false
    /// The host asked to check an unconfirmed purchase again.
    public private(set) var isConfirming = false
    public private(set) var notice: Notice?

    /// Whether this host can buy at all (false for the operator and signed out).
    public var canPurchase: Bool { account.purchaseToken != nil }
    public var isBusy: Bool { purchasingID != nil || isRestoring || isConfirming }
    /// A purchase is paid for but the server hasn't confirmed it yet: buying
    /// again now would charge twice.
    public var hasUnconfirmedPurchase: Bool { !unconfirmed.isEmpty }
    public var canBuy: Bool { canPurchase && !isBusy && !hasUnconfirmedPurchase }
    /// What to tell the host now: the last answer, or that a paid purchase is
    /// still being confirmed. A report made in the background says nothing
    /// when it fails, and buying stays closed: this is the reason shown.
    public var statusNotice: Notice? { notice ?? (hasUnconfirmedPurchase ? .confirming : nil) }

    @ObservationIgnored private let provider: any PurchaseProvider
    @ObservationIgnored private let service: any HostService
    @ObservationIgnored private let account: HostAccount
    /// Called with the plan the server answered, after any confirmed purchase.
    @ObservationIgnored public var onPlanChanged: (@MainActor (HostPlan?) -> Void)?
    /// Dealt with for good this launch: confirmed, or someone else's.
    @ObservationIgnored private var settled: Set<String> = []
    /// Paid for, not yet confirmed by the server.
    private var unconfirmed: Set<String> = []
    /// Being reported right now (two refreshes can overlap).
    @ObservationIgnored private var inFlight: Set<String> = []
    /// When an unconfirmed one may be reported again: the server limits reports per session.
    @ObservationIgnored private var nextTry: [String: Date] = [:]
    @ObservationIgnored private let now: @Sendable () -> Date
    /// The host the notice and the unconfirmed purchases belong to.
    @ObservationIgnored private var owner: UUID?
    /// Between two background reports of the same transaction.
    static let retryInterval: TimeInterval = 30
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private let logger = Logger(subsystem: "moments", category: "host-store")

    public init(
        provider: any PurchaseProvider, service: any HostService, account: HostAccount,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.provider = provider
        self.service = service
        self.account = account
        self.now = now
    }

    /// Another host (or none) is signed in since last time: what was shown
    /// and what was waiting is not theirs.
    private func scopeToAccount() {
        guard owner != account.purchaseToken else { return }
        owner = account.purchaseToken
        notice = nil
        unconfirmed = []
        nextTry = [:]
    }

    /// Starts listening for transactions (once, at launch). Safe to call again.
    public func start() {
        guard listener == nil else { return }
        let updates = provider.updates()
        listener = Task { [weak self] in
            for await purchase in updates {
                await self?.report(purchase)
            }
        }
    }

    /// Learns who is signed in, then reports anything left unfinished.
    /// Call when the Hosting tab appears and when the app comes forward.
    public func refresh() async {
        await account.loadPurchaseToken()
        scopeToAccount()
        guard canPurchase else { return }
        for purchase in await unfinishedPurchases() { await report(purchase) }
    }

    /// What the App Store still holds unfinished. A purchase that is no
    /// longer among them (refunded, finished elsewhere) has nothing left to
    /// confirm: waiting for it would keep buying closed for good.
    private func unfinishedPurchases() async -> [StorePurchase] {
        let asked = account.purchaseToken
        let purchases = await provider.unfinished()
        if asked == account.purchaseToken, asked == owner {
            unconfirmed.formIntersection(purchases.map(\.transactionID))
        }
        return purchases
    }

    public func loadProducts() async {
        guard canPurchase, !isLoadingProducts, products.count < HostCatalog.allIDs.count else { return }
        isLoadingProducts = true
        defer { isLoadingProducts = false }
        do {
            let loaded = try await provider.products(ids: HostCatalog.allIDs)
            products = Dictionary(loaded.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            didFailLoadingProducts = products.isEmpty
        } catch {
            didFailLoadingProducts = true
            logger.notice("products not loaded: \(String(describing: type(of: error)), privacy: .public)")
        }
    }

    public func buy(_ productID: String) async {
        scopeToAccount()
        guard canBuy, let token = account.purchaseToken else { return }
        purchasingID = productID
        notice = nil
        defer { purchasingID = nil }
        do {
            switch try await provider.purchase(productID: productID, appAccountToken: token) {
            case let .purchased(purchase): notice = await report(purchase, isExplicit: true)
            case .pending: notice = .pending
            case .cancelled: break
            }
        } catch is CancellationError {
            return
        } catch {
            logger.notice("purchase failed: \(String(describing: type(of: error)), privacy: .public)")
            notice = .failed
        }
    }

    /// Restore purchases: refreshes from the App Store and reports this
    /// host's subscriptions again.
    public func restore() async {
        scopeToAccount()
        guard !isBusy, canPurchase else { return }
        isRestoring = true
        notice = nil
        defer { isRestoring = false }
        do {
            try await provider.sync()
        } catch is CancellationError {
            return
        } catch {
            // The host closed the App Store sign-in, or it is unreachable:
            // what the phone already knows is still worth reporting.
            logger.notice("store sync failed: \(String(describing: type(of: error)), privacy: .public)")
        }
        let found = await provider.current() + provider.unfinished()
        var seen: Set<String> = []
        var result: Notice? = .nothingToRestore
        for purchase in found where seen.insert(purchase.transactionID).inserted {
            let outcome = await report(purchase, isExplicit: true)
            // One success is the answer; else the most telling refusal.
            if outcome == nil { result = nil } else if result == .nothingToRestore { result = outcome }
        }
        notice = result
    }

    /// Reports what is still unconfirmed again, now: the host asked, so the
    /// wait between background reports doesn't apply.
    public func confirmNow() async {
        scopeToAccount()
        guard !isBusy, canPurchase else { return }
        let asked = account.purchaseToken
        isConfirming = true
        defer { isConfirming = false }
        var result: Notice?
        for purchase in await unfinishedPurchases() {
            if let outcome = await report(purchase, isExplicit: true) { result = outcome }
        }
        // Another host signed in meanwhile: the answer isn't theirs to read.
        guard asked == account.purchaseToken else { return }
        // A report already under way may have confirmed it since.
        if result == .confirming, unconfirmed.isEmpty { result = nil }
        // Nothing to say leaves what is shown (an approval awaited, say) alone.
        if let result { notice = result }
    }

    public func clearNotice() { notice = nil }

    /// Reports one transaction. Returns nil when the server has it (or it
    /// needs nothing now), else what to tell the host. From here on the
    /// host has paid: no outcome may read as "not charged".
    @discardableResult
    private func report(_ purchase: StorePurchase, isExplicit: Bool = false) async -> Notice? {
        let id = purchase.transactionID
        scopeToAccount()
        guard let mine = account.purchaseToken, let token = account.currentToken() else { return .signInAgain }
        // Bought under another Moments account on this Apple ID: the server
        // would refuse it; never finish it, its owner may still sign in here.
        guard purchase.appAccountToken == mine else { return .notYours }
        guard !settled.contains(id) else { return nil }
        guard !inFlight.contains(id) else { return isExplicit ? .confirming : nil }
        if !isExplicit, let next = nextTry[id], now() < next { return nil }
        inFlight.insert(id)
        defer { inFlight.remove(id) }
        do {
            let plan = try await service.reportPurchase(token: token, transactionID: id)
            settled.insert(id)
            unconfirmed.remove(id)
            await purchase.finish()
            // Signed out or in again meanwhile: the plan is someone else's to show.
            if account.currentToken() == token {
                if notice == .confirming || notice == .offline || notice == .pending { notice = nil }
                onPlanChanged?(plan)
            }
            return nil
        } catch MomentsAPIError.purchaseNotYours {
            settled.insert(id)
            unconfirmed.remove(id)
            return .notYours
        } catch {
            // Paid and not confirmed: stays unfinished and is reported again
            // (next foreground, next launch), never bought again meanwhile.
            unconfirmed.insert(id)
            nextTry[id] = now().addingTimeInterval(Self.retryInterval)
            switch error as? MomentsAPIError {
            case .hostAuthRequired:
                account.sessionEnded(token: token)
                return .signInAgain
            case .planRequired:
                // An Extra event before its plan; granted once there is one.
                unconfirmed.remove(id)
                return .planRequired
            case .transport:
                return .offline
            default:
                // Apple doesn't know it yet, the server can't ask, a rate limit.
                logger.notice("purchase not confirmed: \(String(describing: type(of: error)), privacy: .public)")
                return .confirming
            }
        }
    }
}
