import CredentialStore
import Foundation
import MomentsAPI
import MomentsDomain
import Testing
@testable import FeatureHost

private let later = Date(timeIntervalSince1970: 1_800_003_600)
private let me = UUID(uuidString: "6F1C2A0E-1B2C-4D3E-8F90-123456789ABC")!
private let someoneElse = UUID(uuidString: "0A0A0A0A-1B2C-4D3E-8F90-123456789ABC")!

private func appleSession(_ token: String, _ purchaseToken: UUID? = me) -> HostSession {
    HostSession(token: token, subject: "apple", expiresAt: later, purchaseToken: purchaseToken)
}

private let activePlan = HostPlan(
    state: .active, productID: "host_150", guestCap: 150, pendingProductID: nil,
    periodEndsAt: later, testWindowEndsAt: later, graceEndsAt: nil, readonlyUntil: nil,
    canEdit: true, canModerate: true, canDownload: true, eventsLeft: .init(main: 1, test: 1)
)

/// Scripted StoreKit; all state behind `lock`.
final class FakePurchases: PurchaseProvider, @unchecked Sendable {
    private let lock = NSLock()
    private var _finished: [String] = []
    private var _bought: [String] = []
    private var _syncs = 0
    var purchaseResult: Result<StorePurchaseResult, Error> = .success(.cancelled)
    var unfinishedIDs: [(id: String, owner: UUID?)] = []
    var currentIDs: [(id: String, owner: UUID?)] = []
    var syncError: Error?
    var productsError: Error?
    private let stream = AsyncStream<StorePurchase>.makeStream()

    var finished: [String] { lock.withLock { _finished } }
    /// "product|appAccountToken" per purchase.
    var bought: [String] { lock.withLock { _bought } }
    var syncs: Int { lock.withLock { _syncs } }

    func make(_ id: String, owner: UUID? = me, product: String = "moments.host_150") -> StorePurchase {
        StorePurchase(transactionID: id, productID: product, appAccountToken: owner) { [self] in
            lock.withLock { _finished.append(id) }
        }
    }

    func products(ids: [String]) async throws -> [StoreProduct] {
        if let productsError { throw productsError }
        return ids.map { StoreProduct(id: $0, displayPrice: "$1.00") }
    }
    func purchase(productID: String, appAccountToken: UUID) async throws -> StorePurchaseResult {
        lock.withLock { _bought.append("\(productID)|\(appAccountToken.uuidString)") }
        return try purchaseResult.get()
    }
    func unfinished() async -> [StorePurchase] { unfinishedIDs.map { make($0.id, owner: $0.owner) } }
    func current() async -> [StorePurchase] { currentIDs.map { make($0.id, owner: $0.owner) } }
    func updates() -> AsyncStream<StorePurchase> { stream.stream }
    func sync() async throws {
        lock.withLock { _syncs += 1 }
        if let syncError { throw syncError }
    }
    func send(_ purchase: StorePurchase) { stream.continuation.yield(purchase) }
}

@MainActor private struct Setup {
    let service = FakeHostService()
    let purchases = FakePurchases()
    let account: HostAccount
    let model: HostStoreModel
    var plans: [HostPlan?] { box.plans }
    private let box = PlanBox()
    let clock = TestClock(later)

    @MainActor final class PlanBox { var plans: [HostPlan?] = [] }

    /// Signed in with Apple as `me` (or as the operator: no purchase token).
    init(purchaseToken: UUID? = me) async {
        service.signInResult = .success(appleSession("hs_apple", purchaseToken))
        service.reportResult = .success(activePlan)
        account = HostAccount(service: service, store: InMemoryHostSessionStore())
        _ = await account.signInWithApple(authorizationCode: "c0de", nonce: "n0nce")
        model = HostStoreModel(provider: purchases, service: service, account: account, now: { [clock] in clock.now })
        model.onPlanChanged = { [box] in box.plans.append($0) }
    }
}

@Suite @MainActor struct HostStoreModelTests {
    @Test func buyingReportsThenFinishesAndHandsOverThePlan() async {
        let setup = await Setup()
        setup.purchases.purchaseResult = .success(.purchased(setup.purchases.make("1000")))
        await setup.model.buy("moments.host_150")
        #expect(setup.purchases.bought == ["moments.host_150|\(me.uuidString)"])
        #expect(setup.service.reports == ["hs_apple|1000"])
        #expect(setup.purchases.finished == ["1000"])
        #expect(setup.plans == [activePlan] && setup.model.notice == nil && !setup.model.isBusy)
    }

