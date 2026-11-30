import DesignSystem
import FeatureGuest
import FeatureHost
import MomentsAPI
import SwiftUI

/// A signed-in host's Events tab: the events they joined as a guest, and
/// the ways into another (scan, paste a link). Everyone else sees
/// `LandingView`.
struct HomeView: View {
    let navigation: AppNavigation
    let myEvents: MyEventsModel
    /// Shown in the join card instead of the usual hint, e.g. after a slideshow link.
    let notice: String?
    /// Opens the scanner; nil on a device without a camera.
    let onScan: (() -> Void)?
    let isScanBusy: Bool

    /// The host's account and events, for the Hosting tab and every host
    /// screen behind it.
    struct Host {
        let account: HostAccount
        let events: HostEventsModel
        let service: any HostService
        /// Loads moment thumbnails (host URLs carry their own signature).
        let mediaFetcher: MediaFetcher
        /// "Download everything" to Photos.
        let downloads: HostDownloads
        /// Buying and restoring hosting plans.
        let store: HostStoreModel
    }

    @FocusState private var isLinkFocused: Bool

    var body: some View {
        // Scrolls only when needed: large text sizes with the keyboard up.
        ScrollView { content }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MomentsColor.background)
            // Reloads each time home is built (e.g. back from an event, which
            // replaces the whole shell) and on returning to the Events tab.
            .task { await myEvents.load() }
            .refreshable { await myEvents.load() }
    }

    /// Everything without the scroll view (also rendered by screenshot tests).
    var content: some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text("Events")
                    .font(MomentsFont.display())
                    .foregroundStyle(MomentsColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(notice ?? String(localized: "The events you joined as a guest, and the way into the next one."))
                    .font(MomentsFont.body())
                    .foregroundStyle(MomentsColor.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let onScan {
                Button(action: onScan) {
                    Label("Scan QR code", systemImage: "qrcode.viewfinder")
                }
                .buttonStyle(.momentsPrimary)
                .disabled(isScanBusy)
            }
            if !myEvents.entries.isEmpty {
                // The list carries its own "Your events" heading.
                MyEventsList(entries: myEvents.entries, open: navigation.open)
            }
            LinkJoinCard(navigation: navigation, isPrimary: onScan == nil, isFocused: $isLinkFocused)
            DemoEventCard(action: navigation.openDemo)
            if myEvents.phase == .unavailable {
                // The keychain is locked (or unreadable); pull to refresh retries.
                Text("Your events can't be shown right now. Pull down to try again.")
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.lg)
        .padding(.top, Spacing.xl)
        .padding(.bottom, Spacing.lg)
    }
}

/// "Have a link?": paste an event's link to open it.
struct LinkJoinCard: View {
    let navigation: AppNavigation
    /// The one orange button on screen when there is no Scan button.
    let isPrimary: Bool
    var isFocused: FocusState<Bool>.Binding

    @State private var link = ""
    @State private var isRejected = false

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Text("Have a link?")
                .font(MomentsFont.heading())
                .foregroundStyle(MomentsColor.text)
                .fixedSize(horizontal: false, vertical: true)
            Text("Paste the event's link from the invitation.")
                .font(MomentsFont.body(.subheadline))
                .foregroundStyle(MomentsColor.textMuted)
                .fixedSize(horizontal: false, vertical: true)
            TextField(text: $link, prompt: Text("Event link").foregroundStyle(MomentsColor.textMuted)) { Text("Event link") }
                .linkInput()
                .submitLabel(.go)
                .focused(isFocused)
                .onSubmit(open)
                .onChange(of: link) { isRejected = false }
                .momentsField()
            if isRejected {
                Text("That isn't a Moments event link.")
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.accent)
            }
            if isPrimary {
                openButton.buttonStyle(.momentsPrimary)
            } else {
                openButton.buttonStyle(.momentsSecondary)
            }
        }
        .padding(Spacing.md)
        .background(MomentsColor.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).stroke(MomentsColor.border))
    }

    private var openButton: some View {
        Button("Open event", action: open)
            .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private func open() {
        if navigation.handle(text: link) {
            link = ""
            isFocused.wrappedValue = false
        } else {
            isRejected = true
            AccessibilityNotification.Announcement(String(localized: "That isn't a Moments event link.")).post()
        }
    }
}

private extension View {
    @ViewBuilder func linkInput() -> some View {
        #if os(iOS)
        keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        self
        #endif
    }
}

/// The lens mark: an orange ring around a dot, as on the app icon.
struct BrandMark: View {
    let size: CGFloat

    var body: some View {
        ZStack {
            Circle().strokeBorder(MomentsColor.accent, lineWidth: size * 0.17)
            Circle().fill(MomentsColor.accent).frame(width: size * 0.3, height: size * 0.3)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
