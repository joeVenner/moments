import CredentialStore
import FeatureGuest
import FeatureHost
import Foundation
import MomentsAPI
import OSLog
import UIKit
import UploadEngine

/// App-wide dependencies, built once at launch.
@MainActor
struct AppEnvironment {
    let service: any MomentsService
    let credentials: any EventCredentialStore
    let guest: GuestDependencies
    /// The host screens' API and where the host's session token is kept.
    let hostService: any HostService
    /// Built once here: the account reads the keychain when created.
    let hostAccount: HostAccount
    let hostEvents: HostEventsModel
    /// "Download everything": files from the API origin into Photos.
    let hostDownloads: HostDownloads
    /// Hosting plans: App Store purchases, each confirmed by the server.
    let hostStore: HostStoreModel

    static let productionBaseURL = URL(string: "https://moments-hq.com")!

    /// Debug builds can point at `npm run dev` with the scheme's
    /// `MOMENTS_API_BASE_URL` (localhost only; credentials go there).
    static var baseURL: URL {
        #if DEBUG
        if let override = ProcessInfo.processInfo.environment["MOMENTS_API_BASE_URL"],
           let url = URL(string: override), ["localhost", "127.0.0.1"].contains(url.host()) {
            return url
        }
        #endif
        return productionBaseURL
    }

    /// The app's environment, built once per process: the background upload
    /// session behind it can't be created twice.
    static func live() -> AppEnvironment { shared }

    private static let shared: AppEnvironment = build()
    private static var credentialPreparation: RetryUntilDone?

    private static func build() -> AppEnvironment {
        let stores = credentialStores()
        // A launch in the background with the phone locked can't read the
        // stores yet: finish once it's unlocked.
        credentialPreparation = RetryUntilDone(on: UIApplication.protectedDataDidBecomeAvailableNotification) {
            prepareCredentials(own: stores.own, handover: stores.handover)
        }
        let credentials = stores.own
        let hostSessions = stores.host
        // Before any screen can open the photo picker: picked originals
        // (with their location data) left by an earlier run go.
        GuestUploadsLaunch.clearLeftovers()
        DemoEvent.clearLeftovers()
        let client = makeClient()
        // The app-hosted test run launches the app too: no real queue there.
        let isHostingTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        // The Clip's uploads are taken over only once its guests are in the
        // keychain: before that, every one would look like a stranger's.
        let credentialsReady = credentialsArePrepared(credentialPreparation)
        let uploads = isHostingTests ? nil : startUploads(client: client, credentials: credentials, adoptingClipQueue: credentialsReady)
        // No queue to hand session events to: release the system at once.
        if uploads == nil { BackgroundUploadEvents.connect { systemCompletion in systemCompletion() } }
        return make(client: client, credentials: credentials, hostSessions: hostSessions, uploads: uploads)
    }

    /// The first attempt at preparing credentials (the Clip's guests into the
    /// keychain) worked: until it has, every Clip upload would look like a
    /// stranger's.
    static func credentialsArePrepared(_ preparation: RetryUntilDone?) -> Bool {
        preparation?.isWaiting == false
    }

    /// The app's keychain stores, both in its own group, and the App Group
    /// file the App Clip hands a guest over in (nil when this build has no
    /// App Group). The fresh-install reset only reaches the keychain.
    static func credentialStores(
        service: String = KeychainEventCredentialStore.defaultService,
        hostService: String = KeychainHostSessionStore.defaultService,
        own ownGroup: String? = CredentialGroups.own, appGroup: String? = CredentialGroups.appGroup
    ) -> (own: KeychainEventCredentialStore, handover: FileEventCredentialStore?, host: KeychainHostSessionStore) {
        (
            KeychainEventCredentialStore(service: service, accessGroup: ownGroup),
            FileEventCredentialStore.handover(appGroup: appGroup),
            KeychainHostSessionStore(service: hostService, accessGroup: ownGroup)
        )
    }

