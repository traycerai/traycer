import Capacitor
import Foundation
import Security
import UIKit

/// The web layer's door to the native push-binding store (see
/// `src/push-binding.ts`). Every method runs on the store's one queue.
@objc(PushBindingPlugin)
public class PushBindingPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PushBindingPlugin"
    public let jsName = "PushBinding"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "boot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stageCleanup", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "providerToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mutedSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importMutedSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "edit", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stampRegister", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ack", returnType: CAPPluginReturnPromise),
    ]

    private var store: PushBindingStore { PushBindingStore.shared }

    override public func load() {
        store.observeLifecycle()
    }

    @objc func boot(_ call: CAPPluginCall) {
        guard let origin = call.getString("origin"), let platform = call.getString("platform"),
              let environment = call.getString("environment")
        else {
            call.reject("origin, platform and environment are required")
            return
        }
        store.run(call) { try $0.boot(origin: origin, platform: platform, environment: environment) }
    }

    @objc func stageCleanup(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId"), let familyId = call.getString("familyId"),
              let bearer = call.getString("bearer"), !bearer.isEmpty
        else {
            call.reject("userId, familyId and bearer are required")
            return
        }
        store.run(call) { try $0.stageCleanup(userId: userId, familyId: familyId, bearer: bearer) }
    }

    @objc func transition(_ call: CAPPluginCall) {
        guard let bootId = call.getString("bootId"), let commitSeq = call.getDouble("commitSeq"),
              let present = call.getBool("present")
        else {
            call.reject("bootId, commitSeq and present are required")
            return
        }
        let userId = call.getString("userId")
        let familyId = call.getString("familyId")
        store.run(call) {
            try $0.transition(
                bootId: bootId, commitSeq: Int64(commitSeq), present: present, userId: userId, familyId: familyId)
        }
    }

    @objc func providerToken(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), !token.isEmpty else {
            call.reject("token is required")
            return
        }
        store.run(call) { try $0.providerToken(token) }
    }

    @objc func mutedSet(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId") else {
            call.reject("userId is required")
            return
        }
        store.run(call) { try $0.mutedSet(userId: userId) }
    }

    @objc func importMutedSet(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId"), let set = Self.severities(call.getArray("set")) else {
            call.reject("userId and set are required")
            return
        }
        store.run(call) { try $0.importMutedSet(userId: userId, set: set) }
    }

    @objc func edit(_ call: CAPPluginCall) {
        guard let incarnation = call.getDouble("incarnation"), let userId = call.getString("userId"),
              let set = Self.severities(call.getArray("set"))
        else {
            call.reject("incarnation, userId and set are required")
            return
        }
        store.run(call) { try $0.edit(incarnation: Int64(incarnation), userId: userId, set: set) }
    }

    @objc func stampRegister(_ call: CAPPluginCall) {
        guard let incarnation = call.getDouble("incarnation"), let generation = call.getDouble("generation") else {
            call.reject("incarnation and generation are required")
            return
        }
        store.run(call) { try $0.stampRegister(incarnation: Int64(incarnation), generation: Int64(generation)) }
    }

    @objc func ack(_ call: CAPPluginCall) {
        guard let requestId = call.getString("requestId"), let status = call.getDouble("status") else {
            call.reject("requestId and status are required")
            return
        }
        let answer = PushBindingStore.Answer(call.getObject("answer").map { $0 as [String: Any] })
        store.run(call) { try $0.ack(requestId: requestId, status: Int(status), answer: answer) }
    }

    private static func severities(_ array: JSArray?) -> [String]? {
        guard let array else { return nil }
        var result: [String] = []
        for value in array {
            guard let text = value as? String else { return nil }
            result.append(text)
        }
        return result
    }
}

/// The phone's authority for what authn is told about its push binding, and in
/// which order (traycerai/traycer-internal#10895).
///
/// State lives in one file in Application Support, excluded from backup, so a
/// restored phone never reuses another installation's id or sequence. The
/// P-256 key is created in the Secure Enclave (a software key in the Keychain
/// on the simulator) and never leaves it. A bearer kept for a sign-out
/// cleanup is held in the Keychain, this device only, and used for that one
/// remove alone.
///
/// Native delivers what must survive the WebView being frozen or the process
/// dying: the journaled sign-out removes, and the active account's switch set
/// when the app leaves the foreground with an edit authn has not acknowledged.
/// A background task covers the first send from the edge; a request that gets
/// no definitive answer moves to a background URLSession, bearerless, and is
/// retried at most eight times, from 30 seconds and doubling. An iOS force quit
/// can still cancel a handed-off send (owner ruling D1).
final class PushBindingStore {
    static let shared = PushBindingStore()
    static let backgroundSessionIdentifier = "com.traycer.app.push-binding"

    struct BindingError: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    struct Answer {
        let outcome: String
        let closedReason: String?
        let incarnation: Int64
        let prefRevision: Int64

        init?(_ object: [String: Any]?) {
            guard let object, let outcome = object["outcome"] as? String,
                  let incarnation = (object["incarnation"] as? NSNumber)?.int64Value,
                  let prefRevision = (object["prefRevision"] as? NSNumber)?.int64Value
            else { return nil }
            if let version = object["v"], (version as? NSNumber)?.intValue != 1 { return nil }
            self.outcome = outcome
            self.closedReason = object["closedReason"] as? String
            self.incarnation = incarnation
            self.prefRevision = prefRevision
        }
    }

    private struct Active: Codable {
        var incarnation: Int64
        var userId: String
        var familyId: String
        /// The endpoint this binding is for: every register, preference write
        /// and remove of this incarnation goes to it. For a login kept from
        /// before native existed, that is the authn the shell is configured
        /// for, which the shell itself already presents the credential to
        /// (credentials carry no issuer).
        var origin: String?
        /// Whether a register of this incarnation was stamped, so may reach
        /// authn yet.
        var mayHaveRegistered: Bool?
    }

    private struct UserPrefs: Codable {
        var set: [String]
        var prefSeq: Int64
        var dirty: Bool
    }

    /// The write-ahead cleanup record: the login about to go, the provider
    /// address it held, and the Keychain account its bearer is under.
    private struct Staged: Codable {
        var userId: String
        var familyId: String
        var cleanupToken: String?
        var account: String
        /// The authn the bearer is presented to: it goes only on a remove for
        /// that issuer.
        var origin: String?
    }

    private struct JournaledRemove: Codable {
        var requestId: String
        var incarnation: Int64
        var revision: Int64
        var cleanupToken: String?
        var stamp: String
        var signature: String
        /// The Keychain account of the bearer kept for this remove's
        /// authenticated cleanup, or nil once there is none.
        var bearerAccount: String?
        var attempts: Int
        /// The binding's endpoint (signed into the stamp too). A row
        /// journaled before rows carried it goes to the current one, without
        /// its bearer.
        var origin: String?
        /// A register of this incarnation may still reach authn: a
        /// not-enrolled answer is then not final.
        var mayHaveRegistered: Bool?
    }

