import DesignSystem
import MomentsDomain
import SwiftUI

/// How a flyer looks: the website's five styles, in its order.
enum FlyerStyle: String, CaseIterable, Identifiable {
    /// White paper, serif headline: an invitation.
    case editorial
    /// A bold orange band and an oversized headline.
    case poster
    /// The app's own charcoal.
    case dark
    /// A botanical frame around a light centre.
    case leaves
    /// A photo of guests filming, under a dark veil.
    case celebration

    var id: String { rawValue }

    var name: LocalizedStringKey {
        switch self {
        case .editorial: "Editorial"
        case .poster: "Poster"
        case .dark: "Dark"
        case .leaves: "Leaves"
        case .celebration: "Celebration"
        }
    }
}

/// An A6 flyer for the host to print or send: a call to scan, the QR code
/// and the event's name, in one of the website's styles. Like the website's,
/// it prints no link: the code is the way in. The PIN is never printed: the
/// app doesn't know it, and a flyer on a wall is public.
struct EventFlyer {
    let title: String
    let slug: String
    let url: URL
    let isPrivate: Bool
    var style: FlyerStyle = .editorial

    /// A6 in points (105 × 148 mm).
    static let pageSize = CGSize(width: 297.64, height: 419.53)

    init(event: Event, url: URL, style: FlyerStyle = .editorial) {
        title = event.title
        slug = event.slug
        self.url = url
        self.style = style
        isPrivate = event.accessMode == .private
    }

    /// "party-flyer.pdf". The slug comes from the server: anything but
    /// letters, digits, "-" and "_" is dropped, so it can't name a path.
    var fileName: String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let safe = String(String.UnicodeScalarView(slug.unicodeScalars.filter { $0.isASCII && allowed.contains($0) }))
        return safe.isEmpty ? "flyer.pdf" : "\(safe.prefix(80))-flyer.pdf"
    }

    /// Renders the flyer into a one-page PDF in its own temporary folder, so
    /// two prints never write the same file (the system clears tmp).
    @MainActor func writePDF() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: fileName, directoryHint: .notDirectory)
        let renderer = ImageRenderer(content: EventFlyerPage(flyer: self))
        renderer.proposedSize = ProposedViewSize(Self.pageSize)
        var failure: Error?
        renderer.render { size, draw in
            var box = CGRect(origin: .zero, size: size)
            guard let pdf = CGContext(file as CFURL, mediaBox: &box, nil) else {
                failure = CocoaError(.fileWriteUnknown)
                return
            }
            pdf.beginPDFPage(nil)
            draw(pdf)
            pdf.endPDFPage()
            pdf.closePDF()
        }
        if let failure { throw failure }
        // render calls back only when it has something to draw.
        guard FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else {
            throw CocoaError(.fileWriteUnknown)
        }
        return file
    }
}

/// Fixed inks for the flyer: it is printed on paper, so (as on the website)
/// its light styles keep these whatever the app's theme.
private enum FlyerInk {
    static let paper = Color.white
    static let ink = Color(red: 0x18 / 255, green: 0x18 / 255, blue: 0x1B / 255)
    static let soft = Color(red: 0x3F / 255, green: 0x3F / 255, blue: 0x46 / 255)
    static let faint = Color(red: 0x52 / 255, green: 0x52 / 255, blue: 0x5B / 255)
    static let rule = Color(red: 0xE7 / 255, green: 0xE3 / 255, blue: 0xDC / 255)
}

/// The printed page itself; fixed size and text size so every flyer matches.
struct EventFlyerPage: View {
    let flyer: EventFlyer

    var body: some View {
        page
            .frame(width: EventFlyer.pageSize.width, height: EventFlyer.pageSize.height)
            .clipped()
            .environment(\.dynamicTypeSize, .large)
    }

    @ViewBuilder private var page: some View {
        switch flyer.style {
        case .editorial:
            centered(headline: MomentsColor.accentPressed, body: FlyerInk.soft, small: FlyerInk.faint, title: FlyerInk.ink,
                     brand: MomentsColor.accentPressed, hasRule: true)
                .background(FlyerInk.paper)
        case .dark:
            centered(headline: MomentsColor.text, body: MomentsColor.textMuted, small: MomentsColor.textMuted,
                     title: MomentsColor.text, brand: MomentsColor.accent, hasRule: true)
                .background(MomentsColor.background)
        case .leaves:
            centered(headline: MomentsColor.accentPressed, body: FlyerInk.soft, small: FlyerInk.faint, title: FlyerInk.ink,
                     brand: MomentsColor.accentPressed, hasRule: false)
                .background { art("FlyerLeaves") }
        case .celebration:
            centered(headline: FlyerInk.paper, body: FlyerInk.paper.opacity(0.85), small: FlyerInk.paper.opacity(0.8),
                     title: FlyerInk.paper, brand: MomentsColor.accent, hasRule: false)
                .background {
                    // Darker at the top and under the title, lighter through the middle.
                    LinearGradient(
                        stops: [
                            .init(color: .black.opacity(0.62), location: 0), .init(color: .black.opacity(0.32), location: 0.38),
                            .init(color: .black.opacity(0.45), location: 0.7), .init(color: .black.opacity(0.78), location: 1),
                        ],
                        startPoint: .top, endPoint: .bottom
                    )
                }
                .background { art("FlyerCelebration") }
        case .poster:
            poster
        }
    }

