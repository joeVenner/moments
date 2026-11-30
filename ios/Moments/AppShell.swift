import AVFoundation
import DesignSystem
import FeatureGuest
import FeatureHost
import SwiftUI
import UIKit

/// A signed-in host's two places, with Scan between them in the bottom bar.
enum AppTab: Hashable {
    case events, hosting
}

/// Which tab is showing, and whether Hosting was ever opened. Hosting stays
/// unbuilt until then, so a guest's launch never loads host events.
struct AppTabState: Equatable {
    /// What switching to a tab should refresh.
    enum Refresh: Equatable {
        case myEvents, hostAccount
    }

    private(set) var tab = AppTab.events
    private(set) var hasOpenedHosting = false
    /// Whether the host portal has been shown since the last sign-out.
    private(set) var hasEnteredPortal = false

    /// The host portal is showing. Its first showing (a sign-in, or a
    /// launch already signed in) opens on Hosting; later ones (back from
    /// an event) keep the tab the host was on.
    mutating func enterPortal() -> Refresh? {
        guard !hasEnteredPortal else { return nil }
        hasEnteredPortal = true
        return select(.hosting)
    }

    /// Signed out: the next host starts fresh.
    mutating func leavePortal() {
        self = AppTabState()
    }

    /// Shows `newTab`; nil when it was already showing.
    mutating func select(_ newTab: AppTab) -> Refresh? {
        guard newTab != tab else { return nil }
        tab = newTab
        switch newTab {
        case .hosting:
            hasOpenedHosting = true
            return .hostAccount
        case .events:
            return .myEvents
        }
    }
}

/// The home of the app. Signed out, it is the landing: one page, no tab
/// bar. Signed in as a host, it is the host portal: Hosting and Events
/// under a bottom bar whose middle button scans an event's QR code.
struct AppShell: View {
    let navigation: AppNavigation
    let myEvents: MyEventsModel
    let host: HomeView.Host
    let notice: String?
    /// The welcome's choice, opened (and cleared) when the shell appears.
    @Binding var opening: WelcomeChoice?
    /// Kept by the root, so coming back from an event keeps the tab.
    @Binding var tabs: AppTabState

    @Environment(\.scenePhase) private var scenePhase
    @State private var scanSheet: ScanSheet?
    // Read now, so the Scan button is there from the first frame.
    @State private var cameraAccess = CameraAccess.current
    @State private var isRequestingCamera = false
    @State private var isKeyboardUp = false
    @State private var isShowingSignIn = false

    private var isHost: Bool {
        if case .signedIn = host.account.state { true } else { false }
    }

    var body: some View {
        Group {
            if isHost { portal } else { landing }
        }
        // Signing in opens the portal on Hosting; signing out starts over.
        .onChange(of: isHost, initial: true) {
            if isHost {
                isShowingSignIn = false
                apply(tabs.enterPortal())
                // A notice (e.g. after a slideshow link) is on the Events tab.
                if notice != nil { select(.events) }
            } else {
                tabs.leavePortal()
            }
        }
        .sheet(isPresented: $isShowingSignIn) {
            HostSignInView(account: host.account) {
                isShowingSignIn = false
            } onCancel: {
                isShowingSignIn = false
            }
            .momentsButtonDefaults()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            isKeyboardUp = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            isKeyboardUp = false
        }
        .background(MomentsColor.background.ignoresSafeArea())
        .onAppear {
            cameraAccess = CameraAccess.current
            openWelcomeChoice()
            #if DEBUG
            // MOMENTS_OPEN_SIGN_IN=1 opens the sign-in sheet at launch (simulator checks).
            if ProcessInfo.processInfo.environment["MOMENTS_OPEN_SIGN_IN"] == "1", !isHost { isShowingSignIn = true }
            #endif
        }
        // Picks up expiry and a keychain that was locked at launch.
        .onChange(of: scenePhase, initial: true) {
            if scenePhase == .active { host.account.refresh() }
        }
        .fullScreenCover(item: $scanSheet) { sheet in
            Group {
                switch sheet {
                case .scanner:
                    QRScannerSheet { text in
                        guard navigation.handle(text: text) else { return false }
                        scanSheet = nil
                        return true
                    } onCancel: {
                        scanSheet = nil
                    } onUnavailable: {
                        scanSheet = .denied
                    }
                case .denied:
                    CameraDeniedSheet { scanSheet = nil } onGranted: { scanSheet = .scanner }
                }
            }
            .momentsButtonDefaults()
        }
    }

    private var landing: some View {
        LandingView(
            navigation: navigation, myEvents: myEvents, notice: notice,
            onScan: scanAction, isScanBusy: isRequestingCamera, onLogIn: { isShowingSignIn = true }
        )
    }

