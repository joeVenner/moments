import FeatureGuest
import Foundation
import MomentsDomain
import UploadEngine

/// The demo event's upload queue: it takes what the visitor picked, plays
/// an upload for each item (waiting, a filling bar, finishing, shared) and
/// then puts it in the demo's feed. Nothing is sent anywhere: the files
/// stay in the demo's staging folder until the demo closes.
actor DemoUploads: UploadSubmitting, UploadProgressSource {
    /// How long the played upload takes; tests pass zero waits.
    struct Pace: Sendable {
        var photoParts = 8
        var videoParts = 18
        var step: Duration = .milliseconds(260)
        var finishing: Duration = .milliseconds(700)
        var wait: @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    }

    private let service: DemoEventService
    private let stagingRoot: URL
    private let pace: Pace
    /// What the visitor queued, in order, as the uploads list shows it.
    private var shown: [QueuedUpload] = []
    private var queued: [UUID: QueuedUpload] = [:]
    private var waiting: [UUID] = []
    private var worker: Task<Void, Never>?
    private var listeners: [UUID: AsyncStream<[QueuedUpload]>.Continuation] = [:]
    private var hasEnded = false

    init(service: DemoEventService, stagingRoot: URL, pace: Pace = Pace()) {
        self.service = service
        self.stagingRoot = stagingRoot
        self.pace = pace
    }

    // MARK: - UploadSubmitting

    func submit(_ upload: QueuedUpload) async -> SubmitResult {
        guard !hasEnded else { return .failed }
        guard queued[upload.id] == nil else { return .duplicate }
        queued[upload.id] = upload
        shown.append(upload.showing(.waiting))
        waiting.append(upload.id)
        publish()
        if worker == nil { worker = Task { await self.run() } }
        return .accepted
    }

    // MARK: - UploadProgressSource

    func updates() async -> AsyncStream<[QueuedUpload]> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: [QueuedUpload].self, bufferingPolicy: .bufferingNewest(1))
        guard !hasEnded else {
            continuation.finish()
            return stream
        }
        listeners[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.removeListener(id) } }
        continuation.yield(shown)
        return stream
    }

    /// Nothing in the demo fails, so there is nothing to retry.
    func retry(id: UUID) async {}

    /// Takes a finished row off the list; its moment stays in the feed.
    func discard(id: UUID) async throws {
        shown.removeAll { $0.id == id && $0.isFinished }
        publish()
    }

    func clearDone() async throws {
        shown.removeAll { if case .done = $0.phase { true } else { false } }
        publish()
    }

    // MARK: - Lifecycle

    /// The demo is closing: stop playing and let the lists finish.
    func end() {
        hasEnded = true
        worker?.cancel()
        worker = nil
        waiting = []
        for listener in listeners.values { listener.finish() }
        listeners = [:]
    }

    /// For tests: returns once everything queued so far has been "shared".
    func waitUntilIdle() async {
        await worker?.value
    }

    // MARK: - Private

    private func removeListener(_ id: UUID) {
        listeners[id] = nil
    }

    private func publish() {
        for listener in listeners.values { listener.yield(shown) }
    }

    private func show(_ id: UUID, _ progress: QueuedUpload.SimulatedProgress) {
        guard let upload = queued[id], let index = shown.firstIndex(where: { $0.id == id }) else { return }
        shown[index] = upload.showing(progress)
        publish()
    }

    /// One item at a time, like a phone on a busy venue network.
    private func run() async {
        while !Task.isCancelled, let id = waiting.first {
            waiting.removeFirst()
            guard let upload = queued[id] else { continue }
            let parts = upload.file.contentType.hasPrefix("video/") ? pace.videoParts : pace.photoParts
            for sent in 0...parts {
                show(id, .uploading(sent: sent, of: parts))
                await pace.wait(pace.step)
                if Task.isCancelled { return }
            }
            show(id, .finishing)
            await pace.wait(pace.finishing)
            if Task.isCancelled { return }
            let momentID = await service.addVisitorMoment(media: Self.media(for: upload, stagingRoot: stagingRoot), caption: upload.caption)
            show(id, .done(momentID: momentID))
        }
        worker = nil
    }

    /// The picked file as a moment's media: served from the staging folder.
    static func media(for upload: QueuedUpload, stagingRoot: URL) -> Media {
        let isVideo = upload.file.contentType.hasPrefix("video/")
        let thumbnail = upload.thumbnail.map { DemoMedia.url(staged: $0.relativePath) }
        let sizeSource = upload.thumbnail ?? (isVideo ? nil : upload.file)
        let size = sizeSource.flatMap { DemoMedia.pixelSize(of: stagingRoot.appending(path: $0.relativePath)) }
        return Media(
            kind: isVideo ? .video : .image, url: DemoMedia.url(staged: upload.file.relativePath),
            thumbURL: thumbnail, posterURL: isVideo ? thumbnail : nil, width: size?.width, height: size?.height
        )
    }
}