    /// At launch: a fresh install starts clean, then a guest who joined in
    /// the App Clip keeps their identity. Failures are logged (status only,
    /// never item contents) and return false, to be tried again; a failed
    /// import leaves the Clip's copy for then.
    @discardableResult
    static func prepareCredentials(
        own: KeychainEventCredentialStore, handover: FileEventCredentialStore?, defaults: UserDefaults = .standard
    ) -> Bool {
        let log = Logger(subsystem: "moments", category: "credentials")
        do {
            try CredentialLifecycle.resetIfFreshInstall(own, defaults: defaults)
        } catch {
            // Retried next launch; importing now would keep stale entries
            // that win over the Clip's.
            log.error("fresh-install reset failed: \(String(describing: error), privacy: .public)")
            return false
        }
        guard let handover else {
            // A build without the App Group: guests who joined in the Clip
            // can't be picked up.
            log.error("App Clip handoff unavailable: no App Group container")
            return true
        }
        do {
            try CredentialHandoff.importFromClip(handover, into: own)
        } catch {
            // Domain and code only: the error's description holds the
            // group container's path.
            let nsError = error as NSError
            log.error("App Clip handoff failed: \(nsError.domain, privacy: .public) \(nsError.code, privacy: .public)")
            return false
        }
        return true
    }

    /// For tests and previews: no keychain, no network calls until used.
    static func inMemory() -> AppEnvironment {
        // No uploads: a background session can't be created twice per process.
        make(client: makeClient(), credentials: InMemoryEventCredentialStore(), hostSessions: InMemoryHostSessionStore(), uploads: nil)
    }

    private static func make(
        client: MomentsClient, credentials: any EventCredentialStore, hostSessions: any HostSessionStore,
        uploads: UploadDependencies?
    ) -> AppEnvironment {
        // Hearts belong to the joined guest (the X-Guest-Token), so the
        // device needs no reactor id of its own.
        let guest = GuestDependencies(
            service: client, store: credentials, mediaFetcher: makeMediaFetcher(), uploads: uploads, leaver: client
        )
        let hostAccount = HostAccount(service: client, store: hostSessions)
        let hostEvents = HostEventsModel(service: client, account: hostAccount)
        let hostStore = HostStoreModel(provider: StoreKitPurchases(), service: client, account: hostAccount)
        // A confirmed purchase changes the plan and what can be created.
        hostStore.onPlanChanged = { plan in Task { await hostEvents.planChanged(plan) } }
        // From launch: renewals and approvals arrive whenever the app runs.
        hostStore.start()
        return AppEnvironment(
            service: client, credentials: credentials, guest: guest, hostService: client,
            hostAccount: hostAccount, hostEvents: hostEvents,
            hostDownloads: makeHostDownloads(), hostStore: hostStore
        )
    }

    // MARK: Uploads

    /// The background URLSession's identifier; one per app, never reused.
    static let uploadSessionIdentifier = "com.moments-hq.moments.uploads"

