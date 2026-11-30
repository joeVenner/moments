import DesignSystem
import SwiftUI

/// When the first-launch welcome shows, kept apart from the view so it can be tested.
enum OnboardingFlow {
    /// UserDefaults key: set once the welcome has been answered or skipped.
    static let completedKey = "moments.onboarding.completed"

    /// Whether to show the welcome: not once done, and not when the app
    /// opened on an event (any event link counts, even one that stops at a
    /// PIN: the guest came to join, not to read).
    static func shouldShow(completed: Bool, isShowingEvent: Bool) -> Bool {
        !completed && !isShowingEvent
    }
}

/// What the welcome's buttons ask the home screen to open.
enum WelcomeChoice: Equatable {
    /// "Join an event": the scanner, over the landing.
    case join
    /// "Host an event": the sign-in sheet, which leads to the host portal.
    case host

    /// The pending choice, once: it is cleared as it is taken, so a home
    /// screen rebuilt later (after an event link closes) doesn't reopen it.
    static func take(_ pending: inout WelcomeChoice?) -> WelcomeChoice? {
        defer { pending = nil }
        return pending
    }
}

/// The guest-count tiers hosting is sold in (products host_50 … host_600).
/// Prices aren't shown here: the App Store localises them, and the paywall
/// reads them from StoreKit.
struct WelcomePlan: Identifiable {
    let guests: Int
    let fit: LocalizedStringResource
    var id: Int { guests }

    static let all = [
        WelcomePlan(guests: 50, fit: "Birthdays and dinners"),
        WelcomePlan(guests: 150, fit: "Most weddings"),
        WelcomePlan(guests: 300, fit: "Big weddings and parties"),
        WelcomePlan(guests: 600, fit: "Corporate and festivals"),
    ]
}

/// One page of the first-launch welcome: a picture with a few words under it.
struct OnboardingPage: Identifiable {
    /// The picture in the asset catalog (generated for the app).
    let image: String
    let title: LocalizedStringResource
    let detail: LocalizedStringResource
    var id: String { image }

    /// The page `offset` away from the one with `id` (1: next, -1: back);
    /// nil at either end.
    static func page(_ offset: Int, from id: String) -> OnboardingPage? {
        guard let index = all.firstIndex(where: { $0.id == id }), all.indices.contains(index + offset) else { return nil }
        return all[index + offset]
    }

    static let all = [
        OnboardingPage(
            image: "OnboardingScan", title: "Scan and you're in",
            detail: "Guests scan the QR code on the table. No account, nothing to download."
        ),
        OnboardingPage(
            image: "OnboardingShare", title: "Everyone shares",
            detail: "Photos and videos land in one live album. Hearts, points and a leaderboard keep it going."
        ),
        OnboardingPage(
            image: "OnboardingKeep", title: "Keep every moment",
            detail: "The host keeps it all, in full quality, long after the last dance."
        ),
    ]
}

/// The first launch: three pictures that say what Moments is, then join or
/// host. Skippable from every page.
struct OnboardingView: View {
    /// nil: "Skip".
    let onFinish: (WelcomeChoice?) -> Void

    @State private var page = OnboardingPage.all[0].id
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var isLastPage: Bool { page == OnboardingPage.all.last?.id }

