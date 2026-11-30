import DesignSystem
import FeatureGuest
import SwiftUI

/// The kinds of event Moments is for, each with its picture
/// (`Assets.xcassets/Card*`, generated for the app).
struct EventKindCard: Identifiable {
    let image: String
    let title: LocalizedStringResource
    let detail: LocalizedStringResource
    var id: String { image }

    static let all = [
        EventKindCard(image: "CardWedding", title: "Weddings", detail: "Every table's view of the day"),
        EventKindCard(image: "CardBirthday", title: "Birthdays", detail: "The candles, from every seat"),
        EventKindCard(image: "CardParty", title: "Parties", detail: "The night as your friends saw it"),
        EventKindCard(image: "CardCorporate", title: "Company events", detail: "One album for the whole team"),
    ]
}

/// The app's front page for someone who isn't signed in: what Moments is,
/// the three ways in (join, my events, log in), a sample event to try, and
/// the events already joined on this phone.
struct LandingView: View {
    let navigation: AppNavigation
    let myEvents: MyEventsModel
    /// Shown under the headline instead of the usual line, e.g. after a slideshow link.
    let notice: String?
    /// Opens the scanner; nil on a device without a camera.
    let onScan: (() -> Void)?
    let isScanBusy: Bool
    let onLogIn: () -> Void

    @State private var isShowingNoEvents = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var isLinkFocused: Bool

    private enum Anchor: Hashable {
        case myEvents, link
    }

    /// A little down from the top: the page runs under the status bar, so
    /// a section scrolled to the very top would sit behind it.
    private static let scrollAnchor = UnitPoint(x: 0.5, y: 0.12)

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                content { anchor in
                    withAnimation(Motion.animation(Motion.standard, reduceMotion: reduceMotion)) { proxy.scrollTo(anchor, anchor: Self.scrollAnchor) }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .ignoresSafeArea(edges: .top)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MomentsColor.background.ignoresSafeArea())
            // Reloads each time the landing is built (e.g. back from an event).
            .task { await myEvents.load() }
            .refreshable { await myEvents.load() }
        }
    }

    private func content(scrollTo: @escaping (Anchor) -> Void) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            VStack(alignment: .leading, spacing: Spacing.lg) {
                LandingHero(notice: notice)
                actions(scrollTo: scrollTo)
                    .padding(.horizontal, Spacing.lg)
            }
            Group {
                if !myEvents.entries.isEmpty {
                    // The list carries its own "Your events" heading.
                    MyEventsList(entries: myEvents.entries, open: navigation.open)
                        .id(Anchor.myEvents)
                }
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    sectionTitle("See it before you host")
                    DemoEventCard(action: navigation.openDemo)
                }
            }
            .padding(.horizontal, Spacing.lg)
            kinds
            Group {
                HowItWorks()
                // Join an event is this page's one orange button.
                LinkJoinCard(navigation: navigation, isPrimary: false, isFocused: $isLinkFocused)
                    .id(Anchor.link)
                if myEvents.phase == .unavailable {
                    // The keychain is locked (or unreadable); pull to refresh retries.
                    Text("Your events can't be shown right now. Pull down to try again.")
                        .font(MomentsFont.caption())
                        .foregroundStyle(MomentsColor.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, Spacing.lg)
        }
        .frame(maxWidth: 600, alignment: .leading)
        .frame(maxWidth: .infinity)
        .padding(.bottom, Spacing.xl)
    }

    /// Join (the one orange button), then My events and Log in.
    private func actions(scrollTo: @escaping (Anchor) -> Void) -> some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Button {
                // Without a camera, the link field is the way in.
                if let onScan { onScan() } else {
                    scrollTo(.link)
                    isLinkFocused = true
                }
            } label: {
                Label("Join an event", systemImage: "qrcode.viewfinder")
            }
            .buttonStyle(.momentsPrimary)
            .disabled(isScanBusy)
            HStack(spacing: Spacing.sm) {
                Button {
                    guard myEvents.entries.isEmpty else { return scrollTo(.myEvents) }
                    isShowingNoEvents = true
                    AccessibilityNotification.Announcement(String(localized: "No events yet. Scan an event's QR code or open its link, and it shows up here.")).post()
                } label: {
                    Label("My events", systemImage: "calendar")
                }
                Button(action: onLogIn) {
                    Label("Log in", systemImage: "person.crop.circle")
                }
            }
            .buttonStyle(.momentsSecondary)
            if isShowingNoEvents, myEvents.entries.isEmpty {
                Text("No events yet. Scan an event's QR code or open its link, and it shows up here.")
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var kinds: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            sectionTitle("Made for every celebration")
                .padding(.horizontal, Spacing.lg)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Spacing.sm) {
                    ForEach(EventKindCard.all) { EventKindTile(card: $0) }
                }
                .padding(.horizontal, Spacing.lg)
            }
        }
    }

    private func sectionTitle(_ title: LocalizedStringResource) -> some View {
        Text(title)
            .font(MomentsFont.display(.title2))
            .foregroundStyle(MomentsColor.text)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The picture at the top of the landing, fading into the page, with the
/// brand and the promise over it.
struct LandingHero: View {
    let notice: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            HStack(spacing: Spacing.xs) {
                BrandMark(size: 28)
                Text(verbatim: "Moments")
                    .font(MomentsFont.display(.title2))
                    .foregroundStyle(MomentsColor.text)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: "Moments"))
            .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 0) {
                Text("Every guest's camera.")
                    .foregroundStyle(MomentsColor.text)
                Text("One shared album.")
                    .foregroundStyle(MomentsColor.accent)
            }
            .font(MomentsFont.display(.largeTitle))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            Text(notice ?? String(localized: "Guests scan a QR code and share photos and videos from their phone, with nothing to install. You keep every moment, in full quality."))
                .font(MomentsFont.body())
                .foregroundStyle(MomentsColor.textMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, Spacing.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Room for the picture above the words; the words set the rest.
        .padding(.top, 300)
        .background(alignment: .top) {
            Image(decorative: "LandingHero")
                .resizable()
                .scaledToFill()
                .frame(height: 420, alignment: .top)
                .frame(maxWidth: .infinity)
                .clipped()
                .overlay {
                    LinearGradient(
                        stops: [
                            .init(color: MomentsColor.background.opacity(0.25), location: 0),
                            .init(color: MomentsColor.background.opacity(0), location: 0.3),
                            .init(color: MomentsColor.background.opacity(0.85), location: 0.72),
                            .init(color: MomentsColor.background, location: 1),
                        ],
                        startPoint: .top, endPoint: .bottom
                    )
                }
                .accessibilityHidden(true)
        }
    }
}

/// One kind of event: its picture with the name over it.
struct EventKindTile: View {
    let card: EventKindCard

    var body: some View {
        // Decorative: otherwise VoiceOver reads the asset's name.
        Image(decorative: card.image)
            .resizable()
            .scaledToFill()
            .frame(width: 180, height: 225)
            .overlay {
                LinearGradient(
                    colors: [MomentsColor.background.opacity(0), MomentsColor.background.opacity(0.9)],
                    startPoint: .center, endPoint: .bottom
                )
            }
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(card.title)
                        .font(MomentsFont.heading(.headline))
                        .foregroundStyle(MomentsColor.text)
                    Text(card.detail)
                        .font(MomentsFont.caption())
                        .foregroundStyle(MomentsColor.textMuted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(Spacing.sm)
            }
            .clipShape(RoundedRectangle(cornerRadius: Radius.card))
            .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(MomentsColor.border))
            .accessibilityElement(children: .combine)
    }
}