    /// Builds the upload queue on the app's one background session, then
    /// takes over what the App Clip left unsent (`adoptingClipQueue`; left
    /// for a later launch otherwise), loads it, sweeps prepared files
    /// nothing owns, and runs it for the app's life. Nil (uploads hidden) if
    /// the folders can't be set up.
    private static func startUploads(
        client: MomentsClient, credentials: any EventCredentialStore, adoptingClipQueue: Bool
    ) -> UploadDependencies? {
        let log = Logger(subsystem: "moments", category: "uploads")
        let hosts = StorageHostPolicy.moments
        let staging: StagingArea
        let store: QueueStore
        do {
            staging = try StagingArea.appDefault()
            store = try QueueStore.appDefault()
        } catch {
            // Counts and types only: paths can hold the user's name on a Mac.
            log.error("upload folders unavailable: \(String(describing: type(of: error)), privacy: .public)")
            return nil
        }
        let uploader = BackgroundPartUploader(identifier: uploadSessionIdentifier, service: client, staging: staging, hosts: hosts)
        let lookup = uploadCredentialsLookup(store: credentials)
        // Never created here: only a folder the Clip left.
        let clipQueue = adoptingClipQueue
            ? UploadFolders.clipBase(appGroup: CredentialGroups.appGroup).flatMap(UploadFolders.existing(at:))
                .map { UploadLaunch.ClipQueue(folders: $0, strangersKeptFor: CredentialHandoff.handoffWindow, credentials: lookup) }
            : nil
        let queue = UploadQueue(
            store: store, staging: staging, service: client, partUploader: uploader,
            credentials: lookup,
            thumbnailSender: URLSessionThumbnailSender(hosts: hosts)
        )
        let launchedAt = Date()
        // Sharing waits for this, so it runs at the guest's priority.
        let launch = Task(priority: .userInitiated) { () -> Bool in
            // A failed read leaves the queue unloaded, so it can be tried again
            // (a passing I/O error); after that, sharing reports a failure.
            let report = await UploadLaunch.retrying {
                await UploadLaunch.prepare(queue: queue, store: store, staging: staging, launchedAt: launchedAt, adopting: clipQueue)
            }
            if let adoption = report.adoption {
                log.info("App Clip uploads: \(adoption.moved.adopted, privacy: .public) taken over, \(adoption.moved.skipped, privacy: .public) left for later, \(adoption.moved.discarded, privacy: .public) discarded, \(adoption.dropped, privacy: .public) dropped")
            }
            guard let loaded = report.loaded else {
                log.error("upload queue could not load")
                return false
            }
            log.info("upload queue loaded: \(loaded.items.count, privacy: .public) items, \(loaded.deferred, privacy: .public) deferred, \(loaded.quarantined, privacy: .public) set aside, sweep \(report.swept.map(String.init) ?? "skipped", privacy: .public)")
            return true
        }
        Task {
            // Runs for the app's life, once loaded; a dead queue isn't run.
            guard await launch.value else { return }
            await queue.run()
        }
        // A background wake: let finished parts reach "complete" before
        // telling the system the session's events are handled.
        BackgroundUploadEvents.connect { systemCompletion in
            uploader.handleBackgroundEvents {
                Task {
                    if await launch.value { await queue.settle(within: 20) }
                    systemCompletion()
                }
            }
        }
        return UploadDependencies(
            staging: staging, submitter: QueueSubmitter(queue: queue, isReady: { await launch.value }), progress: queue,
            // A queue that didn't load holds nothing to remove; its records
            // can't upload once the guest's token is gone.
            leaving: LeavingUploads(
                begin: { slug in if await launch.value { await queue.beginLeaving(eventSlug: slug) } },
                end: { slug in await queue.endLeaving(eventSlug: slug) }
            )
        )
    }

    private static func makeMediaFetcher() -> MediaFetcher {
        if let fetcher = try? MediaFetcher(baseURL: baseURL, identity: .fromBundle()) { return fetcher }
        guard let fetcher = try? MediaFetcher(baseURL: productionBaseURL, identity: .fromBundle()) else {
            fatalError("the production base URL must be accepted")
        }
        return fetcher
    }

    /// The same base URL as the client, so the files the model accepts are
    /// the ones the downloader may fetch.
    private static func makeHostDownloads() -> HostDownloads {
        for origin in [baseURL, productionBaseURL] {
            if let downloader = try? MediaFileDownloader(baseURL: origin, identity: .fromBundle()) {
                return HostDownloads(origin: origin, downloader: downloader, saver: PhotoLibrarySaver())
            }
        }
        fatalError("the production base URL must be accepted")
    }

    private static func makeClient() -> MomentsClient {
        if let client = try? MomentsClient(baseURL: baseURL, identity: .fromBundle()) { return client }
        // Only a malformed debug override gets here.
        guard let client = try? MomentsClient(baseURL: productionBaseURL, identity: .fromBundle()) else {
            fatalError("the production base URL must be accepted")
        }
        return client
    }
}
