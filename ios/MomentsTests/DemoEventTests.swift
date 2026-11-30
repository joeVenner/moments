import AppRouting
import AVFoundation
import CredentialStore
import FeatureGuest
import Foundation
@testable import MediaPipeline
import MomentsAPI
import MomentsDomain
import Testing
import UploadEngine
@testable import Moments

/// A clock tests move by hand.
private final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { date } }
    func advance(_ seconds: TimeInterval) { lock.withLock { date = date.addingTimeInterval(seconds) } }
}

private let slug = DemoContent.slug.value
private let visitor = EventCredentials(guestToken: DemoContent.visitorToken)

private func makeService(_ clock: TestClock = TestClock()) -> DemoEventService {
    DemoEventService(visitorName: "Guest", now: { clock.now })
}

private func temporaryFolder() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "DemoTests-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

/// Stages a small file for `id` and returns it as an upload.
private func stagedUpload(id: UUID = UUID(), in root: URL, type: String = "image/jpeg", caption: String? = nil) throws -> QueuedUpload {
    let folder = root.appending(path: id.uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let name = type.hasPrefix("video/") ? "clip.mp4" : "photo.jpg"
    try Data("bytes".utf8).write(to: folder.appending(path: name))
    let file = try #require(QueuedUpload.StagedFile(
        relativePath: StagingArea.relativePath(for: id, name: name), size: 5, contentType: type
    ))
    return QueuedUpload(id: id, eventSlug: slug, file: file, caption: caption, createdAt: Date())
}

@Suite struct DemoEventServiceTests {
    private var present: [DemoContent.Item] { DemoContent.items.filter { $0.arrivesAfter == nil } }

    @Test func theFeedOpensNewestFirstWithEverythingAlreadyShared() async throws {
        let service = makeService()
        let page = try await service.feedPage(slug: slug, before: nil, limit: nil, credentials: visitor)
        #expect(page.moments.count == present.count)
        #expect(page.moments.map(\.seq) == page.moments.map(\.seq).sorted(by: >))
        #expect(page.nextBefore == nil)
        #expect(page.moments.first?.id == present.last?.file)
        let stats = try await service.eventStats(slug: slug, credentials: visitor)
        #expect(stats == EventStats(momentCount: present.count, guestCount: DemoContent.otherGuestCount + 1))
    }

    @Test func pagesWalkBackThroughTheFeed() async throws {
        let service = makeService()
        let first = try await service.feedPage(slug: slug, before: nil, limit: 5, credentials: visitor)
        #expect(first.moments.count == 5)
        let before: Int = try #require(first.nextBefore)
        let second = try await service.feedPage(slug: slug, before: before, limit: 100, credentials: visitor)
        #expect(second.moments.count == present.count - 5)
        #expect(second.nextBefore == nil)
        #expect(Set(first.moments.map(\.id)).isDisjoint(with: second.moments.map(\.id)))
    }

    @Test func otherGuestsShareAfterAWhile() async throws {
        let clock = TestClock()
        let service = makeService(clock)
        let cursor = try await service.feedPage(slug: slug, before: nil, limit: nil, credentials: visitor).cursor
        #expect(try await service.feedChanges(slug: slug, since: cursor, limit: nil, credentials: visitor).upserts.isEmpty)
        clock.advance(13)
        let first = try await service.feedChanges(slug: slug, since: cursor, limit: nil, credentials: visitor)
        #expect(first.upserts.map(\.id) == ["demo-photo-06"])
        #expect(first.cursor > cursor)
        clock.advance(60)
        let second = try await service.feedChanges(slug: slug, since: first.cursor, limit: nil, credentials: visitor)
        #expect(second.upserts.map(\.id) == ["demo-video-01"])
        // Nothing arrives twice.
        #expect(try await service.feedChanges(slug: slug, since: second.cursor, limit: nil, credentials: visitor).upserts.isEmpty)
    }