    @Test func theOperatorCanNeverBuy() async {
        let setup = await Setup(purchaseToken: nil)
        #expect(!setup.model.canPurchase)
        await setup.model.buy("moments.host_150")
        await setup.model.restore()
        await setup.model.loadProducts()
        #expect(setup.purchases.bought.isEmpty && setup.purchases.syncs == 0 && setup.model.products.isEmpty)
    }

    @Test(arguments: [
        (MomentsAPIError.purchaseNotFound, HostStoreModel.Notice.confirming),
        (.storeUnavailable, .confirming),
        (.rateLimited, .confirming),
        (.server(status: 500, code: nil), .confirming),
        (.transport(.notConnectedToInternet), .offline),
        (.purchaseNotYours, .notYours),
        (.planRequired, .planRequired),
        (.hostAuthRequired, .signInAgain),
    ])
    func aPurchaseTheServerCannotConfirmIsNeverFinished(_ error: MomentsAPIError, _ notice: HostStoreModel.Notice) async {
        let setup = await Setup()
        setup.service.reportResult = .failure(error)
        setup.purchases.purchaseResult = .success(.purchased(setup.purchases.make("1000")))
        await setup.model.buy("moments.host_150")
        #expect(setup.purchases.finished.isEmpty && setup.plans.isEmpty)
        #expect(setup.model.notice == notice)
    }

    @Test func aCancelledOrPendingPurchaseReportsNothing() async {
        let setup = await Setup()
        await setup.model.buy("moments.host_150")
        #expect(setup.model.notice == nil)
        setup.purchases.purchaseResult = .success(.pending)
        await setup.model.buy("moments.host_150")
        #expect(setup.model.notice == .pending && setup.service.reports.isEmpty)
    }

    @Test func aStoreErrorShowsAFailure() async {
        let setup = await Setup()
        setup.purchases.purchaseResult = .failure(URLError(.unknown))
        await setup.model.buy("moments.host_150")
        #expect(setup.model.notice == .failed && setup.service.reports.isEmpty)
    }

    @Test func refreshReportsWhatWasLeftUnfinishedOncePerLaunch() async {
        let setup = await Setup()
        setup.purchases.unfinishedIDs = [("1000", me), ("1001", me)]
        await setup.model.refresh()
        #expect(setup.service.reports == ["hs_apple|1000", "hs_apple|1001"])
        #expect(setup.purchases.finished == ["1000", "1001"])
        await setup.model.refresh()
        #expect(setup.service.reports.count == 2)
    }

    @Test func anUnconfirmedPurchaseIsReportedAgainLaterButNotAtOnce() async {
        let setup = await Setup()
        setup.purchases.unfinishedIDs = [("1000", me)]
        setup.service.reportResult = .failure(MomentsAPIError.purchaseNotFound)
        await setup.model.refresh()
        // Foregrounded again right away: the server limits reports per session.
        await setup.model.refresh()
        #expect(setup.service.reports.count == 1 && setup.model.hasUnconfirmedPurchase)
        setup.clock.set(later.addingTimeInterval(HostStoreModel.retryInterval + 1))
        setup.service.reportResult = .success(activePlan)
        await setup.model.refresh()
        #expect(setup.service.reports.count == 2 && setup.purchases.finished == ["1000"])
        #expect(!setup.model.hasUnconfirmedPurchase && setup.plans == [activePlan])
    }

    @Test func aPurchaseLeftUnconfirmedInTheBackgroundSaysWhyBuyingIsClosed() async {
        let setup = await Setup()
        setup.purchases.unfinishedIDs = [("1000", me)]
        setup.service.reportResult = .failure(MomentsAPIError.storeUnavailable)
        await setup.model.refresh()
        // Nothing was asked, so nothing was answered: the status still explains it.
        #expect(setup.model.notice == nil && !setup.model.canBuy)
        #expect(setup.model.statusNotice == .confirming)
        // Asked to check again at once: the wait between reports doesn't apply.
        await setup.model.confirmNow()
        #expect(setup.service.reports.count == 2 && setup.model.statusNotice == .confirming)
        setup.service.reportResult = .success(activePlan)
        await setup.model.confirmNow()
        #expect(setup.purchases.finished == ["1000"] && setup.plans == [activePlan])
        #expect(setup.model.statusNotice == nil && setup.model.canBuy && !setup.model.isBusy)
    }