    private var portal: some View {
        // Both tabs stay alive, so each keeps its scroll and navigation.
        ZStack {
            HomeView(
                navigation: navigation, myEvents: myEvents, notice: notice,
                onScan: scanAction, isScanBusy: isRequestingCamera
            )
            .tabContent(isSelected: tabs.tab == .events)
            if tabs.hasOpenedHosting {
                HostingTab(host: host).tabContent(isSelected: tabs.tab == .hosting)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // Out of the way while typing, as the system tab bar does.
            if !isKeyboardUp {
                AppTabBar(selection: Binding { tabs.tab } set: { select($0) }, onScan: scanAction, isScanBusy: isRequestingCamera)
            }
        }
    }

    private func openWelcomeChoice() {
        guard let choice = WelcomeChoice.take(&opening) else { return }
        switch choice {
        // Without a camera, the landing's link field is the way in.
        case .join: startScanning()
        // A host already signed in is on Hosting anyway.
        case .host: if !isHost { isShowingSignIn = true }
        }
    }

    private func select(_ newTab: AppTab) {
        apply(tabs.select(newTab))
    }

    private func apply(_ refresh: AppTabState.Refresh?) {
        guard let refresh else { return }
        // Typing in a tab that just went out of sight would leave its keyboard up.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        switch refresh {
        case .hostAccount: host.account.refresh()
        case .myEvents: Task { await myEvents.load() }
        }
    }

    /// Opens the scanner; nil on a device without a camera.
    private var scanAction: (() -> Void)? {
        guard cameraAccess != .unsupported else { return nil }
        return { startScanning() }
    }

    private enum ScanSheet: String, Identifiable {
        case scanner, denied
        var id: String { rawValue }
    }

    private func startScanning() {
        cameraAccess = CameraAccess.current
        switch cameraAccess {
        case .unsupported: return
        case .granted: scanSheet = .scanner
        case .denied: scanSheet = .denied
        case .notDetermined:
            isRequestingCamera = true
            Task {
                let isGranted = await AVCaptureDevice.requestAccess(for: .video)
                isRequestingCamera = false
                cameraAccess = CameraAccess.current
                scanSheet = isGranted ? .scanner : .denied
            }
        }
    }
}

/// Hosting · Scan · Events.
struct AppTabBar: View {
    @Binding var selection: AppTab
    /// Nil on a device without a camera: the middle button goes.
    let onScan: (() -> Void)?
    let isScanBusy: Bool

    var body: some View {
        HStack(alignment: .center) {
            tabButton(.hosting, title: "Hosting", systemImage: "star", selectedImage: "star.fill")
            Spacer(minLength: Spacing.md)
            if let onScan {
                Button(action: onScan) {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(MomentsColor.onAccent)
                        .frame(width: 56, height: 56)
                        .background(MomentsColor.accent, in: Circle())
                }
                .disabled(isScanBusy)
                .accessibilityLabel(Text("Scan a QR code"))
                Spacer(minLength: Spacing.md)
            }
            tabButton(.events, title: "Events", systemImage: "calendar", selectedImage: "calendar")
        }
        .padding(.horizontal, Spacing.xl)
        .padding(.vertical, Spacing.xs)
        .frame(maxWidth: .infinity)
        .background(MomentsColor.background.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { MomentsColor.border.frame(height: 1) }
        // A tab bar keeps its size; long-press shows the label large instead.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func tabButton(_ tab: AppTab, title: LocalizedStringKey, systemImage: String, selectedImage: String) -> some View {
        let isSelected = selection == tab
        return Button { selection = tab } label: {
            VStack(spacing: Spacing.xxs) {
                Image(systemName: isSelected ? selectedImage : systemImage)
                    .font(.system(size: 22))
                    // Symbols differ in height; a fixed box keeps the labels level.
                    .frame(height: 28)
                Text(title)
                    .font(MomentsFont.caption(.caption2))
                    .fontWeight(isSelected ? .semibold : .regular)
            }
            .foregroundStyle(isSelected ? MomentsColor.accent : MomentsColor.textMuted)
            .frame(minWidth: 72, minHeight: Radius.minimumTapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityShowsLargeContentViewer()
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

/// The Hosting tab: the host's events. Signing out swaps the whole portal
/// for the landing.
struct HostingTab: View {
    let host: HomeView.Host

    var body: some View {
        HostEventsView(host: host)
            .onAppear { host.account.refresh() }
    }
}

private extension View {
    /// A tab's content: hidden from sight, touch and VoiceOver when not selected.
    func tabContent(isSelected: Bool) -> some View {
        opacity(isSelected ? 1 : 0)
            .allowsHitTesting(isSelected)
            .accessibilityHidden(!isSelected)
    }
}