    @Test func aHeartCountsOnceAndShowsInTheChanges() async throws {
        let service = makeService()
        let page = try await service.feedPage(slug: slug, before: nil, limit: nil, credentials: visitor)
        let moment = try #require(page.moments.first)
        let hearted = try await service.setReaction(true, slug: slug, momentID: moment.id, credentials: visitor)
        #expect(hearted == ReactionState(reacted: true, reactionCount: moment.reactionCount + 1))
        // The same request again changes nothing.
        #expect(try await service.setReaction(true, slug: slug, momentID: moment.id, credentials: visitor) == hearted)
        let changes = try await service.feedChanges(slug: slug, since: page.cursor, limit: nil, credentials: visitor)
        #expect(changes.upserts.map(\.id) == [moment.id])
        #expect(changes.upserts.first?.hasReacted == true)
        let removed = try await service.setReaction(false, slug: slug, momentID: moment.id, credentials: visitor)
        #expect(removed == ReactionState(reacted: false, reactionCount: moment.reactionCount))
        await #expect(throws: MomentsAPIError.momentNotFound) {
            _ = try await service.setReaction(true, slug: slug, momentID: "nope", credentials: visitor)
        }
    }

    @Test func theLeaderboardRanksByPointsWithTheVisitorOnIt() async throws {
        let service = makeService()
        let board = try await service.leaderboard(slug: slug, credentials: visitor)
        #expect(board.map(\.totalPoints) == board.map(\.totalPoints).sorted(by: >))
        #expect(board.count == DemoContent.guests.count + 1)
        let me = try #require(board.first { $0.participantID == DemoContent.visitorID })
        #expect(me.totalPoints == 0)
        #expect(me.rank == board.count)
        // Equal points share a rank, and the next rank skips.
        for (index, entry) in board.enumerated().dropFirst() {
            let previous = board[index - 1]
            #expect(entry.rank == (entry.totalPoints == previous.totalPoints ? previous.rank : index + 1))
        }
        #expect(board.reduce(0) { $0 + $1.totalPoints } == present.reduce(0) { $0 + $1.points })
    }

    @Test func whatTheVisitorSharesEarnsPointsAndClimbs() async throws {
        let service = makeService()
        let cursor = try await service.feedPage(slug: slug, before: nil, limit: nil, credentials: visitor).cursor
        let video = Media(kind: .video, url: DemoMedia.url(staged: "\(UUID().uuidString)/clip.mp4"))
        let id = await service.addVisitorMoment(media: video, caption: "Mine")
        let changes = try await service.feedChanges(slug: slug, since: cursor, limit: nil, credentials: visitor)
        let added = try #require(changes.upserts.first { $0.id == id })
        #expect(added.pointsAwarded == 3)
        #expect(added.uploaderID == DemoContent.visitorID)
        #expect(added.caption == "Mine")
        let board = try await service.leaderboard(slug: slug, credentials: visitor)
        let me = try #require(board.first { $0.participantID == DemoContent.visitorID })
        #expect(me.totalPoints == 3)
        #expect(me.momentCount == 1)
        #expect(me.rank < board.count)
    }

    @Test func highlightsAreTheMostHeartedFirst() async throws {
        let service = makeService()
        let highlights = try await service.highlights(slug: slug, limit: 3, credentials: visitor)
        #expect(highlights.count == 3)
        #expect(highlights.map(\.reactionCount) == highlights.map(\.reactionCount).sorted(by: >))
        #expect(highlights.first?.reactionCount == present.map(\.hearts).max())
    }

    @Test func joiningKeepsTheVisitorsNameAndHandsATokenOnce() async throws {
        let service = makeService()
        let first = try await service.join(slug: slug, nickname: "  Sam ", avatarSeed: nil, credentials: EventCredentials())
        #expect(first.participant.nickname == "Sam")
        #expect(first.guestToken == DemoContent.visitorToken)
        let again = try await service.join(slug: slug, nickname: "Sam", avatarSeed: nil, credentials: visitor)
        #expect(again.guestToken == nil)
        #expect(again.participant.id == DemoContent.visitorID)
        let board = try await service.leaderboard(slug: slug, credentials: visitor)
        #expect(board.contains { $0.nickname == "Sam" })
    }
}

@Suite struct DemoMediaTests {
    private let media = DemoMedia(resources: URL(filePath: "/app/"), stagingRoot: URL(filePath: "/tmp/staging/"))

    @Test func demoURLsResolveToTheirFiles() throws {
        let bundled = try #require(URL(string: DemoMedia.url(bundled: "demo-photo-01.jpg")))
        #expect(media.file(for: bundled)?.path(percentEncoded: false) == "/app/demo-photo-01.jpg")
        let owner = UUID()
        let staged = try #require(URL(string: DemoMedia.url(staged: "\(owner.uuidString)/photo.heic")))
        #expect(media.file(for: staged)?.path(percentEncoded: false) == "/tmp/staging/\(owner.uuidString)/photo.heic")
    }