    private func art(_ name: String) -> some View {
        Image(name)
            .resizable()
            .aspectRatio(contentMode: .fill)
            .frame(width: EventFlyer.pageSize.width, height: EventFlyer.pageSize.height)
            .clipped()
    }

    /// The lens mark and the name.
    private func brand(_ color: Color, size: CGFloat = 16) -> some View {
        HStack(spacing: 5) {
            ZStack {
                Circle().stroke(color, lineWidth: size * 0.09)
                Circle().fill(color).frame(width: size * 0.3, height: size * 0.3)
            }
            .frame(width: size, height: size)
            Text(verbatim: "Moments")
                .font(.system(size: size, weight: .semibold, design: .serif))
                .foregroundStyle(color)
        }
    }

    /// The code on a white tile: scannable on any surface.
    private func code(_ side: CGFloat) -> some View {
        EventQRCodeView(url: flyer.url)
            .frame(width: side, height: side)
            .padding(6)
            .background(FlyerInk.paper, in: RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder private func pinNote(_ color: Color) -> some View {
        if flyer.isPrivate {
            Text("Private event: ask the host for the PIN.")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(color)
                .multilineTextAlignment(.center)
        }
    }

    /// Editorial, Dark, Leaves and Celebration share one centred layout.
    private func centered(headline: Color, body: Color, small: Color, title: Color, brand brandColor: Color, hasRule: Bool) -> some View {
        VStack(spacing: 0) {
            brand(brandColor)
            if hasRule {
                MomentsColor.accent.frame(width: 44, height: 1).padding(.top, 14)
            }
            Text("Caught the moment?")
                .font(.system(size: 25, weight: .semibold, design: .serif))
                .foregroundStyle(headline)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.7)
                .padding(.top, 18)
            Text("Scan & show us what you captured!")
                .font(.system(size: 12))
                .foregroundStyle(body)
                .multilineTextAlignment(.center)
                .padding(.top, 5)
            code(132).padding(.top, 20)
            Text("Scan the code above to join the feed and share your photos & videos.")
                .font(.system(size: 10))
                .foregroundStyle(small)
                .multilineTextAlignment(.center)
                .padding(.top, 16)
            pinNote(small).padding(.top, 6)
            Spacer(minLength: 8)
            Text(verbatim: flyer.title)
                .font(.system(size: 15, weight: .semibold, design: .serif))
                .foregroundStyle(title)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .minimumScaleFactor(0.6)
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 32)
        .frame(width: EventFlyer.pageSize.width, height: EventFlyer.pageSize.height)
    }

    private var poster: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                brand(FlyerInk.paper, size: 14)
                Spacer()
                Text("Live photo wall")
                    .font(.system(size: 8, weight: .medium, design: .monospaced))
                    .textCase(.uppercase)
                    .tracking(1.4)
                    .foregroundStyle(FlyerInk.paper.opacity(0.85))
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(MomentsColor.accent)
            VStack(alignment: .leading, spacing: 0) {
                Text("Caught the moment?")
                    .font(.system(size: 31, weight: .heavy, design: .serif))
                    .textCase(.uppercase)
                    .foregroundStyle(FlyerInk.ink)
                    .lineLimit(3)
                    .minimumScaleFactor(0.6)
                Text("Scan & show us what you captured!")
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .textCase(.uppercase)
                    .tracking(1.2)
                    .foregroundStyle(MomentsColor.accentPressed)
                    .padding(.top, 8)
                HStack(spacing: 14) {
                    code(116)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(FlyerInk.ink, lineWidth: 2))
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Scan & share")
                            .font(.system(size: 13, weight: .bold, design: .monospaced))
                            .textCase(.uppercase)
                            .foregroundStyle(FlyerInk.ink)
                        MomentsColor.accent.frame(width: 36, height: 4)
                    }
                }
                .padding(.top, 22)
                Text("Scan the code above to join the feed and share your photos & videos.")
                    .font(.system(size: 10))
                    .foregroundStyle(FlyerInk.soft)
                    .padding(.top, 18)
                pinNote(FlyerInk.soft).padding(.top, 6)
                Spacer(minLength: 8)
                Text(verbatim: flyer.title)
                    .font(.system(size: 17, weight: .bold, design: .serif))
                    .foregroundStyle(MomentsColor.accentPressed)
                    .lineLimit(2)
                    .minimumScaleFactor(0.6)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 22)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .frame(width: EventFlyer.pageSize.width, height: EventFlyer.pageSize.height)
        .background(FlyerInk.paper)
    }
}
