import AppRouting
import DesignSystem
import FeatureGuest
import FeatureHost
import MomentsDomain
import SwiftUI

/// Shows the screen for the last opened link: the join flow for an event,
/// otherwise the first-launch welcome once, then the home screen.
struct RootView: View {
    let navigation: AppNavigation
    let environment: AppEnvironment
    @State private var joinModel: JoinModel?
    /// The open demo event; built when opened, deleted when left.
    @State private var demo: DemoEvent?
    @State private var myEvents: MyEventsModel
    @AppStorage(OnboardingFlow.completedKey) private var hasOnboarded = false
    /// What the welcome asked to open, for the home screen it hands over to.
    @State private var welcomeChoice: WelcomeChoice?
    /// The host portal's tab, kept while an event or the demo is showing.
    @State private var tabs = AppTabState()

    init(navigation: AppNavigation, environment: AppEnvironment) {
        self.navigation = navigation
        self.environment = environment
        _myEvents = State(initialValue: MyEventsModel(service: environment.service, store: environment.credentials))
    }

    var body: some View {
        Group {
            if let joinModel {
                GuestEventView(join: joinModel, dependencies: environment.guest) {
                    // Access changed under the feed: start over with the PIN.
                    self.joinModel = makeJoinModel(slug: joinModel.slug, invite: nil)
                } onLeft: {
                    navigation.goHome()
                } onHome: {
                    navigation.goHome()
                }
                // A new model per open restarts the flow cleanly.
                .id(joinModel.id)
            } else if let demo {
                DemoEventScreen(demo: demo) { navigation.goHome() }
                    .id(ObjectIdentifier(demo))
            } else if OnboardingFlow.shouldShow(completed: hasOnboarded, isShowingEvent: false) {
                OnboardingView { choice in
                    welcomeChoice = choice
                    hasOnboarded = true
                }
            } else {
                AppShell(navigation: navigation, myEvents: myEvents, host: HomeView.Host(
                    account: environment.hostAccount, events: environment.hostEvents,
                    service: environment.hostService, mediaFetcher: environment.guest.mediaFetcher,
                    downloads: environment.hostDownloads, store: environment.hostStore
                ), notice: notice, opening: $welcomeChoice, tabs: $tabs)
            }
        }
        // Universal links arrive here; App Clip invocations arrive as a
        // browsing-web user activity.
        .onOpenURL { navigation.handle($0) }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            if let url = activity.webpageURL { navigation.handle(url) }
        }
        // `initial`: a link handled before this view appeared (cold launch).
        .onChange(of: navigation.openCount, initial: true) { showDestination() }
        #if DEBUG
        // Simulator testing without universal links: launch with
        // MOMENTS_OPEN_URL=<event link> in the scheme or SIMCTL_CHILD_ env.
        .task {
            if let link = ProcessInfo.processInfo.environment["MOMENTS_OPEN_URL"], let url = URL(string: link) {
                navigation.handle(url)
            }
            // MOMENTS_OPEN_DEMO=1 opens the demo event at launch.
            if ProcessInfo.processInfo.environment["MOMENTS_OPEN_DEMO"] == "1" { navigation.openDemo() }
            // MOMENTS_DEMO_SHARE=<n> then plays n uploads in it, a few seconds in.
            if let count = ProcessInfo.processInfo.environment["MOMENTS_DEMO_SHARE"].flatMap(Int.init) {
                try? await Task.sleep(for: .seconds(4))
                await demo?.shareSamples(count)
            }
        }
        #endif
    }

    private var notice: String? {
        guard case .slideshow = navigation.destination else { return nil }
        return String(localized: "The slideshow is coming soon.")
    }

    private func showDestination() {
        // Last chance to keep a one-time guest token the keychain refused.
        if let joinModel, joinModel.hasUnsavedIdentity { joinModel.retrySaving() }
        if navigation.destination != .demo, let demo {
            demo.end()
            self.demo = nil
        }
        switch navigation.destination {
        case let .event(slug):
            // Arriving by an event link skips the pages: the guest came to join.
            hasOnboarded = true
            joinModel = makeJoinModel(slug: slug, invite: navigation.takeInvite(for: slug))
        case .demo:
            joinModel = nil
            if demo == nil { demo = DemoEvent() }
        case .slideshow, nil:
            joinModel = nil
        }
    }

    private func makeJoinModel(slug: EventSlug, invite: InviteToken?) -> JoinModel {
        JoinModel(slug: slug, invite: invite, service: environment.service, store: environment.credentials)
    }
}