    @Test(arguments: [
        "https://moments-hq.com/media/demo-photo-01.jpg",
        "http://demo.moments.invalid/media/demo-photo-01.jpg",
        "https://demo.moments.invalid/media/secret.plist",
        "https://demo.moments.invalid/media/../Info.plist",
        "https://demo.moments.invalid/media/a/demo-photo-01.jpg",
        "https://demo.moments.invalid/staged/not-a-uuid/photo.jpg",
        "https://demo.moments.invalid/staged/6F9619FF-8B86-D011-B42D-00C04FC964FF/../x",
        "https://demo.moments.invalid/staged/6F9619FF-8B86-D011-B42D-00C04FC964FF/a/b",
        "https://demo.moments.invalid/staged/6F9619FF-8B86-D011-B42D-00C04FC964FF/%2E%2E",
        "https://demo.moments.invalid/other/demo-photo-01.jpg",
    ])
    func anythingElseIsRefused(_ text: String) throws {
        #expect(media.file(for: try #require(URL(string: text))) == nil)
    }

    @Test func everySampleMomentHasItsFilesInTheApp() throws {
        let resources = try #require(Bundle.main.resourceURL)
        var names = ["demo-cover.jpg"]
        for item in DemoContent.items {
            names += ["\(item.file)-thumb.jpg"]
            names += item.isVideo ? ["\(item.file).mp4", "\(item.file)-poster.jpg"] : ["\(item.file).jpg"]
        }
        for name in names {
            #expect(FileManager.default.fileExists(atPath: resources.appending(path: name).path(percentEncoded: false)), "\(name) is missing")
        }
        #expect(Set(DemoContent.items.map(\.file)).count == DemoContent.items.count)
        #expect(DemoContent.items.allSatisfy { DemoContent.guests.indices.contains($0.guest) })
    }

    @Test func theFetcherReadsFilesAndNeverTheNetwork() async throws {
        let resources = try #require(Bundle.main.resourceURL)
        let fetcher = try DemoMedia(resources: resources, stagingRoot: try temporaryFolder()).fetcher()
        let thumb = try #require(URL(string: DemoMedia.url(bundled: "demo-photo-01-thumb.jpg")))
        let data = try await fetcher.data(for: thumb, accessGrant: nil)
        #expect(data.count > 1000)
        #expect(DemoMedia.pixelSize(of: resources.appending(path: "demo-photo-01-thumb.jpg"))?.height == 480)
        await #expect(throws: MomentsAPIError.eventNotFound) {
            _ = try await fetcher.data(for: try #require(URL(string: DemoMedia.url(bundled: "demo-missing.jpg"))), accessGrant: nil)
        }
    }

    @Test func demoVideosPlayFromTheirFiles() async throws {
        let resources = try #require(Bundle.main.resourceURL)
        let fetcher = try DemoMedia(resources: resources, stagingRoot: try temporaryFolder()).fetcher()
        let remote = try #require(URL(string: DemoMedia.url(bundled: "demo-video-01.mp4")))
        let file = try #require(fetcher.localFile(for: remote))
        #expect(file.isFileURL)
        let asset = AVURLAsset(url: file)
        #expect(try await asset.load(.isPlayable))
        #expect(try await asset.load(.duration).seconds > 4)
        // A real event's video has no file here: it plays from its URL.
        #expect(fetcher.localFile(for: try #require(URL(string: "https://moments-hq.com/media/a.mp4"))) == nil)
        #expect(fetcher.localFile(for: try #require(URL(string: DemoMedia.url(bundled: "demo-missing.mp4")))) == nil)
    }
}

@Suite struct DemoUploadsTests {
    private let fast = DemoUploads.Pace(photoParts: 3, videoParts: 4, step: .zero, finishing: .zero, wait: { _ in await Task.yield() })

    @Test func aSharedPhotoIsPlayedThenLandsInTheFeed() async throws {
        let root = try temporaryFolder()
        let service = makeService()
        let uploads = DemoUploads(service: service, stagingRoot: root, pace: fast)
        let cursor = try await service.feedPage(slug: slug, before: nil, limit: nil, credentials: visitor).cursor
        let upload = try stagedUpload(in: root, caption: "Hello")
        var seen: [QueuedUpload.Phase] = []
        let stream = await uploads.updates()
        let watching = Task {
            for await items in stream {
                if let phase = items.first?.phase, seen.last != phase { seen.append(phase) }
                if case .done = items.first?.phase { break }
            }
            return seen
        }
        #expect(await uploads.submit(upload) == .accepted)
        #expect(await uploads.submit(upload) == .duplicate)
        await uploads.waitUntilIdle()
        let phases = await watching.value
        guard case let .done(momentID)? = phases.last else {
            Issue.record("the upload never finished: \(phases)")
            return
        }
        let changes = try await service.feedChanges(slug: slug, since: cursor, limit: nil, credentials: visitor)
        let added = try #require(changes.upserts.first { $0.id == momentID })
        #expect(added.caption == "Hello")
        #expect(added.pointsAwarded == 1)
        #expect(added.media.kind == .image)
        #expect(added.media.url == DemoMedia.url(staged: upload.file.relativePath))
    }