    @Test func aPurchaseTheAppStoreNoLongerHoldsStopsBlockingBuying() async {
        let setup = await Setup()
        setup.purchases.unfinishedIDs = [("1000", me)]
        setup.service.reportResult = .failure(MomentsAPIError.storeUnavailable)
        await setup.model.refresh()
        #expect(!setup.model.canBuy)
        // Refunded, or finished on another device: nothing is left to confirm.
        setup.purchases.unfinishedIDs = []
        await setup.model.confirmNow()
        #expect(setup.model.statusNotice == nil && setup.model.canBuy)
        #expect(setup.service.reports.count == 1 && setup.purchases.finished.isEmpty)
    }

    @Test func checkingAgainLeavesAnAwaitedApprovalOnScreen() async {
        let setup = await Setup()
        setup.purchases.purchaseResult = .success(.pending)
        await setup.model.buy("moments.host_150")
        await setup.model.confirmNow()
        #expect(setup.model.notice == .pending)
    }

    @Test func checkingAgainIsIgnoredForTheOperator() async {
        let setup = await Setup(purchaseToken: nil)
        setup.purchases.unfinishedIDs = [("1000", me)]
        await setup.model.confirmNow()
        #expect(setup.service.reports.isEmpty && setup.model.statusNotice == nil)
    }

    @Test func nothingCanBeBoughtWhileAPurchaseWaitsForConfirmation() async {
        let setup = await Setup()
        setup.service.reportResult = .failure(MomentsAPIError.storeUnavailable)
        setup.purchases.purchaseResult = .success(.purchased(setup.purchases.make("1000", product: HostCatalog.extraEventID)))
        await setup.model.buy(HostCatalog.extraEventID)
        #expect(setup.model.notice == .confirming && !setup.model.canBuy)
        await setup.model.buy(HostCatalog.extraEventID)
        await setup.model.buy("moments.host_150")
        #expect(setup.purchases.bought.count == 1)
        // Confirmed on a later pass: buying is open again and the message goes.
        setup.purchases.unfinishedIDs = [("1000", me)]
        setup.clock.set(later.addingTimeInterval(HostStoreModel.retryInterval + 1))
        setup.service.reportResult = .success(activePlan)
        await setup.model.refresh()
        #expect(setup.model.canBuy && setup.model.notice == nil)
    }

    @Test func anExtraEventBeforeItsPlanIsReportedAgainOnceThereIsOne() async {
        let setup = await Setup()
        setup.service.reportResult = .failure(MomentsAPIError.planRequired)
        setup.purchases.purchaseResult = .success(.purchased(setup.purchases.make("5000", product: HostCatalog.extraEventID)))
        await setup.model.buy(HostCatalog.extraEventID)
        // The host can still subscribe: that is what it is waiting for.
        #expect(setup.model.notice == .planRequired && setup.model.canBuy)
        setup.purchases.unfinishedIDs = [("5000", me)]
        setup.clock.set(later.addingTimeInterval(HostStoreModel.retryInterval + 1))
        setup.service.reportResult = .success(activePlan)
        await setup.model.refresh()
        #expect(setup.purchases.finished == ["5000"])
    }

    @Test func twoRefreshesAtOnceReportATransactionOnce() async {
        let setup = await Setup()
        setup.purchases.unfinishedIDs = [("1000", me)]
        async let first: Void = setup.model.refresh()
        async let second: Void = setup.model.refresh()
        _ = await (first, second)
        #expect(setup.service.reports == ["hs_apple|1000"])
    }

    @Test func aPaidPurchaseNeverReadsAsAFailure() async {
        let setup = await Setup()
        setup.service.reportResult = .failure(MomentsAPIError.hostAuthRequired)
        setup.purchases.purchaseResult = .success(.purchased(setup.purchases.make("1000")))
        await setup.model.buy("moments.host_150")
        #expect(setup.model.notice == .signInAgain && setup.purchases.finished.isEmpty)
    }

