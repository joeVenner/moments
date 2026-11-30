import DesignSystem
import FeatureHost
import StoreKit
import SwiftUI

/// Where the app's legal pages live (French under /fr).
@MainActor enum LegalLinks {
    static var terms: URL { page("terms") }
    static var privacy: URL { page("privacy") }

    private static func page(_ name: String) -> URL {
        let folder = Locale.current.language.languageCode?.identifier == "fr" ? "fr/" : ""
        return AppEnvironment.productionBaseURL.appending(path: "\(folder)\(name).html")
    }
}

/// The plans a host can subscribe to: pick one, subscribe. Prices come from
/// the App Store for the host's country.
struct HostPlanOffer: View {
    let store: HostStoreModel
    /// The tier to preselect (the plan that ended, when there was one).
    var preferredGuests: Int?

    @State private var selectedID = HostCatalog.plans[1].id

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            VStack(alignment: .leading, spacing: Spacing.xxs) {
                Text("Choose your plan")
                    .font(MomentsFont.heading())
                    .foregroundStyle(MomentsColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text("Pick the size of your event. You can change or cancel any time.")
                    .font(MomentsFont.body(.subheadline))
                    .foregroundStyle(MomentsColor.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: Spacing.xs) {
                ForEach(HostCatalog.plans, id: \.id) { plan in
                    row(id: plan.id, guests: plan.guests)
                }
            }
            if let notice = store.notice {
                Text(HostStoreNotice.message(for: notice))
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.accent)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                Task { await store.buy(selectedID) }
            } label: {
                if store.purchasingID != nil {
                    ProgressView().tint(MomentsColor.onAccent)
                        .accessibilityLabel(Text("Subscribing"))
                } else {
                    Text("Subscribe")
                }
            }
            .buttonStyle(.momentsPrimary)
            .disabled(store.isBusy || store.products[selectedID] == nil)
            if store.didFailLoadingProducts, !store.isLoadingProducts {
                Button("Prices couldn't be loaded. Try again.") { Task { await store.loadProducts() } }
                    .buttonStyle(.plain)
                    .underline()
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.textMuted)
                    .frame(minHeight: Radius.minimumTapTarget)
            }
            terms
        }
        .padding(Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MomentsColor.surface, in: RoundedRectangle(cornerRadius: Radius.sheet))
        .task { await store.loadProducts() }
        .onAppear {
            if let preferredGuests, let match = HostCatalog.plans.first(where: { $0.guests == preferredGuests }) {
                selectedID = match.id
            }
        }
    }

    private func row(id: String, guests: Int) -> some View {
        let isSelected = selectedID == id
        return Button { selectedID = id } label: {
            HStack(alignment: .center, spacing: Spacing.sm) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(isSelected ? MomentsColor.accent : MomentsColor.textMuted)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text("Up to \(guests) guests")
                        .font(MomentsFont.body())
                        .foregroundStyle(MomentsColor.text)
                    if let fit = WelcomePlan.all.first(where: { $0.guests == guests })?.fit {
                        Text(fit)
                            .font(MomentsFont.caption())
                            .foregroundStyle(MomentsColor.textMuted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let price = store.products[id]?.displayPrice {
                    Text("\(price) / month")
                        .font(MomentsFont.body(.subheadline))
                        .foregroundStyle(MomentsColor.text)
                } else if store.isLoadingProducts {
                    ProgressView().tint(MomentsColor.textMuted)
                }
            }
            .padding(Spacing.sm)
            .frame(maxWidth: .infinity, minHeight: Radius.minimumTapTarget, alignment: .leading)
            .background(MomentsColor.background, in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(isSelected ? MomentsColor.accent : MomentsColor.border))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }

    /// What App Review expects beside a subscription: how it renews, the
    /// terms, the privacy policy and a way to restore.
    private var terms: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("Billed monthly to your Apple account. Renews automatically until you cancel in Settings, at least 24 hours before the period ends.")
                .font(MomentsFont.caption())
                .foregroundStyle(MomentsColor.textMuted)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Spacing.md) { links }
                VStack(alignment: .leading, spacing: 0) { links }
            }
        }
    }

    @ViewBuilder private var links: some View {
        Link("Terms of use", destination: LegalLinks.terms).hostFootnoteLink()
        Link("Privacy policy", destination: LegalLinks.privacy).hostFootnoteLink()
        Button {
            Task { await store.restore() }
        } label: {
            Text(store.isRestoring ? "Restoring…" : "Restore purchases")
        }
        .buttonStyle(.plain)
        .hostFootnoteLink()
        .disabled(store.isBusy)
    }
}

private extension View {
    func hostFootnoteLink() -> some View {
        font(MomentsFont.caption())
            .underline()
            .foregroundStyle(MomentsColor.textMuted)
            .frame(minHeight: Radius.minimumTapTarget)
    }
}

/// One more event on the current plan, when every included one is used.
struct HostExtraEventButton: View {
    let store: HostStoreModel

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Button {
                Task { await store.buy(HostCatalog.extraEventID) }
            } label: {
                if store.purchasingID == HostCatalog.extraEventID {
                    ProgressView().tint(MomentsColor.text)
                        .accessibilityLabel(Text("Buying"))
                } else if let price = store.products[HostCatalog.extraEventID]?.displayPrice {
                    Text("Add an event · \(price)")
                } else {
                    Text("Add an event")
                }
            }
            .buttonStyle(.momentsSecondary)
            .disabled(store.isBusy || store.products[HostCatalog.extraEventID] == nil)
            if let notice = store.notice {
                Text(HostStoreNotice.message(for: notice))
                    .font(MomentsFont.caption())
                    .foregroundStyle(MomentsColor.accent)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .task { await store.loadProducts() }
    }
}

enum HostStoreNotice {
    static func message(for notice: HostStoreModel.Notice) -> String {
        switch notice {
        case .pending: String(localized: "Waiting for approval. Your plan starts as soon as the purchase is approved.")
        case .confirming: String(localized: "Payment received. We're confirming it with Apple; your plan will appear shortly. You won't be charged again.")
        case .notYours: String(localized: "This Apple account's subscription belongs to another Moments account. Sign in with that account, or cancel it in Settings first.")
        case .planRequired: String(localized: "An extra event needs an active plan first.")
        case .nothingToRestore: String(localized: "No purchases to restore for this account.")
        case .offline: String(localized: "You're offline. Your purchase is safe; we'll confirm it when you're back online.")
        case .failed: String(localized: "The purchase didn't go through. You weren't charged.")
        }
    }
}
