import FeatureHost
import Foundation
import Testing
@testable import Moments

@Suite @MainActor struct HostStoreViewTests {
    @Test func everyStoreNoticeHasItsOwnMessage() {
        let notices: [HostStoreModel.Notice] = [.pending, .confirming, .notYours, .planRequired, .nothingToRestore, .offline, .failed]
        let messages = notices.map(HostStoreNotice.message(for:))
        #expect(Set(messages).count == notices.count)
        #expect(messages.allSatisfy { !$0.isEmpty })
    }

    /// A purchase the server hasn't confirmed must never read as a failed payment.
    @Test func anUnconfirmedPurchaseIsNotCalledAFailure() {
        #expect(HostStoreNotice.message(for: .confirming) != HostStoreNotice.message(for: .failed))
        #expect(HostStoreNotice.message(for: .offline) != HostStoreNotice.message(for: .failed))
    }

    @Test func deletingSaysNothingWhenItWorkedAndThatNothingWasDeletedWhenItDidNot() {
        #expect(HostDeleteAccountView.message(for: .deleted) == nil)
        #expect(HostDeleteAccountView.message(for: .ignored) == nil)
        let failures: [HostAccount.DeleteOutcome] = [
            .differentAccount, .failed(.offline), .failed(.appTooOld), .failed(.appleRejected), .failed(.failed),
        ]
        for failure in failures {
            #expect(HostDeleteAccountView.message(for: failure)?.isEmpty == false)
        }
        #expect(HostDeleteAccountView.message(for: .differentAccount) != HostDeleteAccountView.message(for: .failed(.failed)))
    }

    @Test func legalLinksPointAtTheSitesPages() {
        for (url, name) in [(LegalLinks.terms, "terms.html"), (LegalLinks.privacy, "privacy.html")] {
            #expect(url.scheme == "https" && url.host() == "moments-hq.com")
            #expect(url.lastPathComponent == name)
        }
    }

    @Test func theCatalogIsTheFourPlansAndTheExtraEvent() {
        #expect(HostCatalog.plans.map(\.guests) == [50, 150, 300, 600])
        #expect(HostCatalog.plans.map(\.guests) == WelcomePlan.all.map(\.guests))
        #expect(HostCatalog.allIDs.allSatisfy { $0.hasPrefix("moments.") } && HostCatalog.allIDs.count == 5)
    }
}
