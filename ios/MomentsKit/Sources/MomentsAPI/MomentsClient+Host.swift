import Foundation
import HTTPTypes
import MomentsDomain
import OpenAPIRuntime

/// A new host session. Keep `token` in the keychain; it is returned only once.
public struct HostSession: Sendable, Hashable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public let token: String
    /// How the host signed in: `operator` (the admin login) or `apple`.
    public let subject: String
    public let expiresAt: Date
    /// Goes on every App Store purchase as its `appAccountToken`; nil for
    /// the operator, who can't buy.
    public let purchaseToken: UUID?

    public init(token: String, subject: String, expiresAt: Date, purchaseToken: UUID? = nil) {
        self.token = token
        self.subject = subject
        self.expiresAt = expiresAt
        self.purchaseToken = purchaseToken
    }

    public var description: String { "HostSession(redacted, subject: \(subject), expiresAt: \(expiresAt))" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [:]) }
}

/// The host screens' calls. Every method throws `MomentsAPIError` (or
/// `CancellationError`); `.hostAuthRequired` means the token is dead.
public protocol HostService: Sendable {
    /// `.invalidCredentials`, `.tooManyAttempts` (locked: wait),
    /// `.signInUnavailable` are the expected failures.
    func signIn(username: String, password: String) async throws -> HostSession
    /// Signs in with the one-time code from Sign in with Apple and the raw
    /// nonce whose SHA-256 the request carried. `.invalidCredentials` when
    /// Apple refuses the code (start over), `.signInUnavailable` when the
    /// server has no Apple key, `.rateLimited`.
    func signInWithApple(authorizationCode: String, nonce: String) async throws -> HostSession
    /// When the session ends; `.hostAuthRequired` when it already has.
    func hostSessionExpiry(token: String) async throws -> Date
    /// The id to put on App Store purchases; nil for the operator.
    func purchaseToken(token: String) async throws -> UUID?
    /// Tells the server about an App Store transaction; returns the plan as
    /// it now stands. `.purchaseNotFound` / `.storeUnavailable` /
    /// `.rateLimited`: report again later. `.purchaseNotYours`: it belongs to
    /// another account. `.planRequired`: an Extra event without a plan.
    func reportPurchase(token: String, transactionID: String) async throws -> HostPlan?
    /// Deletes the host's account, events and media for good.
    /// `.reauthRequired` unless the session is a few minutes old.
    func deleteAccount(token: String) async throws
    /// The token stops working on the server.
    func signOut(token: String) async throws
    func adminEvents(token: String) async throws -> AdminEventList
    /// The host's plan, or nil when they have none (the operator never has one).
    func hostPlan(token: String) async throws -> HostPlan?
    /// `.eventNotFound` when the event is gone.
    func adminEvent(token: String, id: String) async throws -> AdminEventDetail
    /// Newest first, hidden ones included. `.eventNotFound` when the event is gone.
    func adminMoments(token: String, eventID: String) async throws -> AdminMomentList
    /// Hides a moment from guests or shows it again; returns it as saved
    /// (another device may have changed it again meanwhile).
    /// `.momentNotFound` when it was deleted.
    func moderate(token: String, momentID: String, status: AdminMoment.Status) async throws -> AdminMoment
    /// Deletes a moment and its files. `.momentNotFound` when it's already
    /// gone; `.mediaDeleteFailed` when the files stayed (the moment too).
    func deleteMoment(token: String, momentID: String) async throws
    /// Creates a public event, open for uploads until `endsAt` (nil: no end).
    /// `.rateLimited` after many in a minute; `.invalidRequest` for fields
    /// the server refuses (too long, an end in the past).
    func createEvent(token: String, details: EventDetails, endsAt: Date?) async throws -> AdminEventDetail
    /// Replaces the event's details; the slug (and so its links) never changes.
    func updateEvent(token: String, id: String, details: EventDetails) async throws -> AdminEventDetail
    /// Public or private. A `newPIN` signs every guest out and replaces the
    /// invite link; nil keeps the current PIN. Private needs a PIN.
    func updateAccess(token: String, id: String, mode: Event.AccessMode, newPIN: String?) async throws -> AdminEventDetail
    /// When uploads close (a past date closes them now) and when the event
    /// and its media are deleted (must be in the future); nil means never.
    func updateDates(token: String, id: String, uploadsCloseAt: Date?, deleteAfter: Date?) async throws -> AdminEventDetail
}

