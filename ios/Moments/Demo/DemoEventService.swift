import Foundation
import MomentsAPI
import MomentsDomain

/// The demo event's "server": the sample wedding kept in memory, so the
/// real guest screens run on it unchanged. Hearts, points and the visitor's
/// own (simulated) uploads all work; everything is gone when the demo closes.
actor DemoEventService: MomentsService {
    private var moments: [Moment] = []
    /// Moments other guests will "share" a little after opening.
    private var arrivals: [DemoContent.Item]
    private var nextSeq = 1
    /// The feed's change counter: every new moment and heart bumps it.
    private var changeCounter = 0
    private var visitorName: String
    private let openedAt: Date
    private let now: @Sendable () -> Date

    init(visitorName: String = DemoContent.visitorName, now: @escaping @Sendable () -> Date = { Date() }) {
        self.visitorName = visitorName
        self.now = now
        let openedAt = now()
        self.openedAt = openedAt
        arrivals = DemoContent.items.filter { $0.arrivesAfter != nil }
        // Oldest first: each takes the next place in the feed and the change log.
        let present = DemoContent.items.filter { $0.arrivesAfter == nil }
        moments = present.enumerated().map { index, item in
            Self.placed(
                Self.moment(from: item, createdAt: openedAt.addingTimeInterval(-Double(item.minutesAgo) * 60)),
                seq: index + 1, changeSeq: index + 1
            )
        }
        nextSeq = present.count + 1
        changeCounter = present.count
    }

    // MARK: - MomentsService

    func access(slug: String, credential: AccessCredential) async throws -> AccessGrant? { nil }

    func event(slug: String, credentials: EventCredentials) async throws -> Event {
        DemoContent.event(now: openedAt)
    }

    func eventStats(slug: String, credentials: EventCredentials) async throws -> EventStats? {
        EventStats(momentCount: moments.count, guestCount: DemoContent.otherGuestCount + 1)
    }

    func feedPage(slug: String, before: Int?, limit: Int?, credentials: EventCredentials) async throws -> FeedPage {
        let size = min(max(limit ?? 30, 1), 100)
        let upper = before ?? .max
        let older = moments.filter { $0.seq < upper }.sorted { $0.seq > $1.seq }
        let page = Array(older.prefix(size))
        return FeedPage(moments: page, nextBefore: older.count > size ? page.last?.seq : nil, cursor: changeCounter)
    }

    func feedChanges(slug: String, since: Int, limit: Int?, credentials: EventCredentials) async throws -> FeedChanges {
        releaseArrivals()
        let changed = moments.filter { $0.changeSeq > since }.sorted { $0.changeSeq < $1.changeSeq }
        return FeedChanges(upserts: changed, removed: [], cursor: changeCounter, hasMore: false)
    }

    func join(slug: String, nickname: String, avatarSeed: String?, credentials: EventCredentials) async throws -> JoinResult {
        let name = nickname.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw MomentsAPIError.invalidRequest }
        visitorName = name
        let participant = Participant(
            id: DemoContent.visitorID, eventID: DemoContent.eventID, nickname: name, avatarSeed: avatarSeed, joinedAt: openedAt
        )
        // As the server does: the token goes only to a first claim.
        return JoinResult(participant: participant, guestToken: credentials.guestToken == nil ? DemoContent.visitorToken : nil)
    }

    func setReaction(_ reacted: Bool, slug: String, momentID: String, credentials: EventCredentials) async throws -> ReactionState {
        guard let index = moments.firstIndex(where: { $0.id == momentID }) else { throw MomentsAPIError.momentNotFound }
        let moment = moments[index]
        guard moment.hasReacted != reacted else {
            return ReactionState(reacted: reacted, reactionCount: moment.reactionCount)
        }
        changeCounter += 1
        let count = max(0, moment.reactionCount + (reacted ? 1 : -1))
        moments[index] = Moment(
            id: moment.id, eventID: moment.eventID, uploaderName: moment.uploaderName, uploaderID: moment.uploaderID,
            caption: moment.caption, pointsAwarded: moment.pointsAwarded, createdAt: moment.createdAt, seq: moment.seq,
            changeSeq: changeCounter, reactionCount: count, hasReacted: reacted, media: moment.media
        )
        return ReactionState(reacted: reacted, reactionCount: count)
    }

    /// Accepted and dropped: the app already hides a reported moment itself.
    func reportMoment(slug: String, momentID: String, credentials: EventCredentials) async throws {
        guard moments.contains(where: { $0.id == momentID }) else { throw MomentsAPIError.momentNotFound }
    }

    func highlights(slug: String, limit: Int?, credentials: EventCredentials) async throws -> [Moment] {
        let hearted = moments.filter { $0.reactionCount > 0 }
            .sorted { ($0.reactionCount, $0.seq) > ($1.reactionCount, $1.seq) }
        return Array(hearted.prefix(min(max(limit ?? 12, 1), 50)))
    }

    func leaderboard(slug: String, credentials: EventCredentials) async throws -> [LeaderboardEntry] {
        var totals: [String: (name: String, points: Int, count: Int)] = [
            DemoContent.visitorID: (visitorName, 0, 0),
        ]
        for moment in moments {
            guard let id = moment.uploaderID else { continue }
            let current = totals[id] ?? (moment.uploaderName, 0, 0)
            totals[id] = (current.name, current.points + moment.pointsAwarded, current.count + 1)
        }
        // Most points first; equal points by name.
        let ordered = totals.sorted { first, second in
            if first.value.points != second.value.points { return first.value.points > second.value.points }
            return first.value.name < second.value.name
        }
        var entries: [LeaderboardEntry] = []
        for (index, entry) in ordered.enumerated() {
            // Equal points share a rank: 1, 1, 3.
            let rank = index > 0 && entries[index - 1].totalPoints == entry.value.points ? entries[index - 1].rank : index + 1
            entries.append(LeaderboardEntry(
                participantID: entry.key, nickname: entry.value.name, totalPoints: entry.value.points,
                momentCount: entry.value.count, rank: rank
            ))
        }
        return entries
    }

    // MARK: - The visitor's simulated uploads

    /// Adds what the visitor "shared" to the feed, with its points, and
    /// returns the new moment's id.
    @discardableResult
    func addVisitorMoment(media: Media, caption: String?) -> String {
        let id = "demo-visitor-\(nextSeq)"
        append(Moment(
            id: id, eventID: DemoContent.eventID, uploaderName: visitorName, uploaderID: DemoContent.visitorID,
            caption: caption, pointsAwarded: media.kind == .video ? 3 : 1, createdAt: now(), seq: 0, changeSeq: 0, media: media
        ))
        return id
    }

    // MARK: - Private

    /// Moments whose time has come since the demo opened.
    private func releaseArrivals() {
        let elapsed = now().timeIntervalSince(openedAt)
        let due = arrivals.filter { ($0.arrivesAfter ?? 0) <= elapsed }
        guard !due.isEmpty else { return }
        arrivals.removeAll { ($0.arrivesAfter ?? 0) <= elapsed }
        for item in due { append(Self.moment(from: item, createdAt: now())) }
    }

    /// Gives `moment` the next place in the feed and in the change log.
    private func append(_ moment: Moment) {
        changeCounter += 1
        moments.append(Self.placed(moment, seq: nextSeq, changeSeq: changeCounter))
        nextSeq += 1
    }

    private static func placed(_ moment: Moment, seq: Int, changeSeq: Int) -> Moment {
        Moment(
            id: moment.id, eventID: moment.eventID, uploaderName: moment.uploaderName, uploaderID: moment.uploaderID,
            caption: moment.caption, pointsAwarded: moment.pointsAwarded, createdAt: moment.createdAt, seq: seq,
            changeSeq: changeSeq, reactionCount: moment.reactionCount, hasReacted: moment.hasReacted, media: moment.media
        )
    }

    private static func moment(from item: DemoContent.Item, createdAt: Date) -> Moment {
        let guest = DemoContent.guests[item.guest]
        let media: Media
        switch item.kind {
        case .photo:
            media = Media(
                kind: .image, url: DemoMedia.url(bundled: "\(item.file).jpg"),
                thumbURL: DemoMedia.url(bundled: "\(item.file)-thumb.jpg"), width: item.width, height: item.height
            )
        case let .video(milliseconds):
            media = Media(
                kind: .video, url: DemoMedia.url(bundled: "\(item.file).mp4"),
                thumbURL: DemoMedia.url(bundled: "\(item.file)-thumb.jpg"),
                posterURL: DemoMedia.url(bundled: "\(item.file)-poster.jpg"),
                width: item.width, height: item.height, durationMilliseconds: milliseconds
            )
        }
        return Moment(
            id: item.file, eventID: DemoContent.eventID, uploaderName: guest.name, uploaderID: guest.id,
            caption: item.caption.map { String(localized: $0) }, pointsAwarded: item.points, createdAt: createdAt,
            seq: 0, changeSeq: 0, reactionCount: item.hearts, media: media
        )
    }
}