    var body: some View {
        VStack(spacing: 0) {
            TabView(selection: $page) {
                ForEach(OnboardingPage.all) { OnboardingPageView(page: $0).tag($0.id) }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            // The pictures run under the status bar; the buttons stay below them.
            .ignoresSafeArea(edges: .top)
            footer
        }
        .overlay(alignment: .topTrailing) {
            Button("Skip") { onFinish(nil) }
                .buttonStyle(.plain)
                .font(MomentsFont.body())
                .foregroundStyle(MomentsColor.text)
                .padding(.horizontal, Spacing.md)
                .frame(minWidth: Radius.minimumTapTarget, minHeight: Radius.minimumTapTarget)
                // Readable over any part of a picture.
                .background(MomentsColor.surface.opacity(0.75), in: Capsule())
                .overlay(Capsule().strokeBorder(MomentsColor.border))
                .contentShape(Capsule())
                .padding(.horizontal, Spacing.md)
                .padding(.top, Spacing.xs)
                // Offered first, not after the last page's buttons.
                .accessibilitySortPriority(1)
        }
        .background(MomentsColor.background.ignoresSafeArea())
    }

    /// The same height on every page (the second button keeps its place,
    /// unseen, until the last one), so the pictures never resize mid-swipe.
    private var footer: some View {
        VStack(spacing: Spacing.md) {
            dots
            if isLastPage {
                Button("Join an event") { onFinish(.join) }
                    .buttonStyle(.momentsPrimary)
            } else {
                Button("Next") { step(1) }
                    .buttonStyle(.momentsPrimary)
            }
            Button("Host an event") { onFinish(.host) }
                .buttonStyle(.momentsSecondary)
                .opacity(isLastPage ? 1 : 0)
                .allowsHitTesting(isLastPage)
                .accessibilityHidden(!isLastPage)
        }
        .padding(.horizontal, Spacing.lg)
        .padding(.vertical, Spacing.md)
        .frame(maxWidth: 600)
        .frame(maxWidth: .infinity)
    }

    /// Which page is showing. For VoiceOver it is one adjustable stop:
    /// swipe up or down to change page (the only way back to a page).
    private var dots: some View {
        let index = OnboardingPage.all.firstIndex { $0.id == page } ?? 0
        return HStack(spacing: Spacing.xs) {
            ForEach(OnboardingPage.all.indices, id: \.self) { dot in
                Capsule()
                    .fill(dot == index ? MomentsColor.accent : MomentsColor.border)
                    .frame(width: dot == index ? 20 : 8, height: 8)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Page"))
        .accessibilityValue(Text("Page \(index + 1) of \(OnboardingPage.all.count)"))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: step(1)
            case .decrement: step(-1)
            @unknown default: break
            }
        }
    }

    private func step(_ offset: Int) {
        guard let target = OnboardingPage.page(offset, from: page) else { return }
        withAnimation(Motion.animation(Motion.standard, reduceMotion: reduceMotion)) { page = target.id }
    }
}

/// A page: its picture filling the screen, fading into the page colour
/// where the words sit.
private struct OnboardingPageView: View {
    let page: OnboardingPage

    var body: some View {
        // Scrolls only when the words don't fit (the largest text sizes);
        // otherwise they sit at the bottom of the picture.
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    Text(page.title)
                        .font(MomentsFont.display(.largeTitle))
                        .foregroundStyle(MomentsColor.text)
                        .accessibilityAddTraits(.isHeader)
                    Text(page.detail)
                        .font(MomentsFont.body())
                        .foregroundStyle(MomentsColor.textMuted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 600, alignment: .leading)
                .padding(.horizontal, Spacing.lg)
                .padding(.bottom, Spacing.lg)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height, alignment: .bottom)
                .accessibilityElement(children: .combine)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background {
            Image(decorative: page.image)
                .resizable()
                .scaledToFill()
                .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
                .clipped()
                .overlay {
                    LinearGradient(
                        stops: [
                            .init(color: MomentsColor.background.opacity(0.35), location: 0),
                            .init(color: MomentsColor.background.opacity(0), location: 0.25),
                            .init(color: MomentsColor.background.opacity(0.2), location: 0.55),
                            .init(color: MomentsColor.background, location: 0.92),
                        ],
                        startPoint: .top, endPoint: .bottom
                    )
                }
                .ignoresSafeArea(edges: .top)
        }
    }
}

/// The three steps, numbered, on the welcome and on the home screen.
struct HowItWorks: View {
    private struct Step: Identifiable {
        let number: Int
        let title: LocalizedStringResource
        let detail: LocalizedStringResource
        var id: Int { number }
    }

    private static let steps = [
        Step(number: 1, title: "Create your event", detail: "A name, a date, who it is about. Make it private with a PIN if you like."),
        Step(number: 2, title: "Put the QR on the tables", detail: "Print the flyer or share the link. Guests scan and they're in: no account, no download."),
        Step(number: 3, title: "Watch it fill up", detail: "Photos and videos land in one live feed. Hearts, points and a leaderboard keep everyone sharing."),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Text("How it works")
                .font(MomentsFont.display(.title2))
                .foregroundStyle(MomentsColor.text)
                .accessibilityAddTraits(.isHeader)
            ForEach(Self.steps) { step in
                HStack(alignment: .top, spacing: Spacing.md) {
                    Text(step.number, format: .number)
                        .font(MomentsFont.heading(.headline))
                        .foregroundStyle(MomentsColor.onAccent)
                        .frame(width: 36, height: 36)
                        .background(MomentsColor.accent, in: Circle())
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text(step.title)
                            .font(MomentsFont.heading(.headline))
                            .foregroundStyle(MomentsColor.text)
                        Text(step.detail)
                            .font(MomentsFont.body(.subheadline))
                            .foregroundStyle(MomentsColor.textMuted)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .padding(Spacing.md)
                .background(MomentsColor.surface, in: RoundedRectangle(cornerRadius: Radius.card))
                .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(MomentsColor.border))
                .accessibilityElement(children: .combine)
            }
        }
    }
}