    private struct CachedPrefs: Codable {
        var incarnation: Int64
        var prefSeq: Int64
        var stamp: String
        var signature: String
    }

    private struct State: Codable {
        var installationId: String
        var seq: Int64 = 0
        var incarnations: Int64 = 0
        var origin: String?
        var platform: String = "ios"
        var environment: String = "production"
        var active: Active?
        var token: String?
        var tokenGeneration: Int64 = 0
        var users: [String: UserPrefs] = [:]
        var staged: Staged?
        var removes: [JournaledRemove] = []
        var prefs: CachedPrefs?
        var prefsAttempts: Int = 0
    }

    private struct PendingRegister {
        let requestId: String
        let origin: String?
        let incarnation: Int64
        let userId: String
        let prefSeq: Int64
    }

    private enum Verdict { case done, retry, keep }

    private static let maxAttempts = 8
    private static let firstRetryDelay: TimeInterval = 30
    /// Quick retries of a failed journal read or handoff within one
    /// background-session delivery (1 s, 2 s, 4 s each), well inside a
    /// background relaunch's time.
    private static let wakeRetries = 3
    private static let wakeRetryDelay: TimeInterval = 1
    /// The web layer's own limit for these calls (`PUSH_TOKEN_FETCH_TIMEOUT_MS`).
    private static let requestTimeout: TimeInterval = 10
    private static let keychainService = "com.traycer.push-binding.cleanup"
    private static let spkiHeader: [UInt8] = [
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
        0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ]

    // Everything below is read and written on `queue` only, except the
    // background-task fields, which belong to the main queue.
    private let queue = DispatchQueue(label: "com.traycer.push-binding")
    private var loadedState: State?
    private var bootId: String?
    private var lastCommitSeq: Int64 = 0
    private var pendingRegisters: [PendingRegister] = []
    /// The authn that answered 404 on the preference route this launch.
    private var prefsStoppedOrigin: String?
    /// Whether this boot's first credential commit (the startup read) has
    /// applied. Until it has, the persisted login may already be signed out,
    /// so no new preference work is started for it.
    private var startupConfirmed = false
    /// The unacknowledged edit found at boot, which the startup commit may confirm.
    private var startupEdit: (incarnation: Int64, prefSeq: Int64)?
    private var inFlight: [String: URLSessionDataTask] = [:]
    /// Foreground sends the background-task expiry moved to the background session.
    private var handedOff: Set<Int> = []
    /// True from willResignActive until the edge's sends have started.
    private var leaving = false
    private var backgrounded = false
    /// Authenticated sends a background-session wake started; iOS is told the
    /// wake's work is done only once they have settled.
    private let wakeWork = DispatchGroup()

    // Main queue only.
    private var observing = false
    private var task: UIBackgroundTaskIdentifier = .invalid
    private var backgroundEventsDone: (() -> Void)?