    @Test func theBarFillsAsTheUploadPlays() async throws {
        let root = try temporaryFolder()
        let uploads = DemoUploads(service: makeService(), stagingRoot: root, pace: fast)
        let stream = await uploads.updates()
        let watching = Task {
            var fractions: [Double] = []
            for await items in stream {
                guard let item = items.first else { continue }
                if item.phase == .uploading { fractions.append(item.uploadedFraction) }
                if item.isFinished { break }
            }
            return fractions
        }
        _ = await uploads.submit(try stagedUpload(in: root))
        await uploads.waitUntilIdle()
        let fractions = await watching.value
        // Only the newest state is kept for a slow reader, so steps may be
        // skipped; the bar never goes backwards and never passes full.
        #expect(fractions == fractions.sorted())
        #expect(fractions.allSatisfy { (0...1).contains($0) })
    }

    @Test func aVideoIsWorthThreePointsAndKeepsItsPoster() async throws {
        let root = try temporaryFolder()
        let service = makeService()
        let uploads = DemoUploads(service: service, stagingRoot: root, pace: fast)
        let upload = try stagedUpload(in: root, type: "video/mp4")
        #expect(await uploads.submit(upload) == .accepted)
        await uploads.waitUntilIdle()
        let board = try await service.leaderboard(slug: slug, credentials: visitor)
        #expect(board.first { $0.participantID == DemoContent.visitorID }?.totalPoints == 3)
        let media = DemoUploads.media(for: upload, stagingRoot: root)
        #expect(media.kind == .video)
        #expect(media.playbackURL == DemoMedia.url(staged: upload.file.relativePath))
    }

    @Test func finishedRowsCanBeClearedAndNothingIsTakenAfterTheEnd() async throws {
        let root = try temporaryFolder()
        let uploads = DemoUploads(service: makeService(), stagingRoot: root, pace: fast)
        let upload = try stagedUpload(in: root)
        _ = await uploads.submit(upload)
        await uploads.waitUntilIdle()
        try await uploads.clearDone()
        var iterator = await uploads.updates().makeAsyncIterator()
        #expect(await iterator.next() == [])
        await uploads.end()
        #expect(await uploads.submit(try stagedUpload(in: root)) == .failed)
    }
}

@Suite @MainActor struct DemoEventTests {
    private let fast = DemoUploads.Pace(photoParts: 2, videoParts: 2, step: .zero, finishing: .zero, wait: { _ in await Task.yield() })

    /// A demo in a folder of its own, so tests never see each other's files.
    private func makeDemo() throws -> (demo: DemoEvent, folder: URL) {
        let folder = try temporaryFolder()
        return (DemoEvent(pace: fast, temporaryDirectory: folder), folder)
    }

    /// The visitor's newest moment, as the feed gives it.
    private func visitorMoment(in demo: DemoEvent) async throws -> Moment {
        let page = try await demo.dependencies.service.feedPage(slug: slug, before: nil, limit: nil, credentials: visitor)
        return try #require(page.moments.first { $0.uploaderID == DemoContent.visitorID })
    }

    @Test func theDemoOpensStraightOnTheFeedAsAGuest() async throws {
        let (demo, _) = try makeDemo()
        await demo.join.start()
        guard case let .joined(event, participant) = demo.join.phase else {
            Issue.record("the demo did not join: \(demo.join.phase)")
            return
        }
        #expect(event.title == DemoContent.title)
        #expect(event.acceptsUploads)
        #expect(participant.id == DemoContent.visitorID)
        #expect(demo.dependencies.uploads?.notice != nil)
        // Its own store: nothing of the demo is in the app's.
        #expect(try AppEnvironment.inMemory().credentials.credentials(for: DemoContent.slug) == nil)
        await demo.end().value
    }

