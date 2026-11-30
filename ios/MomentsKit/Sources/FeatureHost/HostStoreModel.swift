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
        case offline
        case failed
    }

    public private(set) var products: [String: StoreProduct] = [:]
    public private(set) var isLoadingProducts = false
    /// The last load failed (offline, or the App Store has no products for this build).
    public private(set) var didFailLoadingProducts = false
    /// The product being bought, or nil.
    public private(set) var purchasingID: String?
    public private(set) var isRestoring = false
    public private(set) var notice: Notice?

    /// Whether this host can buy at all (false for the operator and signed out).
    public var canPurchase: Bool { account.purchaseToken != nil }
    public var isBusy: Bool { purchasingID != nil || isRestoring }

    @ObservationIgnored private let provider: any PurchaseProvider
    @ObservationIgnored private let service: any HostService
    @ObservationIgnored private let account: HostAccount
    /// Called with the plan the server answered, after any confirmed purchase.
    @ObservationIgnored public var onPlanChanged: (@MainActor (HostPlan?) -> Void)?
    /// Reported (or refused for good) this launch: the server limits reports per session.
    @ObservationIgnored private var settled: Set<String> = []
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private let logger = Logger(subsystem: "moments", category: "host-store")

    public init(provider: any PurchaseProvider, service: any HostService, account: HostAccount) {
        self.provider = provider
        self.service = service
        self.account = account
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
        guard canPurchase else { return }
        for purchase in await provider.unfinished() { await report(purchase) }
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
        guard !isBusy, let token = account.purchaseToken else { return }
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

    public func clearNotice() { notice = nil }

    /// Reports one transaction. Returns nil when the server has it (or it
    /// was already dealt with this launch), else what to tell the host.
    @discardableResult
    private func report(_ purchase: StorePurchase, isExplicit: Bool = false) async -> Notice? {
        guard let mine = account.purchaseToken, let token = account.currentToken() else { return .failed }
        // Bought under another Moments account on this Apple ID: the server
        // would refuse it; never finish it, its owner may still sign in here.
        guard purchase.appAccountToken == mine else { return .notYours }
        guard isExplicit || !settled.contains(purchase.transactionID) else { return nil }
        do {
            let plan = try await service.reportPurchase(token: token, transactionID: purchase.transactionID)
            settled.insert(purchase.transactionID)
            await purchase.finish()
            // Signed out or in again meanwhile: the plan is someone else's to show.
            if account.currentToken() == token { onPlanChanged?(plan) }
            return nil
        } catch MomentsAPIError.hostAuthRequired {
            account.sessionEnded(token: token)
            return .failed
        } catch MomentsAPIError.purchaseNotYours {
            settled.insert(purchase.transactionID)
            return .notYours
        } catch MomentsAPIError.planRequired {
            // Stays unfinished: it is granted once the host has a plan.
            settled.insert(purchase.transactionID)
            return .planRequired
        } catch MomentsAPIError.transport {
            return .offline
        } catch is CancellationError {
            return .failed
        } catch {
            // Apple doesn't know it yet, the server can't ask, a rate limit:
            // paid for, and reported again later.
            logger.notice("purchase not confirmed: \(String(describing: type(of: error)), privacy: .public)")
            settled.insert(purchase.transactionID)
            return .confirming
        }
    }
}
