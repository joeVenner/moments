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

/// The host's sign-in, shown as a sheet from home: Sign in with Apple.
/// Admins sign in the same way; the server knows their accounts.
struct HostSignInView: View {
    let account: HostAccount
    let onSignedIn: () -> Void
    let onCancel: () -> Void

    @State private var failure: HostAccount.SignInFailure?
    /// The nonce of the Apple request in flight.
    @State private var appleNonce: AppleSignInNonce?

    var body: some View {
        ScrollView { form }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MomentsColor.background.ignoresSafeArea())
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
            .frame(minHeight: 50)
            .clipShape(RoundedRectangle(cornerRadius: Radius.control))
            .disabled(account.isSigningIn)
            .opacity(account.isSigningIn ? 0.5 : 1)
            if account.isSigningIn {
                ProgressView().tint(MomentsColor.text)
                    .accessibilityLabel(Text("Signing in"))
            }
            if let failure {
                failureText(failure)
            }
            Button("Cancel", action: onCancel)
                .buttonStyle(.momentsSecondary)
                .disabled(account.isSigningIn)
        }
        .padding(Spacing.lg)
        .padding(.top, Spacing.xl)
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

    static func authorizationCode(of authorization: ASAuthorization) -> String? {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let data = credential.authorizationCode else { return nil }
        return String(data: data, encoding: .utf8)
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
