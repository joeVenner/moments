import Testing
@testable import Moments

@Suite struct AppTabStateTests {
    @Test func startsOnEventsWithHostingUnbuilt() {
        let tabs = AppTabState()
        #expect(tabs.tab == .events && !tabs.hasOpenedHosting)
    }

    @Test func openingHostingBuildsItAndRefreshesTheAccount() {
        var tabs = AppTabState()
        #expect(tabs.select(.hosting) == .hostAccount)
        #expect(tabs.tab == .hosting && tabs.hasOpenedHosting)
    }

    @Test func goingBackToEventsReloadsThemAndKeepsHostingBuilt() {
        var tabs = AppTabState()
        _ = tabs.select(.hosting)
        #expect(tabs.select(.events) == .myEvents)
        #expect(tabs.tab == .events && tabs.hasOpenedHosting)
    }

    @Test func thePortalOpensOnHostingOnceThenKeepsTheHostsTab() {
        var tabs = AppTabState()
        #expect(tabs.enterPortal() == .hostAccount)
        #expect(tabs.tab == .hosting)
        // Back from an event the host opened from Events: still Events.
        _ = tabs.select(.events)
        #expect(tabs.enterPortal() == nil)
        #expect(tabs.tab == .events)
    }

    @Test func signingOutStartsThePortalOver() {
        var tabs = AppTabState()
        _ = tabs.enterPortal()
        tabs.leavePortal()
        #expect(tabs == AppTabState())
        #expect(tabs.enterPortal() == .hostAccount)
    }

    @Test func tappingTheShowingTabDoesNothing() {
        var tabs = AppTabState()
        #expect(tabs.select(.events) == nil)
        _ = tabs.select(.hosting)
        #expect(tabs.select(.hosting) == nil)
    }
}
