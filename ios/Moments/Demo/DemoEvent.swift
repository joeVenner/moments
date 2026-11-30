import CredentialStore
import DesignSystem
import FeatureGuest
import Foundation
import MomentsAPI
import OSLog
import SwiftUI
import UploadEngine

/// One opening of the demo event: the real guest screens on sample data.
/// It has its own service, store and staging folder, so nothing it does
/// reaches the keychain, "Your events", the upload queue or the network.
@MainActor
final class DemoEvent {
    let join: JoinModel
    let dependencies: GuestDependencies
    /// Nil when the staging folder couldn't be made: the demo is then
    /// look-only (no share button).
    let uploads: DemoUploads?
    private let stagingRoot: URL?
    private nonisolated static let logger = Logger(subsystem: "moments", category: "demo")
    /// Staging folders are `tmp/DemoEvent-<UUID>`.
    private nonisolated static let folderPrefix = "DemoEvent-"

    /// `pace` and `temporaryDirectory` are for tests: no waiting, and a
    /// folder of their own.
    init(
        pace: DemoUploads.Pace = DemoUploads.Pace(), temporaryDirectory: URL = FileManager.default.temporaryDirectory,
        fileManager: FileManager = .default, resources: URL? = Bundle.main.resourceURL
    ) {
        let service = DemoEventService()
        // The visitor is already a guest: the demo opens on the feed.
        let store = InMemoryEventCredentialStore([
            DemoContent.slug: StoredEventCredentials(
                eventID: DemoContent.eventID, guestToken: DemoContent.visitorToken,
                participantID: DemoContent.visitorID, nickname: DemoContent.visitorName
            ),
        ])
        let root = temporaryDirectory.appending(path: Self.folderPrefix + UUID().uuidString, directoryHint: .isDirectory)
        let staging = try? StagingArea.prepared(root: root, fileManager: fileManager)
        if staging == nil { Self.logger.error("demo staging folder not created") }
        let media = DemoMedia(resources: resources ?? root, stagingRoot: root)
        let uploads = staging.map { _ in DemoUploads(service: service, stagingRoot: root, pace: pace) }
        var uploadDependencies: UploadDependencies?
        if let staging, let uploads {
            uploadDependencies = UploadDependencies(
                staging: staging, submitter: uploads, progress: uploads,
                notice: "This is a demo. Your photos and videos stay on this phone: nothing is uploaded."
            )
        }
        self.uploads = uploads
        stagingRoot = staging == nil ? nil : root
        join = JoinModel(slug: DemoContent.slug, invite: nil, service: service, store: store)
        dependencies = GuestDependencies(
            service: service, store: store, mediaFetcher: Self.fetcher(for: media), uploads: uploadDependencies
        )
    }

    /// The demo closed: stop the played uploads and delete what the visitor
    /// picked (their photos never leave this folder). The task ends once
    /// the folder is gone.
    @discardableResult
    func end() -> Task<Void, Never> {
        let uploads = uploads
        let root = stagingRoot
        return Task.detached(priority: .utility) {
            await uploads?.end()
            // Picked originals still waiting to be prepared (they carry
            // location data). Only the demo's share sheet can be using the
            // inbox while the demo is open.
            GuestUploadsLaunch.clearLeftovers()
            guard let root else { return }
            do {
                try FileManager.default.removeItem(at: root)
            } catch {
                // Left for the sweep at the next launch (`clearLeftovers`).
                // Domain and code only: the error's text holds a path.
                let failure = error as NSError
                Self.logger.error("demo staging folder not deleted: \(failure.domain, privacy: .public) \(failure.code, privacy: .public)")
            }
        }
    }

    #if DEBUG
    /// Simulator checks without taps: queues `count` of the demo's own
    /// photos as if the visitor had picked and shared them
    /// (`MOMENTS_DEMO_SHARE=<count>`).
    func shareSamples(_ count: Int, fileManager: FileManager = .default, resources: URL? = Bundle.main.resourceURL) async {
        guard let uploads, let stagingRoot, let resources else { return }
        for index in 1...max(1, min(count, 6)) {
            let id = UUID()
            let folder = stagingRoot.appending(path: id.uuidString, directoryHint: .isDirectory)
            let name = String(format: "demo-photo-%02d", index)
            do {
                try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
                try fileManager.copyItem(at: resources.appending(path: "\(name).jpg"), to: folder.appending(path: "photo.jpg"))
                try fileManager.copyItem(at: resources.appending(path: "\(name)-thumb.jpg"), to: folder.appending(path: "thumb.jpg"))
            } catch {
                continue
            }
            let size = { (file: String) in
                Int64((try? folder.appending(path: file).resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
            }
            guard let file = QueuedUpload.StagedFile(
                relativePath: StagingArea.relativePath(for: id, name: "photo.jpg"), size: size("photo.jpg"), contentType: "image/jpeg"
            ) else { continue }
            let thumbnail = QueuedUpload.StagedFile(
                relativePath: StagingArea.relativePath(for: id, name: "thumb.jpg"), size: size("thumb.jpg"), contentType: "image/jpeg"
            )
            _ = await uploads.submit(QueuedUpload(
                id: id, eventSlug: DemoContent.slug.value, file: file, thumbnail: thumbnail, caption: nil, createdAt: Date()
            ))
        }
    }
    #endif

    /// Folders left by a demo the app was closed in (they hold the photos
    /// the visitor picked). Call once at launch, before a demo can open.
    nonisolated static func clearLeftovers(
        in directory: URL = FileManager.default.temporaryDirectory, fileManager: FileManager = .default
    ) {
        guard let names = try? fileManager.contentsOfDirectory(atPath: directory.path(percentEncoded: false)) else { return }
        for name in names where name.hasPrefix(folderPrefix) {
            do {
                try fileManager.removeItem(at: directory.appending(path: name))
            } catch {
                let failure = error as NSError
                logger.error("leftover demo folder not deleted: \(failure.domain, privacy: .public) \(failure.code, privacy: .public)")
            }
        }
    }

    private static func fetcher(for media: DemoMedia) -> MediaFetcher {
        do {
            return try media.fetcher()
        } catch {
            // The demo origin is a constant https URL, so this can't fail.
            preconditionFailure("the demo media origin was refused")
        }
    }
}

/// The demo event on screen, under a line saying what it is.
struct DemoEventScreen: View {
    let demo: DemoEvent
    let onClose: () -> Void

    var body: some View {
        GuestEventView(join: demo.join, dependencies: demo.dependencies, rejoin: {}, onLeft: onClose, onHome: onClose)
            .safeAreaInset(edge: .top, spacing: 0) { DemoStrip() }
    }
}

/// "Demo event": always in sight, so nobody takes the sample for a real event.
struct DemoStrip: View {
    var body: some View {
        HStack(spacing: Spacing.xs) {
            Image(systemName: "sparkles")
                .foregroundStyle(MomentsColor.accent)
                .accessibilityHidden(true)
            Text("Demo event. Nothing you share leaves this phone.")
                .foregroundStyle(MomentsColor.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(MomentsFont.caption())
        .padding(.horizontal, Spacing.md)
        .padding(.vertical, Spacing.xs)
        .frame(maxWidth: .infinity)
        .background(MomentsColor.surface)
        .overlay(alignment: .bottom) { MomentsColor.border.frame(height: 1) }
        .accessibilityElement(children: .combine)
    }
}