    private lazy var foregroundSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = Self.requestTimeout
        configuration.timeoutIntervalForResource = Self.requestTimeout
        return URLSession(configuration: configuration, delegate: RefuseRedirects(), delegateQueue: nil)
    }()

    private lazy var backgroundDelegate = BackgroundDelegate(store: self)
    private lazy var backgroundSession: URLSession = {
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.backgroundSessionIdentifier)
        configuration.isDiscretionary = false
        configuration.sessionSendsLaunchEvents = true
        return URLSession(configuration: configuration, delegate: backgroundDelegate, delegateQueue: nil)
    }()

    // MARK: Plugin calls

    func run(_ call: CAPPluginCall, _ body: @escaping (PushBindingStore) throws -> [String: Any]?) {
        queue.async {
            do {
                if let result = try body(self) {
                    call.resolve(result)
                } else {
                    call.resolve()
                }
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    func boot(origin: String, platform: String, environment: String) throws -> [String: Any]? {
        guard URL(string: origin) != nil, origin.count <= 256 else { throw BindingError(message: "origin is invalid") }
        var state = try self.state()
        state.origin = origin
        state.platform = platform
        state.environment = environment
        state.prefsAttempts = 0
        for index in state.removes.indices { state.removes[index].attempts = 0 }
        try save(state)
        _ = try publicKey(installationId: state.installationId)
        let id = UUID().uuidString
        bootId = id
        lastCommitSeq = 0
        // A new boot starts its commits from the credential store again, so a
        // failure an earlier boot left is superseded by them.
        pendingTransition = nil
        removeStaleUploads()
        // Removes journaled by an earlier process go now. An unacknowledged
        // edit waits for the startup transition to confirm its login.
        startupConfirmed = false
        if let due = prefsDue(state) {
            startupEdit = (incarnation: due.0.incarnation, prefSeq: due.1.prefSeq)
        } else {
            startupEdit = nil
        }
        flushLocked(edge: false)
        return ["bootId": id]
    }

    func stageCleanup(userId: String, familyId: String, bearer: String) throws -> [String: Any]? {
        var state = try self.state()
        guard let active = state.active, active.userId == userId, active.familyId == familyId else { return nil }
        // A fresh account per stage: the secret a saved record names is never
        // deleted before the save that stops naming it.
        let account = "cleanup:\(UUID().uuidString)"
        try putSecret(bearer, account: account)
        let previous = state.staged?.account
        state.staged = Staged(
            userId: userId, familyId: familyId, cleanupToken: state.token, account: account, origin: state.origin)
        do {
            try save(state)
        } catch {
            // No saved record names it: the new secret goes, the previous stays.
            deleteSecret(account: account)
            throw error
        }
        if let previous { deleteSecret(account: previous) }
        return nil
    }

    /// A committed credential state native could not record (a store or
    /// signing failure). Native retries it itself at the background edge and
    /// on activation, so a sign-out still journals its remove when the WebView
    /// is suspended; a newer commit supersedes it.
    private struct PendingTransition {
        let bootId: String
        let commitSeq: Int64
        let present: Bool
        let userId: String?
        let familyId: String?
    }

    private var pendingTransition: PendingTransition?

    func transition(bootId: String, commitSeq: Int64, present: Bool, userId: String?, familyId: String?) throws
        -> [String: Any]?
    {
        try recordTransition(
            bootId: bootId, commitSeq: commitSeq, present: present, userId: userId, familyId: familyId, flush: true)
    }

    /// `flush`: send a journaled remove now. The background edge passes false
    /// and picks the transport itself.
    private func recordTransition(
        bootId: String, commitSeq: Int64, present: Bool, userId: String?, familyId: String?, flush: Bool
    ) throws -> [String: Any]? {
        let blocked = pendingTransition != nil
        do {
            let result = try applyTransition(
                bootId: bootId, commitSeq: commitSeq, present: present, userId: userId, familyId: familyId,
                flush: flush)
            if let pending = pendingTransition, pending.commitSeq <= lastCommitSeq { pendingTransition = nil }
            if result?["applied"] as? Bool == true {
                afterTransition(unblocked: blocked && pendingTransition == nil, flush: flush)
            }
            return result
        } catch {
            // Only the newest unrecorded commit is kept: an older retry that
            // fails again never replaces a newer failure.
            if bootId == self.bootId, commitSeq > lastCommitSeq, commitSeq > (pendingTransition?.commitSeq ?? 0) {
                pendingTransition = PendingTransition(
                    bootId: bootId, commitSeq: commitSeq, present: present, userId: userId, familyId: familyId)
            }
            throw error
        }
    }

    /// After an applied credential commit. The first one of a boot is the
    /// startup read: it confirms the login that an edit saved before this
    /// launch was for, and that exact edit goes on the preference route (it
    /// mints no row) without waiting for a register. A later commit (a token
    /// refresh, say) starts nothing in the foreground, where the web layer's
    /// debounced register carries the set. In the background the edge already
    /// ran: an edit that a now-recorded change held back gets its own
    /// handoff. `unblocked`: this commit recorded the change that was pending.
    /// `flush` false: the edge sends its own. Called on `queue`.
    private func afterTransition(unblocked: Bool, flush: Bool) {
        let startup = !startupConfirmed
        let edit = startupEdit
        startupConfirmed = true
        startupEdit = nil
        guard flush, let state = loadedState, let due = prefsDue(state) else { return }
        let startupEditDue = startup && edit?.incarnation == due.0.incarnation && edit?.prefSeq == due.1.prefSeq
        guard startupEditDue || (backgrounded && unblocked) else { return }
        if backgrounded {
            handOffLateEdit(attempt: 0)
        } else {
            flushPrefsLocked(viaBackground: false)
        }
    }

    /// Called on `queue`.
    private func retryPendingTransition(flush: Bool) {
        guard let pending = pendingTransition else { return }
        _ = try? recordTransition(
            bootId: pending.bootId, commitSeq: pending.commitSeq, present: pending.present, userId: pending.userId,
            familyId: pending.familyId, flush: flush)
    }

    private func applyTransition(
        bootId: String, commitSeq: Int64, present: Bool, userId: String?, familyId: String?, flush: Bool
    ) throws -> [String: Any]? {
        guard bootId == self.bootId, commitSeq >= lastCommitSeq, commitSeq > 0 else {
            return ["applied": false, "incarnation": NSNull()]
        }
        var state = try self.state()
        // The same commit again (the web layer retrying one native already
        // recorded on its own): applied, with the incarnation it left.
        if commitSeq == lastCommitSeq {
            return ["applied": true, "incarnation": state.active.map { $0.incarnation as Any } ?? NSNull()]
        }
        var opening: Active?
        if present {
            guard let userId, !userId.isEmpty, let familyId, !familyId.isEmpty else {
                throw BindingError(message: "a present credential needs userId and familyId")
            }
            // The same login at the same endpoint keeps its incarnation. At
            // another endpoint it is a new binding: the old incarnation closes
            // at its own issuer and a fresh one opens here.
            if let active = state.active, atEndpoint(state, active), active.userId == userId,
               active.familyId == familyId
            {
                lastCommitSeq = commitSeq
                return ["applied": true, "incarnation": active.incarnation]
            }
            opening = Active(
                incarnation: state.incarnations + 1, userId: userId, familyId: familyId, origin: state.origin)
        }
        var journaled = false
        var released: [String] = []
        if let active = state.active {
            released = try close(active, &state)
            journaled = true
        }
        if let opening {
            state.incarnations = opening.incarnation
        }
        state.active = opening
        try save(state)
        for account in released { deleteSecret(account: account) }
        lastCommitSeq = commitSeq
        if journaled, flush {
            flushLocked(edge: false)
            // Closed after the background edge: the edge already ran, so this
            // remove gets its own durable copy, beside the foreground send.
            if backgrounded, let remove = state.removes.last { handOff("remove:\(remove.requestId)", attempt: 0) }
        }
        return ["applied": true, "incarnation": opening.map { $0.incarnation as Any } ?? NSNull()]
    }

    func providerToken(_ token: String) throws -> [String: Any]? {
        var state = try self.state()
        if state.token != token {
            state.token = token
            state.tokenGeneration += 1
            try save(state)
        }
        return ["generation": state.tokenGeneration]
    }

    func mutedSet(userId: String) throws -> [String: Any]? {
        let state = try self.state()
        return ["set": state.users[userId].map { $0.set as Any } ?? NSNull()]
    }

    func importMutedSet(userId: String, set: [String]) throws -> [String: Any]? {
        var state = try self.state()
        guard state.users[userId] == nil else { return nil }
        state.seq += 1
        state.users[userId] = UserPrefs(set: set, prefSeq: state.seq, dirty: false)
        try save(state)
        return nil
    }

    func edit(incarnation: Int64, userId: String, set: [String]) throws -> [String: Any]? {
        var state = try self.state()
        guard let active = state.active, active.incarnation == incarnation, active.userId == userId else {
            throw BindingError(message: "the edit is for an incarnation that is no longer active")
        }
        state.seq += 1
        let prefs = UserPrefs(set: set, prefSeq: state.seq, dirty: true)
        state.users[active.userId] = prefs
        // Signed with the edit, in the same write, so a handoff needs no
        // second save; a signing failure leaves it to the handoff's retry.
        state.prefs = try? signedPrefs(active: active, prefs: prefs, state: state)
        state.prefsAttempts = 0
        try save(state)
        // Saved after the background edge: the edge already ran, so this edit
        // gets its own handoff.
        if backgrounded { handOffLateEdit(attempt: 0) }
        return nil
    }

    /// A durable background copy of journaled work `key` while the app is in
    /// the background. If it cannot be handed off now (the body or the
    /// attempt count not saved, say), it is tried again after the backoff
    /// while the app stays runnable; the journal keeps the work for the next
    /// edge, activation or launch either way. Called on `queue`.
    private func handOff(_ key: String, attempt: Int) {
        guard backgrounded, let state = loadedState, stillPending(key, state) else { return }
        if scheduleBackground(key: key) { return }
        guard attempt + 1 < Self.maxAttempts else { return }
        queue.asyncAfter(deadline: .now() + Self.firstRetryDelay * pow(2, Double(attempt))) { [weak self] in
            self?.handOff(key, attempt: attempt + 1)
        }
    }

    /// Whether `key` is still work to deliver: a journaled remove, or the
    /// due edit's cached stamp.
    private func stillPending(_ key: String, _ state: State) -> Bool {
        if key.hasPrefix("remove:") { return state.removes.contains { "remove:\($0.requestId)" == key } }
        guard prefsDue(state) != nil, let cached = state.prefs else { return false }
        return key == "prefs:\(cached.incarnation):\(cached.prefSeq)"
    }

    /// A foreground send while the app still runs (its background task holds
    /// the app up), and a durable background copy. The two are independent:
    /// a disk failure on the copy never holds back the send. Until the copy
    /// exists it is tried again after the backoff while the app stays in the
    /// background (the next edge, or the next boot, covers a suspension).
    /// Called on `queue`.
    private func handOffLateEdit(attempt: Int) {
        guard backgrounded, let state = loadedState, newPrefsDue(state) != nil else { return }
        flushPrefsLocked(viaBackground: false)
        if flushPrefsLocked(viaBackground: true) { return }
        guard attempt + 1 < Self.maxAttempts else { return }
        queue.asyncAfter(deadline: .now() + Self.firstRetryDelay * pow(2, Double(attempt))) { [weak self] in
            self?.handOffLateEdit(attempt: attempt + 1)
        }
    }

    func stampRegister(incarnation: Int64, generation: Int64) throws -> [String: Any]? {
        var state = try self.state()
        guard pendingTransition == nil, var active = state.active, atEndpoint(state, active),
              active.incarnation == incarnation, state.tokenGeneration == generation,
              let token = state.token
        else {
            return ["request": NSNull()]
        }
        let prefs = state.users[active.userId] ?? UserPrefs(set: [], prefSeq: 0, dirty: false)
        state.seq += 1
        active.mayHaveRegistered = true
        state.active = active
        let signed = try sign(
            [
                "kind": "register",
                "incarnation": active.incarnation,
                "revision": state.seq,
                "userId": active.userId,
                "familyId": active.familyId,
                "token": token,
                "platform": state.platform,
                "environment": state.environment,
                "prefRevision": prefs.prefSeq,
                "mutedSeverities": prefs.set,
            ], state: state)
        try save(state)
        let requestId = UUID().uuidString
        pendingRegisters.append(
            PendingRegister(
                requestId: requestId, origin: active.origin, incarnation: active.incarnation, userId: active.userId,
                prefSeq: prefs.prefSeq))
        if pendingRegisters.count > 32 { pendingRegisters.removeFirst(pendingRegisters.count - 32) }
        let binding = try envelope(stamp: signed.stamp, signature: signed.signature, state: state, withKey: true)
        let request: [String: Any] = [
            "requestId": requestId,
            "token": token,
            "mutedSeverities": prefs.set,
            "binding": binding,
        ]
        return ["request": request]
    }

    /// authn's answer to a register this store stamped (the web layer sends
    /// only registers; native sends every remove and preference write itself).
    func ack(requestId: String, status: Int, answer: Answer?) throws -> [String: Any]? {
        if let index = pendingRegisters.firstIndex(where: { $0.requestId == requestId }) {
            let pending = pendingRegisters.remove(at: index)
            return try ackRegister(pending, status: status, answer: answer)
        }
        let state = try self.state()
        return ["reopen": false, "incarnation": state.active.map { $0.incarnation as Any } ?? NSNull()]
    }

    // MARK: Background URLSession relaunch

    func resumeBackgroundEvents(_ completion: @escaping () -> Void) {
        DispatchQueue.main.async { self.backgroundEventsDone = completion }
        queue.async { _ = self.backgroundSession }
    }

    /// Tells iOS the relaunch's work is done only after every answer queued
    /// before this point has been settled and its retry submitted.
    fileprivate func backgroundEventsFinished() {
        queue.async {
            self.wakeWork.notify(queue: .main) {
                let done = self.backgroundEventsDone
                self.backgroundEventsDone = nil
                done?()
            }
        }
    }

    fileprivate func finishBackground(key: String, status: Int, body: Data?) {
        queue.async { self.settleBackground(key: key, status: status, body: body, attempt: 0) }
    }

    /// Settles a background-session answer. A journal that can't be read now
    /// (the first read of a cold wake, say) is read again a few times while
    /// the wake is held: the upload is over, so nothing else retries it.
    /// Called on `queue`.
    private func settleBackground(key: String, status: Int, body: Data?, attempt: Int) {
        if attempt < Self.wakeRetries, (try? state()) == nil {
            wakeWork.enter()
            queue.asyncAfter(deadline: .now() + Self.wakeRetryDelay * pow(2, Double(attempt))) {
                self.settleBackground(key: key, status: status, body: body, attempt: attempt + 1)
                self.wakeWork.leave()
            }
            return
        }
        // Not recorded: the committed state still holds the request.
        let verdict = (try? settle(key: key, status: status, answer: Self.answer(body), sentWithBearer: false)) ?? .retry
        if verdict != .done, let bearerRequest = authenticatedRequest(key: key) {
            // iOS gave the app runnable time: the authenticated cleanup goes
            // now, on the no-redirect session, and the OS completion waits for
            // its answer. The bearerless wakes keep coming while that cleanup
            // is pending.
            wakeWork.enter()
            sendForeground(key: key, request: bearerRequest, sentWithBearer: true) {
                self.wakeWork.leave()
            }
            retryHandOff(key)
        } else if verdict == .retry {
            retryHandOff(key)
        }
    }

    /// The next background copy of `key` after an answer the background
    /// session delivered. If it cannot be handed off now (its body or attempt
    /// count not saved, say), it is tried again while the app can run: a few
    /// quick tries that the OS completion of a background relaunch waits for,
    /// then `handOff`'s backoff while the app stays in the background. The
    /// journal keeps the work for the next edge, activation or launch if iOS
    /// suspends the app first. Called on `queue`.
    private func retryHandOff(_ key: String) {
        if scheduleBackground(key: key) { return }
        guard let state = loadedState, stillPending(key, state), attemptsLeft(key, state) else { return }
        wakeWork.enter()
        retryHandOffInWake(key, attempt: 0)
    }

    /// One quick retry of `key`'s handoff, holding the wake until it is done.
    private func retryHandOffInWake(_ key: String, attempt: Int) {
        queue.asyncAfter(deadline: .now() + Self.wakeRetryDelay * pow(2, Double(attempt))) { [weak self] in
            guard let self else { return }
            guard let state = self.loadedState, self.stillPending(key, state), self.attemptsLeft(key, state),
                  !self.scheduleBackground(key: key)
            else {
                self.wakeWork.leave()
                return
            }
            if attempt + 1 < Self.wakeRetries {
                self.retryHandOffInWake(key, attempt: attempt + 1)
            } else {
                self.wakeWork.leave()
                self.handOff(key, attempt: 1)
            }
        }
    }

    /// Whether `key` may still be handed off: its attempts are not spent.
    private func attemptsLeft(_ key: String, _ state: State) -> Bool {
        if key.hasPrefix("remove:") {
            return state.removes.contains { "remove:\($0.requestId)" == key && $0.attempts < Self.maxAttempts }
        }
        return state.prefsAttempts < Self.maxAttempts
    }

    /// The authenticated copy of remove `key`, while its bearer is kept and no
    /// copy is on the wire. Called on `queue`.
    private func authenticatedRequest(key: String) -> URLRequest? {
        guard inFlight[key] == nil, let state = loadedState, let origin = state.origin,
              let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
              let bearer = keptBearer(remove)
        else { return nil }
        return try? removeRequest(remove, origin: origin, bearer: bearer, state: state)
    }

    // MARK: Lifecycle

    func observeLifecycle() {
        DispatchQueue.main.async {
            guard !self.observing else { return }
            self.observing = true
            let center = NotificationCenter.default
            center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) {
                [weak self] _ in
                guard let self else { return }
                self.queue.sync { self.leaving = true }
                self.refreshTask()
            }
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
                [weak self] _ in
                guard let self else { return }
                self.refreshTask()
                // Without a background task (refused, or already expired) the
                // app may be suspended before a foreground send hands off, so
                // the edge work goes straight to the background session.
                let covered = self.task != .invalid
                self.queue.sync {
                    self.backgrounded = true
                    // Journal only: the edge flush below picks the transport.
                    self.retryPendingTransition(flush: false)
                    self.flushLocked(edge: true, viaBackground: !covered)
                    self.leaving = false
                }
                self.refreshTask()
            }
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) {
                [weak self] _ in
                guard let self else { return }
                self.queue.sync {
                    self.leaving = false
                    self.backgrounded = false
                    if var state = self.loadedState {
                        state.prefsAttempts = 0
                        for index in state.removes.indices { state.removes[index].attempts = 0 }
                        try? self.save(state)
                    }
                    self.retryPendingTransition(flush: false)
                    if self.bootId != nil { self.flushLocked(edge: false) }
                }
                self.refreshTask()
            }
        }
    }

    /// Holds a background task while a send is out, or while the app is
    /// leaving with edge work not yet started; ends it otherwise. Main queue.
    private func refreshTask() {
        let wanted = queue.sync { !inFlight.isEmpty || (leaving && edgeWorkPending()) }
        if wanted, task == .invalid {
            task = UIApplication.shared.beginBackgroundTask(withName: "traycer.push-binding") { [weak self] in
                self?.expire()
            }
        } else if !wanted, task != .invalid {
            endTask()
        }
    }

    private func expire() {
        queue.sync {
            for (key, request) in inFlight {
                // The send is cancelled only once a durable upload exists. If
                // the handoff fails, the send keeps running (it settles when
                // the app next runs) and the handoff is retried while runnable.
                if scheduleBackground(key: key) {
                    handedOff.insert(request.taskIdentifier)
                    request.cancel()
                    inFlight[key] = nil
                } else {
                    handOff(key, attempt: 1)
                }
            }
            leaving = false
        }
        endTask()
    }

    private func endTask() {
        guard task != .invalid else { return }
        let ending = task
        task = .invalid
        UIApplication.shared.endBackgroundTask(ending)
    }

    // MARK: Sending

    private func edgeWorkPending() -> Bool {
        guard let state = loadedState else { return false }
        return !state.removes.isEmpty || newPrefsDue(state) != nil
    }

    /// Whether `active` is a login bound at the endpoint this process booted for.
    private func atEndpoint(_ state: State, _ active: Active) -> Bool {
        active.origin != nil && active.origin == state.origin
    }

    /// Drops the closes `pending`'s applied register made moot: older
    /// incarnations at its issuer, without a kept bearer. True if any went.
    ///
    /// The journal's rule, from authn's push-binding-registry.ts
    /// (traycerai/traycer-internal#10895): a remove deletes only its own
    /// incarnation's rows (removeInTransaction, ownIncarnationRows, :536-542
    /// and :612-619), and one for an incarnation authn never saw open only
    /// tombstones, leaving older rows (:586-609). So a newer close never covers
    /// an older one, and none may be evicted. An applied register, in
    /// contrast, makes its token row the installation's one row and deletes
    /// every other address the installation held (registerInTransaction,
    /// :405-439), and an older register that lands later is superseded (:342).
    /// So a close settles on a definitive answer to its own remove, or once a
    /// newer incarnation's register applied at the same issuer.
    private func settleSubsumed(_ state: inout State, _ pending: PendingRegister) -> Bool {
        guard let issuer = pending.origin else { return false }
        let before = state.removes.count
        state.removes.removeAll { remove in
            remove.origin == issuer && remove.incarnation < pending.incarnation && remove.bearerAccount == nil
        }
        return state.removes.count != before
    }

    private func prefsDue(_ state: State) -> (Active, UserPrefs)? {
        // A credential change native has not recorded yet may close this
        // login: no edit goes for it until that change is recorded.
        guard pendingTransition == nil, let active = state.active, atEndpoint(state, active),
              active.origin != prefsStoppedOrigin, let prefs = state.users[active.userId], prefs.dirty
        else { return nil }
        return (active, prefs)
    }

    /// `prefsDue` for new preference work at the edges: none until this
    /// boot's startup commit confirmed the persisted login. Work already
    /// handed to the background session goes by `prefsDue` alone.
    private func newPrefsDue(_ state: State) -> (Active, UserPrefs)? {
        startupConfirmed ? prefsDue(state) : nil
    }

    /// Sends every journaled remove, and at the background edge the dirty switch
    /// set: on the foreground session, or straight to the background session
    /// (bearerless) when no background task covers the app. Called on `queue`.
    private func flushLocked(edge: Bool, viaBackground: Bool = false) {
        guard let state = loadedState, let origin = state.origin else { return }
        for remove in state.removes {
            let key = "remove:\(remove.requestId)"
            if viaBackground {
                // Uncovered: a durable copy even beside a running foreground
                // copy, which suspension may stall. The attempts
                // `scheduleBackground` counts bound the duplicates; a failed
                // handoff is retried while the app stays runnable.
                if !scheduleBackground(key: key) { handOff(key, attempt: 1) }
                continue
            }
            guard inFlight[key] == nil else { continue }
            let bearer = keptBearer(remove)
            guard let request = try? removeRequest(remove, origin: origin, bearer: bearer, state: state) else { continue }
            sendForeground(key: key, request: request, sentWithBearer: bearer != nil)
        }
        if edge, !flushPrefsLocked(viaBackground: viaBackground), viaBackground { handOffLateEdit(attempt: 1) }
    }

    /// Sends the active account's unacknowledged switch set, if any: on the
    /// foreground session, or bearerless on the background session. Called on
    /// `queue`.
    /// True once the edit is on its way: an upload task created, or a
    /// foreground send started (or already running).
    @discardableResult
    private func flushPrefsLocked(viaBackground: Bool) -> Bool {
        // Re-read: scheduling saves attempt counts.
        guard var current = loadedState, let origin = current.origin, let due = newPrefsDue(current) else { return false }
        guard let cached = try? prefsStamp(active: due.0, prefs: due.1, state: &current) else { return false }
        let key = "prefs:\(cached.incarnation):\(cached.prefSeq)"
        if viaBackground { return scheduleBackground(key: key) }
        if inFlight[key] != nil { return true }
        guard let request = try? prefsRequest(cached, origin: origin, state: current) else { return false }
        sendForeground(key: key, request: request, sentWithBearer: false)
        return true
    }

    /// Sends `request` on the foreground session; `settled` runs on `queue`
    /// once its answer is recorded, or once the expiry handed it off.
    private func sendForeground(
        key: String, request: URLRequest, sentWithBearer: Bool, settled: (() -> Void)? = nil
    ) {
        let slot = TaskSlot()
        let dataTask = foregroundSession.dataTask(with: request) { [weak self] data, response, error in
            guard let self else {
                settled?()
                return
            }
            let status = error == nil ? ((response as? HTTPURLResponse)?.statusCode ?? 0) : 0
            self.queue.async {
                defer { settled?() }
                // Only this send's own slot and marker: a replacement send
                // for the same key keeps its own.
                guard let mine = slot.task else { return }
                if self.handedOff.remove(mine.taskIdentifier) != nil { return }
                guard self.inFlight[key] === mine else { return }
                self.inFlight[key] = nil
                // Not recorded: the committed state still holds the request.
                let verdict = (try? self.settle(
                    key: key, status: status, answer: Self.answer(data), sentWithBearer: sentWithBearer)) ?? .retry
                if verdict == .retry {
                    // Bearerless on the background session, so the binding
                    // closes even if the app is suspended (tried again while
                    // the app runs, if it cannot be handed off now)...
                    if !self.scheduleBackground(key: key), self.backgrounded { self.handOff(key, attempt: 1) }
                    // ...and the authenticated copy again on this no-redirect
                    // session while the app is up, until its attempts are spent.
                    if sentWithBearer { self.retryForeground(key: key) }
                }
                DispatchQueue.main.async { self.refreshTask() }
            }
        }
        slot.task = dataTask
        inFlight[key] = dataTask
        dataTask.resume()
        DispatchQueue.main.async { self.refreshTask() }
    }

    /// The authenticated copy of remove `key` again after its backoff, while
    /// the app is in the foreground and the bearer is still kept. The attempts
    /// `scheduleBackground` counts bound it. Called on `queue`.
    private func retryForeground(key: String) {
        guard let pending = loadedState?.removes.first(where: { "remove:\($0.requestId)" == key }),
              pending.bearerAccount != nil, pending.attempts < Self.maxAttempts
        else { return }
        let delay = Self.firstRetryDelay * pow(2, Double(max(pending.attempts - 1, 0)))
        queue.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, !self.backgrounded, self.inFlight[key] == nil, let state = self.loadedState,
                  let origin = state.origin,
                  let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
                  let bearer = self.keptBearer(remove),
                  let request = try? self.removeRequest(remove, origin: origin, bearer: bearer, state: state)
            else { return }
            self.sendForeground(key: key, request: request, sentWithBearer: true)
        }
    }

    /// The next bearerless try of `key` on the background session, after the
    /// backoff, unless its attempts are spent: true once the upload task
    /// exists. Called on `queue`.
    @discardableResult
    private func scheduleBackground(key: String) -> Bool {
        guard var state = loadedState, let origin = state.origin else { return false }
        let request: URLRequest
        let attempt: Int
        if key.hasPrefix("remove:") {
            let requestId = String(key.dropFirst("remove:".count))
            guard let index = state.removes.firstIndex(where: { $0.requestId == requestId }),
                  state.removes[index].attempts < Self.maxAttempts,
                  let built = try? removeRequest(state.removes[index], origin: origin, bearer: nil, state: state)
            else { return false }
            attempt = state.removes[index].attempts
            state.removes[index].attempts += 1
            request = built
        } else {
            // The same eligibility as the edge: never while a credential
            // change is unrecorded, or once the edit is acknowledged.
            guard prefsDue(state) != nil, let cached = state.prefs,
                  key == "prefs:\(cached.incarnation):\(cached.prefSeq)",
                  state.prefsAttempts < Self.maxAttempts,
                  let built = try? prefsRequest(cached, origin: origin, state: state)
            else { return false }
            attempt = state.prefsAttempts
            state.prefsAttempts += 1
            request = built
        }
        guard let body = request.httpBody else { return false }
        let directory = Self.uploadDirectory
        let file = directory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try body.write(to: file, options: .atomic)
        } catch {
            return false
        }
        // The attempt counts once the body is ready to hand off.
        guard (try? save(state)) != nil else {
            try? FileManager.default.removeItem(at: file)
            return false
        }
        var upload = request
        upload.httpBody = nil
        let task = backgroundSession.uploadTask(with: upload, fromFile: file)
        // A background session copies the body when the task is created.
        try? FileManager.default.removeItem(at: file)
        task.taskDescription = key
        task.earliestBeginDate = Date().addingTimeInterval(Self.firstRetryDelay * pow(2, Double(attempt)))
        task.resume()
        return true
    }

    private static var uploadDirectory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("push-binding", isDirectory: true)
    }

    /// Bodies an interrupted launch wrote but never handed off.
    private func removeStaleUploads() {
        let directory = Self.uploadDirectory
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        else { return }
        for file in files { try? FileManager.default.removeItem(at: file) }
    }

    private func removeRequest(_ remove: JournaledRemove, origin: String, bearer: String?, state: State) throws
        -> URLRequest
    {
        let binding = try envelope(stamp: remove.stamp, signature: remove.signature, state: state, withKey: true)
        let body: [String: Any] = ["token": remove.cleanupToken ?? "", "binding": binding]
        return try post(
            origin: remove.origin ?? origin, path: "api/v3/user/push-tokens/remove", body: body, bearer: bearer)
    }

    /// The bearer kept for `remove`, read only for a row that names the authn
    /// it goes to: a credential reaches only the origin that issued it.
    private func keptBearer(_ remove: JournaledRemove) -> String? {
        guard remove.origin != nil, let account = remove.bearerAccount else { return nil }
        return secret(account: account)
    }

    private func prefsRequest(_ cached: CachedPrefs, origin: String, state: State) throws -> URLRequest {
        let binding = try envelope(stamp: cached.stamp, signature: cached.signature, state: state, withKey: false)
        return try post(
            origin: origin, path: "api/v3/user/push-tokens/preferences", body: ["binding": binding], bearer: nil)
    }

    private func post(origin: String, path: String, body: [String: Any], bearer: String?) throws -> URLRequest {
        let base = origin.hasSuffix("/") ? origin : origin + "/"
        guard let url = URL(string: path, relativeTo: URL(string: base))?.absoluteURL else {
            throw BindingError(message: "origin is invalid")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.withoutEscapingSlashes])
        return request
    }

    private static func answer(_ body: Data?) -> Answer? {
        guard let body, let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              (object["v"] as? NSNumber)?.intValue == 1
        else { return nil }
        return Answer(object)
    }

    // MARK: Answers

    private func ackRegister(_ pending: PendingRegister, status: Int, answer: Answer?) throws -> [String: Any]? {
        var state = try self.state()
        var reopen = false
        if (200..<300).contains(status), let answer {
            switch answer.outcome {
            case "applied", "replay":
                // authn now holds this incarnation's register: older closes at
                // its issuer are moot (see settleSubsumed).
                var settled = false
                if answer.incarnation == pending.incarnation { settled = settleSubsumed(&state, pending) }
                // The edit is acknowledged only for the incarnation still
                // active: a late answer from an endpoint the login has left
                // says nothing of what the new binding holds.
                if answer.incarnation == pending.incarnation, state.active?.incarnation == pending.incarnation,
                   answer.prefRevision >= pending.prefSeq,
                   var prefs = state.users[pending.userId], prefs.prefSeq == pending.prefSeq, prefs.dirty
                {
                    prefs.dirty = false
                    state.users[pending.userId] = prefs
                    // The cached stamp may be another account's pending edit.
                    if let cached = state.prefs, cached.incarnation == pending.incarnation,
                       cached.prefSeq == pending.prefSeq
                    {
                        state.prefs = nil
                    }
                    try save(state)
                } else if settled {
                    try save(state)
                }
            case "closed":
                // A downgraded build's unstamped remove closed this login's
                // binding; the same login opens a fresh incarnation.
                if answer.closedReason == "legacy", var active = state.active,
                   active.incarnation == pending.incarnation, active.userId == pending.userId
                {
                    state.incarnations += 1
                    active.incarnation = state.incarnations
                    state.active = active
                    state.prefs = nil
                    try save(state)
                    reopen = true
                }
            default:
                break
            }
        }
        return ["reopen": reopen, "incarnation": state.active.map { $0.incarnation as Any } ?? NSNull()]
    }

    /// What one answer to `key` settles. Called on `queue`.
    private func settle(key: String, status: Int, answer: Answer?, sentWithBearer: Bool) throws -> Verdict {
        var state = try self.state()
        let transient = status == 0 || status == 408 || status == 429 || status >= 500
        if key.hasPrefix("remove:") {
            let requestId = String(key.dropFirst("remove:".count))
            guard let index = state.removes.firstIndex(where: { $0.requestId == requestId }) else { return .done }
            // Nothing in the journal changes: retried even if the store is
            // failing.
            if transient { return .retry }
            let account = state.removes[index].bearerAccount
            let hasBearer = account != nil
            var released: String?
            var verdict: Verdict
            if status == 403 || (sentWithBearer && status == 401) {
                if sentWithBearer {
                    // The kept bearer no longer verifies: the signature alone goes on.
                    released = account
                    state.removes[index].bearerAccount = nil
                    verdict = .retry
                } else {
                    verdict = hasBearer ? .keep : .done
                }
            } else if (200..<300).contains(status) {
                switch answer?.outcome ?? "" {
                case "not-yet":
                    verdict = .retry
                case "not-enrolled":
                    // A register this installation stamped may still be on
                    // the wire: the remove is kept and replayed, so a late
                    // register that lands is closed.
                    if state.removes[index].mayHaveRegistered == true {
                        verdict = .retry
                    } else if !hasBearer {
                        // Never stamped a register: only an authenticated
                        // copy can clean up, and without a bearer the row
                        // lingers (owner ruling D6).
                        verdict = .done
                    } else if sentWithBearer {
                        verdict = .retry
                    } else {
                        verdict = .keep
                    }
                case "applied", "replay", "superseded", "closed":
                    // authn's 2xx outcomes that settle a remove for good
                    // (push-binding-registry.ts in #10895; "forbidden" and
                    // "conflict" are answered 403 and 409).
                    verdict = .done
                default:
                    // No answer the phone can read (a body cut off, say):
                    // authn may not have closed the binding.
                    verdict = .retry
                }
            } else {
                verdict = [400, 403, 409, 413, 415].contains(status) ? .done : .retry
            }
            // The binding may be closed, but only an authenticated answer
            // settles the legacy cleanup the kept bearer is for.
            if verdict == .done, hasBearer, !sentWithBearer {
                verdict = .keep
            }
            if verdict == .done {
                released = account
                state.removes.remove(at: index)
            }
            try save(state)
            if let released { deleteSecret(account: released) }
            return verdict
        }
        let parts = key.split(separator: ":")
        guard parts.count == 3, let incarnation = Int64(parts[1]), let prefSeq = Int64(parts[2]) else { return .done }
        if transient { return .retry }
        if status == 404 {
            // An authn without the preference route: the edit stays dirty for
            // the next register. Only that authn is skipped: the edit went to
            // its incarnation's own endpoint.
            if let active = state.active, active.incarnation == incarnation { prefsStoppedOrigin = active.origin }
            return .done
        }
        guard (200..<300).contains(status) else { return [400, 403, 409, 413, 415].contains(status) ? .done : .retry }
        switch answer?.outcome ?? "" {
        case "applied", "replay":
            if let active = state.active, active.incarnation == incarnation, var prefs = state.users[active.userId],
               prefs.prefSeq == prefSeq
            {
                prefs.dirty = false
                state.users[active.userId] = prefs
                state.prefs = nil
                try save(state)
            }
            return .done
        case "superseded", "closed":
            return .done
        default:
            // Anything else says nothing final: an incarnation authn has not
            // seen yet, or no answer the phone can read.
            return .retry
        }
    }

    // MARK: Stamps

    /// Closes `active`: journals its signed remove, with the staged cleanup
    /// record when it belongs to this login, in the same state write as the
    /// close. Returns the Keychain accounts the caller deletes once that write
    /// is saved (never before, so a crash keeps every secret a record names).
    private func close(_ active: Active, _ state: inout State) throws -> [String] {
        var released: [String] = []
        var bearerAccount: String?
        var cleanupToken = state.token
        // The login's issuer: its bearer goes nowhere else. Without one (an
        // older record) the remove goes bearerless to the current authn.
        let issuer = active.origin
        if let staged = state.staged {
            if staged.userId == active.userId, staged.familyId == active.familyId, issuer != nil,
               staged.origin == issuer
            {
                bearerAccount = staged.account
                cleanupToken = staged.cleanupToken ?? state.token
            } else {
                released.append(staged.account)
            }
            state.staged = nil
        }
        state.seq += 1
        let signed = try sign(
            [
                "kind": "remove",
                "incarnation": active.incarnation,
                "revision": state.seq,
                "userId": active.userId,
                "familyId": active.familyId,
                "cleanupToken": cleanupToken.map { $0 as Any } ?? NSNull(),
            ], state: state, origin: issuer)
        state.removes.append(
            JournaledRemove(
                requestId: UUID().uuidString, incarnation: active.incarnation, revision: state.seq,
                cleanupToken: cleanupToken, stamp: signed.stamp, signature: signed.signature,
                bearerAccount: bearerAccount, attempts: 0, origin: issuer,
                mayHaveRegistered: active.mayHaveRegistered))
        // Every close stays until a definitive answer, or until a newer
        // register applied at its issuer (see settleSubsumed); none is evicted.
        state.prefs = nil
        return released
    }

    private func prefsStamp(active: Active, prefs: UserPrefs, state: inout State) throws -> CachedPrefs {
        if let cached = state.prefs, cached.incarnation == active.incarnation, cached.prefSeq == prefs.prefSeq {
            return cached
        }
        let cached = try signedPrefs(active: active, prefs: prefs, state: state)
        state.prefs = cached
        try save(state)
        return cached
    }

    private func signedPrefs(active: Active, prefs: UserPrefs, state: State) throws -> CachedPrefs {
        let signed = try sign(
            [
                "kind": "preferences",
                "incarnation": active.incarnation,
                "prefRevision": prefs.prefSeq,
                "mutedSeverities": prefs.set,
            ], state: state)
        return CachedPrefs(
            incarnation: active.incarnation, prefSeq: prefs.prefSeq, stamp: signed.stamp, signature: signed.signature)
    }

    /// `origin`: the authn the stamp is for, when not the current one.
    private func sign(_ fields: [String: Any], state: State, origin issuer: String? = nil) throws
        -> (stamp: String, signature: String)
    {
        guard let origin = issuer ?? state.origin else {
            throw BindingError(message: "the push binding is not booted")
        }
        var stamp = fields
        stamp["v"] = 1
        stamp["origin"] = origin
        stamp["installationId"] = state.installationId
        let bytes = try JSONSerialization.data(withJSONObject: stamp, options: [.sortedKeys, .withoutEscapingSlashes])
        let key = try signingKey(installationId: state.installationId)
        var error: Unmanaged<CFError>?
        guard let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, bytes as CFData, &error)
            as Data?
        else {
            throw BindingError(message: "signing the stamp failed")
        }
        return (Self.base64url(bytes), Self.base64url(signature))
    }

    private func envelope(stamp: String, signature: String, state: State, withKey: Bool) throws -> [String: Any] {
        var key: Any = NSNull()
        if withKey {
            key = try publicKey(installationId: state.installationId)
        }
        return ["stamp": stamp, "signature": signature, "publicKey": key]
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // MARK: Key

    private func keyTag(_ installationId: String) -> Data {
        Data("com.traycer.push-binding.key.\(installationId)".utf8)
    }

    private func signingKey(installationId: String) throws -> SecKey {
        let tag = keyTag(installationId)
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecReturnRef as String: true,
        ]
        var item: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let item {
            return item as! SecKey  // swiftlint:disable:this force_cast
        }
        // A software key only on the simulator, which has no Secure Enclave. On
        // a device an enclave failure leaves the phone unbindable: boot
        // rejects and the login takes the released path.
        #if targetEnvironment(simulator)
            return try createSoftwareKey(tag: tag)
        #else
            guard let key = createEnclaveKey(tag: tag) else {
                throw BindingError(message: "creating the installation key failed")
            }
            return key
        #endif
    }

    private func createEnclaveKey(tag: Data) -> SecKey? {
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil)
        else { return nil }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessControl as String: access,
            ] as [String: Any],
        ]
        return SecKeyCreateRandomKey(attributes as CFDictionary, nil)
    }

    private func createSoftwareKey(tag: Data) throws -> SecKey {
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ] as [String: Any],
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, nil) else {
            throw BindingError(message: "creating the installation key failed")
        }
        return key
    }

    /// The installation's SPKI, standard base64.
    private func publicKey(installationId: String) throws -> String {
        let key = try signingKey(installationId: installationId)
        guard let pub = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(pub, nil) as Data?,
              raw.count == 65
        else {
            throw BindingError(message: "reading the installation key failed")
        }
        return (Data(Self.spkiHeader) + raw).base64EncodedString()
    }

    // MARK: Keychain secrets (a cleanup bearer, this device only)

    private func secretQuery(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: account,
        ]
    }

    private func putSecret(_ value: String, account: String) throws {
        SecItemDelete(secretQuery(account: account) as CFDictionary)
        var item = secretQuery(account: account)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw BindingError(message: "keeping the cleanup bearer failed") }
    }

    private func secret(account: String) -> String? {
        var query = secretQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private func deleteSecret(account: String) {
        SecItemDelete(secretQuery(account: account) as CFDictionary)
    }

    // MARK: State file

    private func stateFile() throws -> URL {
        var directory = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ).appendingPathComponent("push-binding", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appendingPathComponent("state.json")
    }

    private func state() throws -> State {
        if let loadedState { return loadedState }
        let file = try stateFile()
        // Read directly: only a missing file means there is no state. Any
        // other read failure (the file still protected, say) is the store's,
        // and a later call reads it again.
        var data: Data?
        do {
            data = try Data(contentsOf: file)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            data = nil
        } catch {
            throw BindingError(message: "reading the push binding failed")
        }
        if let data, let decoded = try? JSONDecoder().decode(State.self, from: data) {
            loadedState = decoded
            return decoded
        }
        // No file, or one that can never be decoded: a new installation with
        // its own id and key.
        let fresh = State(installationId: UUID().uuidString)
        try save(fresh)
        return fresh
    }

    private func save(_ state: State) throws {
        let data = try JSONEncoder().encode(state)
        try data.write(to: try stateFile(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        loadedState = state
    }
}

/// Redirects are answers, not detours, as for the web layer's `redirect: "manual"`.
private final class RefuseRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// The background session's answers, delivered to the store even when iOS
/// relaunched the app in the background for them.
private final class BackgroundDelegate: NSObject, URLSessionDataDelegate {
    private unowned let store: PushBindingStore
    private var bodies: [Int: Data] = [:]

    init(store: PushBindingStore) {
        self.store = store
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        bodies[dataTask.taskIdentifier, default: Data()].append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let body = bodies.removeValue(forKey: task.taskIdentifier)
        guard let key = task.taskDescription else { return }
        var status = error == nil ? ((task.response as? HTTPURLResponse)?.statusCode ?? 0) : 0
        // Background sessions follow redirects without asking: an answer from
        // anywhere but the address the stamp was sent to settles nothing.
        if let sent = task.originalRequest?.url, task.response?.url != sent {
            status = 0
        }
        store.finishBackground(key: key, status: status, body: body)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        store.backgroundEventsFinished()
    }
}

/// The send a foreground completion belongs to, set once the task exists.
private final class TaskSlot {
    var task: URLSessionDataTask?
}
