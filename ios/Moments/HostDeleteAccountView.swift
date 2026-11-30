import AuthenticationServices
import DesignSystem
import FeatureHost
import StoreKit
import SwiftUI

/// Deleting the host's account: what goes, the reminder that the
/// subscription is Apple's to cancel, then Sign in with Apple once more as
/// the confirmation (the server refuses a session older than a few minutes).
struct HostDeleteAccountView: View {
    let account: HostAccount
    let onCancel: () -> Void

    @State private var appleNonce: AppleSignInNonce?
    @State private var message: String?
    @State private var isManagingSubscription = false

    var body: some View {
        ScrollView { content }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MomentsColor.background.ignoresSafeArea())
            .interactiveDismissDisabled(account.isDeleting)
            .manageSubscriptionsSheet(isPresented: $isManagingSubscription)
            .privacyShielded()
    }

    /// The sheet without its scroll view (also rendered by screenshot tests).
    var content: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            Text("Delete your account?")
                .font(MomentsFont.display(.title2))
                .foregroundStyle(MomentsColor.text)
                .accessibilityAddTraits(.isHeader)
            Text("Your events and every photo and video in them are deleted for good. Guests lose access right away. This can't be undone.")
                .font(MomentsFont.body())
                .foregroundStyle(MomentsColor.textMuted)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text("Deleting doesn't cancel your subscription. Only you can, with Apple. Cancel it first, or you'll keep being charged.")
                    .font(MomentsFont.body(.subheadline))
                    .foregroundStyle(MomentsColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Manage subscription") { isManagingSubscription = true }
                    .buttonStyle(.momentsSecondary)
                    .disabled(account.isDeleting)
            }
            .padding(Spacing.md)
            .background(MomentsColor.surface, in: RoundedRectangle(cornerRadius: Radius.card))
            Text("To confirm it's you, sign in with Apple once more. Your account is deleted right after.")
                .font(MomentsFont.body(.subheadline))
                .foregroundStyle(MomentsColor.textMuted)
                .fixedSize(horizontal: false, vertical: true)
            SignInWithAppleButton(.continue) { request in
                let nonce = AppleSignInNonce.random()
                appleNonce = nonce
                request.requestedScopes = []
                request.nonce = nonce.hashed
            } onCompletion: { result in
                finish(result)
            }
            .signInWithAppleButtonStyle(.white)
            .frame(minHeight: 50)
            .clipShape(RoundedRectangle(cornerRadius: Radius.control))
            .disabled(account.isDeleting)
            .opacity(account.isDeleting ? 0.5 : 1)
            .accessibilityHint(Text("Deletes your account"))
            if account.isDeleting {
                ProgressView().tint(MomentsColor.text)
                    .frame(maxWidth: .infinity)
                    .accessibilityLabel(Text("Deleting your account"))
            }
            if let message {
                Text(message)
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.accent)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button("Keep my account", action: onCancel)
                .buttonStyle(.momentsSecondary)
                .disabled(account.isDeleting)
        }
        .padding(Spacing.lg)
        .padding(.top, Spacing.xl)
    }

    private func finish(_ result: Result<ASAuthorization, any Error>) {
        let nonce = appleNonce
        appleNonce = nil
        switch HostSignInView.appleStep(result.map { HostSignInView.authorizationCode(of: $0) }) {
        case .nothing:
            break
        case .rejected:
            show(Self.message(for: .failed(.appleRejected)))
        case let .send(code):
            guard let nonce else { return show(Self.message(for: .failed(.appleRejected))) }
            message = nil
            Task {
                let outcome = await account.deleteAccount(authorizationCode: code, nonce: nonce.raw)
                // Deleted: the account signs out and the whole portal, this sheet included, goes.
                if let text = Self.message(for: outcome) { show(text) }
            }
        }
    }

    private func show(_ text: String?) {
        message = text
        if let text { AccessibilityNotification.Announcement(text).post() }
    }

    static func message(for outcome: HostAccount.DeleteOutcome) -> String? {
        switch outcome {
        case .deleted, .ignored: nil
        case .differentAccount:
            String(localized: "That's a different Apple account. Nothing was deleted. Use the one you host with.")
        case .failed(.offline): String(localized: "You're offline. Nothing was deleted. Try again.")
        case .failed(.appTooOld): String(localized: "Update Moments, then try again. Nothing was deleted.")
        case .failed: String(localized: "Your account couldn't be deleted. Nothing was removed. Try again in a minute.")
        }
    }
}