    @Test func anotherHostSigningInStartsClean() async {
        let setup = await Setup()
        setup.service.reportResult = .failure(MomentsAPIError.storeUnavailable)
        setup.purchases.purchaseResult = .success(.purchased(setup.purchases.make("1000")))
        await setup.model.buy("moments.host_150")
        #expect(setup.model.hasUnconfirmedPurchase)
        setup.service.signInResult = .success(appleSession("hs_other", someoneElse))
        _ = await setup.account.signInWithApple(authorizationCode: "c2", nonce: "n2")
        await setup.model.refresh()
        #expect(setup.model.notice == nil && setup.model.canBuy)
    }

    @Test func aPurchaseMadeForAnotherAccountIsNeitherReportedNorFinished() async {
        let setup = await Setup()
        setup.purchases.unfinishedIDs = [("1000", someoneElse), ("1001", nil)]
        await setup.model.refresh()
        #expect(setup.service.reports.isEmpty && setup.purchases.finished.isEmpty)
    }

    @Test func aRestoredSessionAsksTheServerWhoItIsBeforeBuying() async {
        let service = FakeHostService()
        service.purchaseTokenResult = .success(me)
        service.reportResult = .success(activePlan)
        let stored = InMemoryHostSessionStore(StoredHostSession(token: "hs_kept", expiresAt: Date.distantFuture))
        let account = HostAccount(service: service, store: stored)
        let purchases = FakePurchases()
        let model = HostStoreModel(provider: purchases, service: service, account: account)
        #expect(!model.canPurchase)
        await model.refresh()
        await model.refresh()
        #expect(model.canPurchase && account.purchaseToken == me && service.purchaseTokenCalls == 1)
    }

    @Test func aTransactionThatArrivesLaterIsReported() async {
        let setup = await Setup()
        setup.model.start()
        setup.model.start()
        setup.purchases.send(setup.purchases.make("2000"))
        while setup.plans.isEmpty { await Task.yield() }
        #expect(setup.service.reports == ["hs_apple|2000"] && setup.purchases.finished == ["2000"])
    }

    @Test func restoreSyncsAndReportsTheCurrentSubscriptions() async {
        let setup = await Setup()
        setup.purchases.currentIDs = [("1000", me)]
        setup.purchases.unfinishedIDs = [("1000", me)]
        await setup.model.restore()
        #expect(setup.purchases.syncs == 1 && setup.service.reports == ["hs_apple|1000"])
        #expect(setup.model.notice == nil && setup.plans == [activePlan])
    }

    @Test func restoreSaysWhenThereIsNothingOrItBelongsToSomeoneElse() async {
        let setup = await Setup()
        await setup.model.restore()
        #expect(setup.model.notice == .nothingToRestore)
        setup.purchases.currentIDs = [("1000", someoneElse)]
        // Even when the App Store sign-in is dismissed.
        setup.purchases.syncError = URLError(.userCancelledAuthentication)
        await setup.model.restore()
        #expect(setup.model.notice == .notYours && setup.service.reports.isEmpty)
    }

    @Test func loadsEveryProductOnce() async {
        let setup = await Setup()
        setup.purchases.productsError = URLError(.notConnectedToInternet)
        await setup.model.loadProducts()
        #expect(setup.model.products.isEmpty && setup.model.didFailLoadingProducts)
        setup.purchases.productsError = nil
        await setup.model.loadProducts()
        #expect(Set(setup.model.products.keys) == Set(HostCatalog.allIDs))
        #expect(!setup.model.didFailLoadingProducts)
        #expect(setup.model.products["moments.extra_event"]?.displayPrice == "$1.00")
    }
}

@Suite @MainActor struct HostAccountDeletionTests {
    private func signedIn() async -> (FakeHostService, HostAccount, InMemoryHostSessionStore) {
        let service = FakeHostService()
        service.signInResult = .success(appleSession("hs_apple"))
        let store = InMemoryHostSessionStore()
        let account = HostAccount(service: service, store: store)
        _ = await account.signInWithApple(authorizationCode: "c0de", nonce: "n0nce")
        return (service, account, store)
    }

    @Test func deletesWithTheFreshSessionAndSignsOutWithoutCallingSignOut() async {
        let (service, account, store) = await signedIn()
        service.signInResult = .success(appleSession("hs_fresh"))
        #expect(await account.deleteAccount(authorizationCode: "c0de2", nonce: "n2") == .deleted)
        #expect(service.deletedWith == ["hs_fresh"])
        #expect(account.state == .signedOut && account.purchaseToken == nil && store.load() == nil)
        #expect(service.signOutTokens.isEmpty)
    }