extension MomentsClient: HostService {
    /// The lockout's window: the server sends no machine-readable wait in the body.
    static let hostSignInRetryAfterSeconds = 15 * 60

    public func signIn(username: String, password: String) async throws -> HostSession {
        guard !username.isEmpty, !password.isEmpty else { throw MomentsAPIError.invalidCredentials }
        return try await perform {
            let output = try await client.signIn(body: .json(.init(username: username, password: password)))
            switch output {
            case let .created(response):
                let body = try response.body.json
                // HostSignInResponse = HostSession (value1) + the token (value2).
                guard let expiresAt = ServerDate.parse(body.value1.expiresAt), !body.value2.token.isEmpty else {
                    throw MomentsAPIError.unexpectedResponse
                }
                return HostSession(
                    token: body.value2.token, subject: body.value1.subject, expiresAt: expiresAt,
                    purchaseToken: try Self.purchaseToken(body.value1.purchaseToken)
                )
            case .unauthorized: throw MomentsAPIError.invalidCredentials
            case .tooManyRequests:
                throw MomentsAPIError.tooManyAttempts(retryAfterSeconds: Self.hostSignInRetryAfterSeconds)
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .serviceUnavailable(response): throw Self.hostError(503, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func signInWithApple(authorizationCode: String, nonce: String) async throws -> HostSession {
        guard !authorizationCode.isEmpty, !nonce.isEmpty else { throw MomentsAPIError.invalidCredentials }
        return try await perform {
            let output = try await client.signInWithApple(body: .json(.init(authorizationCode: authorizationCode, nonce: nonce)))
            switch output {
            case let .created(response):
                let body = try response.body.json
                guard let expiresAt = ServerDate.parse(body.value1.expiresAt), !body.value2.token.isEmpty else {
                    throw MomentsAPIError.unexpectedResponse
                }
                return HostSession(
                    token: body.value2.token, subject: body.value1.subject, expiresAt: expiresAt,
                    purchaseToken: try Self.purchaseToken(body.value1.purchaseToken)
                )
            case .unauthorized: throw MomentsAPIError.invalidCredentials
            case .tooManyRequests: throw MomentsAPIError.rateLimited
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .serviceUnavailable(response): throw Self.hostError(503, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func hostSessionExpiry(token: String) async throws -> Date {
        try await withHostToken(token) {
            let output = try await client.getHostSession()
            switch output {
            case let .ok(response):
                guard let expiresAt = ServerDate.parse(try response.body.json.expiresAt) else {
                    throw MomentsAPIError.unexpectedResponse
                }
                return expiresAt
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func purchaseToken(token: String) async throws -> UUID? {
        try await withHostToken(token) {
            let output = try await client.getHostSession()
            switch output {
            case let .ok(response): return try Self.purchaseToken(try response.body.json.purchaseToken)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func reportPurchase(token: String, transactionID: String) async throws -> HostPlan? {
        try await withHostToken(token) { () async throws -> HostPlan? in
            let output = try await client.reportPurchase(body: .json(.init(transactionId: transactionID)))
            switch output {
            case let .ok(response):
                let plan: HostPlan? = try (try response.body.json.plan).map { try mapper.hostPlan($0) }
                return plan
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .forbidden(response): throw Self.hostError(403, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .conflict(response): throw Self.hostError(409, try? response.body.json.code)
            case let .tooManyRequests(response): throw Self.hostError(429, try? response.body.json.code)
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .serviceUnavailable(response): throw Self.hostError(503, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func deleteAccount(token: String) async throws {
        try await withHostToken(token) {
            let output = try await client.deleteAccount()
            switch output {
            case .noContent: return
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .forbidden(response): throw Self.hostError(403, try? response.body.json.code)
            case let .tooManyRequests(response): throw Self.hostError(429, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    /// A token this build can't read is an error, not "the operator": a
    /// purchase made without it would be refused by the server.
    static func purchaseToken(_ wire: String?) throws(MomentsAPIError) -> UUID? {
        guard let wire else { return nil }
        guard let token = UUID(uuidString: wire) else { throw .unexpectedResponse }
        return token
    }

    public func signOut(token: String) async throws {
        try await withHostToken(token) {
            let output = try await client.signOut()
            switch output {
            case .noContent: return
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func hostPlan(token: String) async throws -> HostPlan? {
        try await withHostToken(token) {
            let output = try await client.getHostPlan()
            switch output {
            case let .ok(response):
                return try (try response.body.json.plan).map { try mapper.hostPlan($0) }
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func adminEvents(token: String) async throws -> AdminEventList {
        try await withHostToken(token) {
            let output = try await client.listAdminEvents()
            switch output {
            case let .ok(response):
                let body = try response.body.json
                // A row this build can't read is skipped, not fatal for the list.
                let events = body.events.compactMap { try? mapper.adminEvent($0) }
                return AdminEventList(events: events, isTruncated: body.truncated)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func adminEvent(token: String, id: String) async throws -> AdminEventDetail {
        guard Self.isValidPathID(id) else { throw MomentsAPIError.eventNotFound }
        return try await withHostToken(token) {
            let output = try await client.getAdminEvent(path: .init(id: id))
            switch output {
            case let .ok(response):
                return try mapper.adminEventDetail(try response.body.json)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func adminMoments(token: String, eventID: String) async throws -> AdminMomentList {
        guard Self.isValidPathID(eventID) else { throw MomentsAPIError.eventNotFound }
        return try await withHostToken(token) {
            let output = try await client.listAdminMoments(path: .init(id: eventID))
            switch output {
            case let .ok(response):
                let body = try response.body.json
                // A row this build can't read is skipped, not fatal for the list.
                return AdminMomentList(moments: body.moments.compactMap(mapper.adminMoment), isTruncated: body.truncated)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func moderate(token: String, momentID: String, status: AdminMoment.Status) async throws -> AdminMoment {
        guard Self.isValidPathID(momentID) else { throw MomentsAPIError.momentNotFound }
        return try await withHostToken(token) {
            let output = try await client.moderateMoment(path: .init(id: momentID), body: .json(.init(status: status.rawValue)))
            switch output {
            case let .ok(response):
                // Its status may differ when another device changed it too:
                // the saved row is the truth.
                guard let moment = mapper.adminMoment(try response.body.json.moment), moment.id == momentID
                else { throw MomentsAPIError.unexpectedResponse }
                return moment
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func deleteMoment(token: String, momentID: String) async throws {
        guard Self.isValidPathID(momentID) else { throw MomentsAPIError.momentNotFound }
        try await withHostToken(token) {
            let output = try await client.deleteMoment(path: .init(id: momentID))
            switch output {
            case .noContent: return
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .badGateway(response): throw Self.hostError(502, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func createEvent(token: String, details: EventDetails, endsAt: Date?) async throws -> AdminEventDetail {
        try await withHostToken(token) {
            let body = Components.Schemas.CreateAdminEventRequest(
                title: details.title, _type: details.type,
                mainCharacters: details.mainCharacters, description: details.description,
                startsAt: details.startsAt.map(ServerDate.requestFormat), expiresAt: endsAt.map(ServerDate.requestFormat)
            )
            switch try await client.createAdminEvent(body: .json(body)) {
            case let .created(response): return try mapper.adminEventDetail(try response.body.json)
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .conflict(response): throw Self.hostError(409, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .tooManyRequests(response): throw Self.hostError(429, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func updateEvent(token: String, id: String, details: EventDetails) async throws -> AdminEventDetail {
        guard Self.isValidPathID(id) else { throw MomentsAPIError.eventNotFound }
        return try await withHostToken(token) {
            // Every field is sent: the generated client drops nil ones (the
            // server reads that as "unchanged"), so "" stands for "clear".
            let body = Components.Schemas.UpdateAdminEventRequest(
                title: details.title, _type: details.type,
                mainCharacters: details.mainCharacters ?? "", description: details.description ?? "",
                startsAt: details.startsAt.map(ServerDate.requestFormat) ?? ""
            )
            let output = try await client.updateAdminEvent(path: .init(id: id), body: .json(body))
            switch output {
            case let .ok(response): return try Self.checked(mapper.adminEventDetail(try response.body.json), id: id)
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func updateAccess(token: String, id: String, mode: Event.AccessMode, newPIN: String?) async throws -> AdminEventDetail {
        guard Self.isValidPathID(id) else { throw MomentsAPIError.eventNotFound }
        return try await withHostToken(token) {
            let body = Components.Schemas.UpdateEventAccessRequest(mode: mode.rawValue, pin: newPIN)
            let output = try await client.updateEventAccess(path: .init(id: id), body: .json(body))
            switch output {
            case let .ok(response): return try Self.checked(mapper.adminEventDetail(try response.body.json), id: id)
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    public func updateDates(token: String, id: String, uploadsCloseAt: Date?, deleteAfter: Date?) async throws -> AdminEventDetail {
        guard Self.isValidPathID(id) else { throw MomentsAPIError.eventNotFound }
        return try await withHostToken(token) {
            // Both split dates, always, and the legacy single date cleared, so
            // the event is exactly what the host sees. "" clears (see updateEvent).
            let body = Components.Schemas.UpdateEventLifecycleRequest(
                uploadsCloseAt: uploadsCloseAt.map(ServerDate.requestFormat) ?? "",
                purgeAfter: deleteAfter.map(ServerDate.requestFormat) ?? "",
                expiresAt: ""
            )
            let output = try await client.updateEventLifecycle(path: .init(id: id), body: .json(body))
            switch output {
            case let .ok(response): return try Self.checked(mapper.adminEventDetail(try response.body.json), id: id)
            case let .badRequest(response): throw Self.hostError(400, try? response.body.json.code)
            case let .unauthorized(response): throw Self.hostError(401, try? response.body.json.code)
            case let .notFound(response): throw Self.hostError(404, try? response.body.json.code)
            case let .conflict(response): throw Self.hostError(409, try? response.body.json.code)
            case let .upgradeRequired(response): throw Self.hostError(426, try? response.body.json.code)
            case let .code402(response): throw Self.hostError(402, try? response.body.json.code)
            case let .default(status, response): throw Self.hostError(status, try? response.body.json.code)
            }
        }
    }

    /// The answer must be the event that was changed.
    private static func checked(_ detail: AdminEventDetail, id: String) throws -> AdminEventDetail {
        guard detail.summary.event.id == id else { throw MomentsAPIError.unexpectedResponse }
        return detail
    }

    /// The server's path ids are 1–100 characters; anything else can't exist.
    static func isValidPathID(_ id: String) -> Bool { !id.isEmpty && id.count <= 100 }

    /// Runs one host call with the bearer token attached by `HostAuthMiddleware`.
    private func withHostToken<T: Sendable>(_ token: String, _ operation: () async throws -> T) async throws -> T {
        guard !token.isEmpty else { throw MomentsAPIError.hostAuthRequired }
        return try await perform {
            try await HostAuthMiddleware.$token.withValue(token, operation: operation)
        }
    }

    /// Like `error(_:_:)`, but a 401 on a host route never means "event access".
    static func hostError(_ status: Int, _ code: String?) -> MomentsAPIError {
        switch (status, code) {
        case (401, "invalid_credentials"): .invalidCredentials
        case (401, _): .hostAuthRequired
        case (503, "sign_in_unavailable"): .signInUnavailable
        case (502, "media_delete_failed"): .mediaDeleteFailed
        case (404, "purchase_not_found"): .purchaseNotFound
        case (409, "purchase_not_yours"): .purchaseNotYours
        case (503, "store_unavailable"): .storeUnavailable
        case (403, "reauth_required"): .reauthRequired
        default: error(status, code)
        }
    }
}

/// Adds `Authorization: Bearer` to the host operations only, from a task-local
/// set by `withHostToken`, so the token can never ride on a guest request.
struct HostAuthMiddleware: ClientMiddleware {
    @TaskLocal static var token: String?
    static let hostOperations: Set<String> = [
        "getHostSession", "signOut", "reportPurchase", "deleteAccount", "getHostPlan", "listAdminEvents", "getAdminEvent",
        "listAdminMoments", "moderateMoment", "deleteMoment",
        "createAdminEvent", "updateAdminEvent", "updateEventAccess", "updateEventLifecycle",
    ]

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        guard Self.hostOperations.contains(operationID), let token = Self.token else {
            return try await next(request, body, baseURL)
        }
        var request = request
        request.headerFields[.authorization] = "Bearer \(token)"
        return try await next(request, body, baseURL)
    }
}

extension WireMapper {
    /// Throws for a state or date this build can't read: a plan shown wrong
    /// (say, "active" for an ended one) is worse than none.
    func hostPlan(_ wire: Components.Schemas.HostPlan) throws(MomentsAPIError) -> HostPlan {
        guard let state = HostPlan.State(rawValue: wire.state),
              let periodEndsAt = ServerDate.parse(wire.periodEndsAt),
              let testWindowEndsAt = ServerDate.parse(wire.testWindowEndsAt)
        else { throw .unexpectedResponse }
        let graceEndsAt = try requiredDateIfPresent(wire.graceEndsAt)
        let readonlyUntil = try requiredDateIfPresent(wire.readonlyUntil)
        return HostPlan(
            state: state, productID: wire.productId, guestCap: wire.guestCap, pendingProductID: wire.pendingProductId,
            periodEndsAt: periodEndsAt, testWindowEndsAt: testWindowEndsAt, graceEndsAt: graceEndsAt, readonlyUntil: readonlyUntil,
            canEdit: wire.canEdit, canModerate: wire.canModerate, canDownload: wire.canDownload,
            eventsLeft: HostPlan.EventsLeft(main: wire.eventsLeft.main, test: wire.eventsLeft.test)
        )
    }

    /// Nil stays nil; a date that's present must parse.
    private func requiredDateIfPresent(_ value: String?) throws(MomentsAPIError) -> Date? {
        guard let value else { return nil }
        guard let date = ServerDate.parse(value) else { throw .unexpectedResponse }
        return date
    }

    func adminEvent(_ wire: Components.Schemas.AdminEvent) throws(MomentsAPIError) -> AdminEvent {
        // AdminEvent = Event (value1) + kind and the counts (value2).
        // The spec carries no enums. A kind a newer server adds only drives
        // labels here, so it reads as legacy (no chip) rather than hiding
        // the host's event.
        return AdminEvent(
            event: try event(wire.value1),
            kind: AdminEvent.Kind(rawValue: wire.value2.kind) ?? .legacy,
            guestCap: wire.value2.guestCap.map { max(0, $0) },
            momentCount: max(0, wire.value2.momentCount),
            participantCount: max(0, wire.value2.participantCount),
            toReviewCount: max(0, wire.value2.toReviewCount)
        )
    }

    /// Share links must be on our own origin, like media: the app puts them in
    /// a QR code and the share sheet, so a link elsewhere is refused outright.
    func adminEventDetail(_ wire: Components.Schemas.AdminEventDetail) throws(MomentsAPIError) -> AdminEventDetail {
        guard let eventURL = resolveSameOrigin(wire.share.eventUrl) else { throw .unexpectedResponse }
        var inviteURL: URL?
        if let invite = wire.share.inviteUrl {
            guard let url = resolveSameOrigin(invite) else { throw .unexpectedResponse }
            inviteURL = url
        }
        let summary = wire.analytics.summary
        return AdminEventDetail(
            summary: try adminEvent(wire.event),
            share: EventShareLinks(eventURL: eventURL, inviteURL: inviteURL),
            analytics: EventAnalytics(
                totalMoments: max(0, summary.totalMoments),
                hiddenMoments: max(0, summary.hiddenMoments),
                photos: max(0, summary.photos),
                videos: max(0, summary.videos),
                storageBytes: max(0, summary.storageBytes),
                participants: max(0, summary.participants),
                reactions: max(0, summary.reactions),
                activity: wire.analytics.activity.map { EventAnalytics.DayCount(day: $0.day, count: max(0, $0.count)) }
            )
        )
    }

    /// Nil when the row can't be shown safely: an unknown moderation status
    /// (never guess it's visible or hidden), an unreadable date or media.
    func adminMoment(_ wire: Components.Schemas.AdminMoment) -> AdminMoment? {
        guard let status = AdminMoment.Status(rawValue: wire.moderationStatus),
              let createdAt = ServerDate.parse(wire.createdAt),
              let media = media(wire.media)
        else { return nil }
        return AdminMoment(
            id: wire.id, eventID: wire.eventId, uploaderName: wire.uploaderName, caption: wire.caption,
            createdAt: createdAt, sizeBytes: wire.sizeBytes.map { max(0, $0) }, status: status,
            reactionCount: max(0, wire.reactionCount), reportCount: max(0, wire.reportCount), media: media
        )
    }
}
