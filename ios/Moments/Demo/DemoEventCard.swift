import DesignSystem
import SwiftUI
import UIKit

/// The demo event's way in on the landing: its cover, its name and what
/// opening it does.
struct DemoEventCard: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                cover
                HStack(alignment: .center, spacing: Spacing.sm) {
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text("Try a sample event")
                            .font(MomentsFont.heading())
                            .foregroundStyle(MomentsColor.text)
                        Text("Open a sample wedding, heart a few moments and try sharing. Nothing leaves your phone.")
                            .font(MomentsFont.body(.subheadline))
                            .foregroundStyle(MomentsColor.textMuted)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.forward")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(MomentsColor.textMuted)
                        .accessibilityHidden(true)
                }
                .padding(Spacing.md)
            }
            .background(MomentsColor.surface)
            .clipShape(RoundedRectangle(cornerRadius: Radius.card))
            .overlay(RoundedRectangle(cornerRadius: Radius.card).stroke(MomentsColor.border))
            .contentShape(RoundedRectangle(cornerRadius: Radius.card))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    private var cover: some View {
        Color.clear
            .frame(height: 168)
            .overlay {
                if let image = DemoCover.image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    EventBannerScene(type: "wedding")
                }
            }
            .overlay {
                LinearGradient(colors: [.clear, .black.opacity(0.7)], startPoint: .center, endPoint: .bottom)
            }
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text("Wedding")
                        .font(MomentsFont.caption(.caption2))
                        .fontWeight(.semibold)
                        .textCase(.uppercase)
                        .foregroundStyle(MomentsColor.accent)
                    Text(DemoContent.title)
                        .font(MomentsFont.display(.title2))
                        .foregroundStyle(.white)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(Spacing.md)
            }
            .clipped()
            .accessibilityHidden(true)
    }
}

/// The demo's cover picture, read from the app once.
@MainActor
enum DemoCover {
    static let image: UIImage? = Bundle.main.url(forResource: "demo-cover", withExtension: "jpg")
        .flatMap { UIImage(contentsOfFile: $0.path(percentEncoded: false)) }
}