    @Test func anotherAppleAccountDeletesNothing() async {
        let (service, account, _) = await signedIn()
        service.signInResult = .success(appleSession("hs_other", someoneElse))
        #expect(await account.deleteAccount(authorizationCode: "c0de2", nonce: "n2") == .differentAccount)
        #expect(service.deletedWith.isEmpty && service.signOutTokens == ["hs_other"])
        #expect(account.currentToken() == "hs_apple")
    }

    @Test func aFailureKeepsTheAccountAndDropsTheExtraSession() async {
        let (service, account, _) = await signedIn()
        service.signInResult = .success(appleSession("hs_fresh"))
        service.deleteAccountError = MomentsAPIError.transport(.timedOut)
        #expect(await account.deleteAccount(authorizationCode: "c0de2", nonce: "n2") == .failed(.offline))
        #expect(account.currentToken() == "hs_apple" && service.signOutTokens == ["hs_fresh"])
        service.signInResult = .failure(MomentsAPIError.invalidCredentials)
        #expect(await account.deleteAccount(authorizationCode: "c0de3", nonce: "n3") == .failed(.appleRejected))
        #expect(service.deletedWith == ["hs_fresh"])
    }

    @Test func aLostAnswerAfterTheServerDeletedStillSignsOut() async {
        let (service, account, _) = await signedIn()
        service.signInResult = .success(appleSession("hs_fresh"))
        service.deleteAccountError = MomentsAPIError.transport(.networkConnectionLost)
        service.sessionExpiryError = MomentsAPIError.hostAuthRequired
        #expect(await account.deleteAccount(authorizationCode: "c0de2", nonce: "n2") == .deleted)
        #expect(account.state == .signedOut)
    }

    @Test func theOperatorAndASignedOutPhoneAreIgnored() async {
        let service = FakeHostService()
        service.signInResult = .success(HostSession(token: "hs_op", subject: "operator", expiresAt: later))
        let account = HostAccount(service: service, store: InMemoryHostSessionStore())
        #expect(await account.deleteAccount(authorizationCode: "c", nonce: "n") == .ignored)
        _ = await account.signIn(username: "admin", password: "pw")
        #expect(await account.deleteAccount(authorizationCode: "c", nonce: "n") == .ignored)
        #expect(service.deletedWith.isEmpty && service.appleSignIns.isEmpty)
    }
}

@Suite struct HostPlanActionTests {
    private func plan(_ state: HostPlan.State, canEdit: Bool = true, main: Int = 1) -> HostPlan {
        HostPlan(
            state: state, productID: "host_300", guestCap: 300, pendingProductID: nil,
            periodEndsAt: later, testWindowEndsAt: later, graceEndsAt: nil, readonlyUntil: nil,
            canEdit: canEdit, canModerate: true, canDownload: true, eventsLeft: .init(main: main, test: 0)
        )
    }

    @Test func offersThePlansOnlyOnceWeKnowThereIsNone() {
        #expect(HostPlanAction(plan: nil, hasLoaded: false) == .none)
        #expect(HostPlanAction(plan: nil, hasLoaded: true) == .subscribe(preferredGuests: nil))
    }

    @Test func anEndedPlanOffersTheSameTierAgain() {
        #expect(HostPlanAction(plan: plan(.lapsed, canEdit: false), hasLoaded: true) == .subscribe(preferredGuests: 300))
        #expect(HostPlanAction(plan: plan(.revoked, canEdit: false), hasLoaded: true) == .subscribe(preferredGuests: 300))
    }

    @Test func aFailingPaymentPointsToSettingsNotToAnotherPurchase() {
        #expect(HostPlanAction(plan: plan(.grace), hasLoaded: true) == .fixPayment)
        #expect(HostPlanAction(plan: plan(.billingRetry, canEdit: false), hasLoaded: true) == .fixPayment)
    }

    @Test func aPaidPlanOffersAnExtraEventOnlyWhenNoneIsLeft() {
        #expect(HostPlanAction(plan: plan(.active), hasLoaded: true) == .none)
        #expect(HostPlanAction(plan: plan(.active, main: 0), hasLoaded: true) == .addEvent)
        #expect(HostPlanAction(plan: plan(.canceling, main: 0), hasLoaded: true) == .addEvent)
    }
}
