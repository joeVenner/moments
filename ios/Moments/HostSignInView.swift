import AuthenticationServices
import CryptoKit
import DesignSystem
import FeatureHost
import SwiftUI

/// The random value that ties one Sign in with Apple request to the sign-in
/// the server then finishes: Apple gets its SHA-256, the server the raw value.
struct AppleSignInNonce: Equatable {
    let raw: String

    /// What goes in `ASAuthorizationAppleIDRequest.nonce` (lowercase hex).
    var hashed: String {
        SHA256.hash(data: Data(raw.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// 32 random bytes as unpadded base64url.
    static func random() -> AppleSignInNonce {
        var generator = SystemRandomNumberGenerator()
        let bytes = (0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
        let raw = Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return AppleSignInNonce(raw: raw)
    }
}

/// The host's sign-in, shown as a sheet from home: Sign in with Apple, and
/// the event admin login behind "Use an admin login".
struct HostSignInView: View {
    let account: HostAccount
    let onSignedIn: () -> Void
    let onCancel: () -> Void

    @State private var username = ""
    @State private var password = ""
    @State private var failure: HostAccount.SignInFailure?
    /// Whether `failure` came from the Apple button (its message sits under it).
    @State private var isAppleFailure = false
    @State private var isShowingAdminLogin = false
    /// The nonce of the Apple request in flight.
    @State private var appleNonce: AppleSignInNonce?
    @FocusState private var focus: Field?

    private enum Field { case username, password }

    var body: some View {
        ScrollView { form }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MomentsColor.background.ignoresSafeArea())
        .onChange(of: username) { failure = nil }
        .onChange(of: password) { _, new in
            if Self.passwordEditClearsFailure(new) { failure = nil }
        }
        .onChange(of: isShowingAdminLogin) {
            guard isShowingAdminLogin else { return }
            // After this update: the field doesn't exist until then.
            Task { @MainActor in focus = .username }
        }
        // Never leave a typed password behind.
        .onDisappear { password = "" }
        // A sign-in can't be walked away from half-way.
        .interactiveDismissDisabled(account.isSigningIn)
        .privacyShielded()
    }

    /// The form without its scroll view (also rendered by screenshot tests).
    var form: some View {
        VStack(spacing: Spacing.md) {
            Text("Host sign-in")
                .font(MomentsFont.display(.title2))
                .foregroundStyle(MomentsColor.text)
                .accessibilityAddTraits(.isHeader)
            Text("Sign in to host your events and manage them.")
                .font(MomentsFont.body())
                .foregroundStyle(MomentsColor.textMuted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            SignInWithAppleButton(.signIn) { request in
                let nonce = AppleSignInNonce.random()
                appleNonce = nonce
                // Nothing but the sign-in itself: no name, no email.
                request.requestedScopes = []
                request.nonce = nonce.hashed
            } onCompletion: { result in
                finishAppleSignIn(result)
            }
            // White on the charcoal page, as Apple's guidelines ask on dark backgrounds.
            .signInWithAppleButtonStyle(.white)
            .frame(height: 50)
            .clipShape(RoundedRectangle(cornerRadius: Radius.control))
            .disabled(account.isSigningIn)
            .opacity(account.isSigningIn ? 0.5 : 1)
            if let failure, isAppleFailure {
                failureText(failure)
            }
            if isShowingAdminLogin {
                adminLogin
            } else {
                Button("Use an admin login") { isShowingAdminLogin = true }
                    // Plain: orange stays for the one main action.
                    .buttonStyle(.plain)
                    .underline()
                    .font(MomentsFont.body(.subheadline))
                    .foregroundStyle(MomentsColor.textMuted)
                    .frame(minHeight: Radius.minimumTapTarget)
                    .disabled(account.isSigningIn)
            }
            Button("Cancel", action: onCancel)
                .buttonStyle(.momentsSecondary)
                .disabled(account.isSigningIn)
        }
        .padding(Spacing.lg)
        .padding(.top, Spacing.xl)
    }

    /// The event admin's username and password.
    @ViewBuilder private var adminLogin: some View {
            TextField(text: $username, prompt: Text("Username").foregroundStyle(MomentsColor.textMuted)) { Text("Username") }
                .credentialInput(.username)
                .submitLabel(.next)
                .focused($focus, equals: .username)
                .onSubmit { focus = .password }
                .momentsField()
            SecureField(text: $password, prompt: Text("Password").foregroundStyle(MomentsColor.textMuted)) { Text("Password") }
                .credentialInput(.password)
                .submitLabel(.go)
                .focused($focus, equals: .password)
                .onSubmit(signIn)
                .momentsField()
            if let failure, !isAppleFailure {
                failureText(failure)
            }
            Button(action: signIn) {
                if account.isSigningIn {
                    ProgressView().tint(MomentsColor.text)
                        .accessibilityLabel(Text("Signing in"))
                } else {
                    Text("Sign in")
                }
            }
            .buttonStyle(.momentsPrimary)
            .disabled(!canSubmit)
    }

    private func failureText(_ failure: HostAccount.SignInFailure) -> some View {
        Text(Self.message(for: failure))
            .font(MomentsFont.caption())
            .foregroundStyle(MomentsColor.accent)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func finishAppleSignIn(_ result: Result<ASAuthorization, any Error>) {
        let nonce = appleNonce
        appleNonce = nil
        switch Self.appleStep(result.map { Self.authorizationCode(of: $0) }) {
        case .nothing:
            break
        case .rejected:
            show(.appleRejected)
        case let .send(code):
            guard let nonce else { return show(.appleRejected) }
            failure = nil
            Task {
                switch await account.signInWithApple(authorizationCode: code, nonce: nonce.raw) {
                case .signedIn: onSignedIn()
                case let .failed(reason): show(reason)
                case .ignored: break
                }
            }
        }
    }

    private func show(_ reason: HostAccount.SignInFailure) {
        isAppleFailure = true
        failure = reason
        AccessibilityNotification.Announcement(Self.message(for: reason)).post()
    }

    enum AppleStep: Equatable {
        /// The host closed Apple's sheet: say nothing.
        case nothing
        case rejected
        case send(code: String)
    }

    /// What to do with Apple's answer (the code already pulled out of it).
    static func appleStep(_ result: Result<String?, any Error>) -> AppleStep {
        switch result {
        case let .success(code?) where !code.isEmpty: .send(code: code)
        case .success: .rejected
        case let .failure(error):
            (error as? ASAuthorizationError)?.code == .canceled ? .nothing : .rejected
        }
    }

    private static func authorizationCode(of authorization: ASAuthorization) -> String? {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let data = credential.authorizationCode else { return nil }
        return String(data: data, encoding: .utf8)
    }


    private var canSubmit: Bool {
        !account.isSigningIn && !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !password.isEmpty
    }

    private func signIn() {
        guard canSubmit else { return }
        Task {
            switch await account.signIn(username: username, password: password) {
            case .signedIn:
                password = ""
                onSignedIn()
            case let .failed(reason):
                password = ""
                isAppleFailure = false
                failure = reason
                focus = .password
                AccessibilityNotification.Announcement(Self.message(for: reason)).post()
            case .ignored:
                break
            }
        }
    }

    /// A failed sign-in empties the password itself; only typing a new one
    /// should take the message away, or it would never be seen.
    static func passwordEditClearsFailure(_ password: String) -> Bool {
        !password.isEmpty
    }

    static func message(for failure: HostAccount.SignInFailure) -> String {
        switch failure {
        case .invalidCredentials: String(localized: "Incorrect username or password.")
        case .locked: String(localized: "Too many attempts. Try again in 15 minutes.")
        case .unavailable: String(localized: "Host sign-in isn't available right now.")
        case .appTooOld: String(localized: "Update Moments to sign in.")
        case .offline: String(localized: "You're offline. Check your connection and try again.")
        case .failed: String(localized: "Couldn't sign in. Try again.")
        case .appleRejected: String(localized: "Apple sign-in didn't complete. Try again.")
        case .appleUnavailable: String(localized: "Apple isn't answering right now. Try again in a moment.")
        }
    }
}

private enum CredentialKind { case username, password }

private extension View {
    @ViewBuilder func credentialInput(_ kind: CredentialKind) -> some View {
        #if os(iOS)
        switch kind {
        case .username:
            textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
        case .password:
            textContentType(.password)
        }
        #else
        self
        #endif
    }
}
