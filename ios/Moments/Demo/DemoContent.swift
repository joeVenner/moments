import Foundation
import MomentsDomain

/// The sample wedding people can open from the landing: who shared what.
/// Its photos and videos are files in the app (`Demo/Media`, sources in
/// `docs/ios-demo-assets.md`); nothing here touches the network.
enum DemoContent {
    // The router never produces this slug for a real link's event: the demo
    // has its own service and store, so even a real event of the same name
    // would never meet it.
    static let slug: EventSlug = {
        guard let slug = EventSlug("john-and-sarah-demo") else { preconditionFailure("the demo slug is a valid slug") }
        return slug
    }()
    static let eventID = "demo-event"
    /// The visitor is already a guest, so the demo opens on the feed.
    static let visitorID = "demo-visitor"
    static let visitorToken = "demo-visitor-token"
    /// Guests "at the wedding", more than the few who shared.
    static let otherGuestCount = 41

    static var title: String { String(localized: "John & Sarah (demo)") }
    /// Not "You": the leaderboard already badges the visitor's row with that.
    static var visitorName: String { String(localized: "Guest", comment: "The visitor's guest name in the demo event.") }

    static func event(now: Date) -> Event {
        Event(
            id: eventID, slug: slug.value, title: title, type: "wedding", mainCharacters: "John & Sarah",
            coverImageURL: DemoMedia.url(bundled: "demo-cover.jpg"),
            createdAt: now.addingTimeInterval(-3 * 24 * 3600), startsAt: now.addingTimeInterval(-5 * 3600)
        )
    }

    struct Guest: Sendable {
        let id: String
        let name: String
    }

    static let guests = [
        Guest(id: "demo-guest-1", name: "Emma"),
        Guest(id: "demo-guest-2", name: "Lucas"),
        Guest(id: "demo-guest-3", name: "Sofia"),
        Guest(id: "demo-guest-4", name: "Noah"),
        Guest(id: "demo-guest-5", name: "Mia"),
        Guest(id: "demo-guest-6", name: "Liam"),
    ]

    struct Item: Sendable {
        enum Kind: Sendable { case photo, video(milliseconds: Int) }

        let kind: Kind
        /// File name in `Demo/Media` without its extension.
        let file: String
        /// Index into `guests`.
        let guest: Int
        let caption: LocalizedStringResource?
        let hearts: Int
        let width: Int
        let height: Int
        let minutesAgo: Int
        /// Seconds after the demo opens at which a guest "shares" it, so the
        /// visitor sees the feed is live; nil: there from the start.
        var arrivesAfter: TimeInterval?

        var isVideo: Bool {
            if case .video = kind { true } else { false }
        }

        /// As on the server: a video is worth three photos.
        var points: Int { isVideo ? 3 : 1 }
    }

    /// Oldest first.
    static let items: [Item] = [
        photo("demo-photo-03", by: 1, "Before everyone arrived", hearts: 5, width: 934, minutesAgo: 190),
        photo("demo-photo-08", by: 2, nil, hearts: 2, width: 1050, minutesAgo: 171),
        photo("demo-photo-12", by: 5, nil, hearts: 3, minutesAgo: 160),
        photo("demo-photo-04", by: 0, "The bouquet", hearts: 10, minutesAgo: 148),
        photo("demo-photo-10", by: 4, nil, hearts: 2, minutesAgo: 121),
        video("demo-video-02", by: 3, nil, hearts: 4, milliseconds: 6000, minutesAgo: 96),
        photo("demo-photo-05", by: 1, "Dinner under the lights", hearts: 6, minutesAgo: 80),
        photo("demo-photo-11", by: 2, nil, hearts: 3, minutesAgo: 71),
        photo("demo-photo-07", by: 5, "The cake!", hearts: 8, minutesAgo: 55),
        video("demo-video-03", by: 0, nil, hearts: 5, milliseconds: 5480, minutesAgo: 41),
        photo("demo-photo-01", by: 4, "They can't stop smiling", hearts: 15, minutesAgo: 24),
        photo("demo-photo-09", by: 3, nil, hearts: 4, minutesAgo: 17),
        photo("demo-photo-02", by: 2, "Cheers to John & Sarah", hearts: 7, minutesAgo: 9),
        photo("demo-photo-06", by: 0, "First dance", hearts: 3, minutesAgo: 0, arrivesAfter: 12),
        video("demo-video-01", by: 1, "Sparkler send-off", hearts: 1, milliseconds: 6000, minutesAgo: 0, arrivesAfter: 40),
    ]

    private static func photo(
        _ file: String, by guest: Int, _ caption: LocalizedStringResource?, hearts: Int, width: Int = 933,
        minutesAgo: Int, arrivesAfter: TimeInterval? = nil
    ) -> Item {
        Item(
            kind: .photo, file: file, guest: guest, caption: caption, hearts: hearts, width: width, height: 1400,
            minutesAgo: minutesAgo, arrivesAfter: arrivesAfter
        )
    }

    private static func video(
        _ file: String, by guest: Int, _ caption: LocalizedStringResource?, hearts: Int, milliseconds: Int,
        minutesAgo: Int, arrivesAfter: TimeInterval? = nil
    ) -> Item {
        Item(
            kind: .video(milliseconds: milliseconds), file: file, guest: guest, caption: caption, hearts: hearts,
            width: 540, height: 960, minutesAgo: minutesAgo, arrivesAfter: arrivesAfter
        )
    }
}