    /// The whole way a picked photo goes: the real importer and share
    /// screen model, the demo's queue, its feed, and back out of its fetcher.
    @Test func aPickedPhotoIsSharedShownAndNeverLeavesTheDemoFolder() async throws {
        let (demo, folder) = try makeDemo()
        let uploads = try #require(demo.dependencies.uploads)
        let original = try #require(Bundle.main.url(forResource: "demo-photo-01", withExtension: "jpg"))
        let picked = try PickedMedia.adopt(original, kind: .photo, into: folder.appending(path: "inbox", directoryHint: .isDirectory))
        let model = UploadModel(
            eventSlug: slug, staging: uploads.staging, importer: uploads.importer, submitter: uploads.submitter
        )
        model.add([{ picked }])
        for _ in 0..<400 where model.isPreparing { try await Task.sleep(for: .milliseconds(25)) }
        guard let item = model.items.first, case let .ready(prepared) = item.state else {
            Issue.record("the photo was not prepared: \(String(describing: model.items.first?.state))")
            return
        }
        model.caption = "Ours"
        await model.share()
        #expect(model.shareProblem == nil)
        await demo.uploads?.waitUntilIdle()

        let moment = try await visitorMoment(in: demo)
        #expect(moment.caption == "Ours")
        #expect(moment.pointsAwarded == 1)
        #expect(moment.media.kind == .image)
        #expect((moment.media.width ?? 0) > 0)
        // Both of its images come back out of the demo's fetcher, from the
        // staging folder under the demo's own folder.
        let fetcher = demo.dependencies.mediaFetcher
        let full = try await fetcher.data(for: try #require(URL(string: moment.media.url)), accessGrant: nil)
        let thumbText: String = try #require(moment.media.thumbURL)
        let thumb = try await fetcher.data(for: try #require(URL(string: thumbText)), accessGrant: nil)
        #expect(full.count > thumb.count)
        #expect(thumb.count > 500)
        let staged = uploads.staging.folder(for: item.id)
        #expect(staged.path(percentEncoded: false).hasPrefix(folder.path(percentEncoded: false)))
        #expect(try Data(contentsOf: staged.appending(path: prepared.name)) == full)
        // The picked original (it carries location data) is gone once prepared.
        #expect(!FileManager.default.fileExists(atPath: picked.url.path(percentEncoded: false)))

        // Closing the demo deletes what was picked.
        await demo.end().value
        #expect(!FileManager.default.fileExists(atPath: staged.path(percentEncoded: false)))
        let left = try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
        #expect(!left.contains { $0.hasPrefix("DemoEvent-") })
    }

    @Test func aPickedVideoPlaysFromItsStagedFile() async throws {
        let (demo, _) = try makeDemo()
        let uploads = try #require(demo.dependencies.uploads)
        let id = UUID()
        let itemFolder = uploads.staging.folder(for: id)
        try FileManager.default.createDirectory(at: itemFolder, withIntermediateDirectories: true)
        let clip = try #require(Bundle.main.url(forResource: "demo-video-02", withExtension: "mp4"))
        try FileManager.default.copyItem(at: clip, to: itemFolder.appending(path: "video.mp4"))
        let file = try #require(QueuedUpload.StagedFile(
            relativePath: StagingArea.relativePath(for: id, name: "video.mp4"), size: 1000, contentType: "video/mp4"
        ))
        let upload = QueuedUpload(id: id, eventSlug: slug, file: file, caption: nil, createdAt: Date())
        #expect(await uploads.submitter.submit(upload) == .accepted)
        await demo.uploads?.waitUntilIdle()

        let moment = try await visitorMoment(in: demo)
        #expect(moment.pointsAwarded == 3)
        let playback: String = try #require(moment.media.playbackURL)
        let remote = try #require(URL(string: playback))
        let local = try #require(demo.dependencies.mediaFetcher.localFile(for: remote))
        #expect(local.path(percentEncoded: false) == itemFolder.appending(path: "video.mp4").path(percentEncoded: false))
        #expect(try await AVURLAsset(url: local).load(.isPlayable))
        await demo.end().value
        // Gone with the demo: the viewer falls back to the URL, which can't resolve.
        #expect(demo.dependencies.mediaFetcher.localFile(for: remote) == nil)
    }

    @Test func leftoverDemoFoldersAreRemovedAtLaunch() throws {
        let folder = try temporaryFolder()
        let leftover = folder.appending(path: "DemoEvent-\(UUID().uuidString)", directoryHint: .isDirectory)
        let other = folder.appending(path: "Other", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: leftover, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: other, withIntermediateDirectories: true)
        try Data("photo".utf8).write(to: leftover.appending(path: "photo.jpg"))
        DemoEvent.clearLeftovers(in: folder)
        #expect(!FileManager.default.fileExists(atPath: leftover.path(percentEncoded: false)))
        // Only the demo's own folders.
        #expect(FileManager.default.fileExists(atPath: other.path(percentEncoded: false)))
    }

    @Test func theDemoOpensFromNavigationAndClosesHome() {
        let navigation = AppNavigation(router: AppRouter())
        navigation.openDemo()
        #expect(navigation.destination == .demo)
        navigation.goHome()
        #expect(navigation.destination == nil)
    }
}
