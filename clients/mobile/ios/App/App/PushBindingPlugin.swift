import Capacitor
import CryptoKit
import Foundation
import Security
import UIKit

protocol PushBindingTask: AnyObject {
    var taskIdentifier: Int { get }
    func resume()
    func cancel()
}

protocol PushBindingBackgroundTask: PushBindingTask {
    var taskDescription: String? { get set }
    var earliestBeginDate: Date? { get set }
}

extension URLSessionDataTask: PushBindingTask {}
extension URLSessionUploadTask: PushBindingBackgroundTask {}

/// The installation's signing keys: every key stored under its tag, and a new
/// one when there is none. Which of them signs is the store's choice
/// (`PushBindingStore.selectInstallationKey`).
protocol PushBindingKeys {
    /// Every private key under `installationId`'s tag, empty when there is
    /// none. Throws when the store cannot tell.
    func keys(installationId: String) throws -> [SecKey]
    func create(installationId: String) throws -> SecKey
}

#if DEBUG
protocol PushBindingStateBacking {
    func load() throws -> Data?
    func saveAtomically(_ data: Data) throws
}

protocol PushBindingCredentials {
    func readInstallation(account: String) throws -> Data?
    func addInstallation(account: String, value: Data) throws
    func updateInstallation(account: String, value: Data) throws
    func putBearer(_ value: String, account: String) throws
    func readBearer(account: String) -> String?
    func deleteBearer(account: String)
}

protocol PushBindingTransport {
    func foreground(_ request: URLRequest, completion: @escaping (Data?, URLResponse?, Error?) -> Void)
        -> any PushBindingTask
    func background(_ request: URLRequest, file: URL) -> any PushBindingBackgroundTask
    func scheduleForegroundRetry(after delay: TimeInterval, _ retry: @escaping () -> Void)
    func scheduleRefusalRead(after delay: TimeInterval, _ retry: @escaping () -> Void)
}
#endif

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
        CAPPluginMethod(name: "register", returnType: CAPPluginReturnPromise),
    ]

    private var store: PushBindingStore { PushBindingStore.shared }

    override public func load() {
        // Capacitor installs listeners and drains retained events on its
        // bridge queue. Enqueue delivery there so the two cannot interleave.
        let eventQueue = (bridge as? CapacitorBridge)?.dispatchQueue ?? .main
        store.setRegistrationRequired { [weak self] in
            eventQueue.async { [weak self] in
                self?.notifyListeners("registrationRequired", data: [:], retainUntilConsumed: true)
            }
        }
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
        guard let bootId = call.getString("bootId"),
              let commitSeq = Self.exactInt64(call.getValue("commitSeq")),
              let present = call.getBool("present")
        else {
            call.reject("bootId, commitSeq and present are required")
            return
        }
        let userId = call.getString("userId")
        let familyId = call.getString("familyId")
        store.run(call) {
            try $0.transition(
                bootId: bootId, commitSeq: commitSeq, present: present, userId: userId, familyId: familyId)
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
        guard let incarnation = Self.exactInt64(call.getValue("incarnation")),
              let userId = call.getString("userId"),
              let set = Self.severities(call.getArray("set"))
        else {
            call.reject("incarnation, userId and set are required")
            return
        }
        store.run(call) { try $0.edit(incarnation: incarnation, userId: userId, set: set) }
    }

    @objc func register(_ call: CAPPluginCall) {
        guard let incarnation = Self.exactInt64(call.getValue("incarnation")),
              let generation = Self.exactInt64(call.getValue("generation")),
              let bearer = call.getString("bearer"), !bearer.isEmpty else {
            call.reject("incarnation, generation and bearer are required")
            return
        }
        store.register(call, incarnation: incarnation, generation: generation, bearer: bearer)
    }

    static func exactInt64(_ value: Any?) -> Int64? {
        // Capacitor bridges both numbers and booleans as NSNumber.
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let value = number.doubleValue
        // The bridge carries JavaScript numbers, which lose integer precision above 2^53 - 1.
        guard abs(value) <= 9_007_199_254_740_991 else { return nil }
        return Int64(exactly: value)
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

    private struct MissingInstallationItem: Error {}

    struct Answer {
        let outcome: String
        let closedReason: String?
        let incarnation: Int64
        let prefRevision: Int64
        let bindingRevision: Int64
        let installationSecretHash: String?

        init?(_ object: [String: Any]?) {
            guard let object, let outcome = object["outcome"] as? String,
                  let incarnation = (object["incarnation"] as? NSNumber)?.int64Value,
                  let prefRevision = (object["prefRevision"] as? NSNumber)?.int64Value,
                  let bindingRevision = (object["bindingRevision"] as? NSNumber)?.int64Value
            else { return nil }
            if let version = object["v"], (version as? NSNumber)?.intValue != 1 { return nil }
            self.outcome = outcome
            self.closedReason = object["closedReason"] as? String
            self.incarnation = incarnation
            self.prefRevision = prefRevision
            self.bindingRevision = bindingRevision
            self.installationSecretHash = object["installationSecretHash"] as? String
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
        /// The binding's endpoint (signed into the stamp too). Older rows
        /// without one use the current endpoint without a bearer or secret.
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
        // A background response can arrive after the same item was
        // reconfirmed and the process relaunched. Neither its hash nor
        // the revision of the journal row distinguishes those confirmations.
        var confirmationId: UUID?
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
        let installationId: String
        let incarnation: Int64
        let userId: String
        let prefSeq: Int64
        let secretHash: String
        /// SHA-256 of the SPKI this register named: the key authn enrolled
        /// once it applies the register.
        let keyHash: Data
    }

    private enum Verdict { case done, retry, keep, needsRegistration, staleRefusal, unreadableRefusal }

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
    private var registrationListener: (() -> Void)?
    private var registrationRequested = false
    private var legacyDev = false
    // An ambiguous response holds this process's retries until registration.
    private var registrationReady = true
    private var heldOldIssuerRemoves: Set<String> = []
    /// The authn that answered 404 on the preference route this launch.
    private var prefsStoppedOrigin: String?
    /// Whether this boot's first credential commit (the startup read) has
    /// applied. Until it has, the persisted login may already be signed out,
    /// so no new preference work is started for it.
    private var startupConfirmed = false
    /// The unacknowledged edit found at boot, which the startup commit may confirm.
    private var startupEdit: (incarnation: Int64, prefSeq: Int64)?
    private var inFlight: [String: any PushBindingTask] = [:]
    // Authenticated sends share the current background step. Advance
    // locally even when durable handoff fails. A timer belongs to one send.
    private struct ForegroundAttempt {
        let taskIdentifier: Int
        let step: Int
    }
    private var authenticatedAttempts: [String: ForegroundAttempt] = [:]
    /// Foreground sends the background-task expiry moved to the background session.
    private var handedOff: Set<Int> = []
    /// True from willResignActive until the edge's sends have started.
    private var leaving = false
    private var backgrounded = false
    /// Authenticated sends a background-session wake started; iOS is told the
    /// wake's work is done only once they have settled.
    private let wakeWork = DispatchGroup()
    private let keys: any PushBindingKeys

    #if DEBUG
    private var testState: (any PushBindingStateBacking)?
    private var testCredentials: (any PushBindingCredentials)?
    private var testOrigin: (() throws -> String)?
    private var testTransport: (any PushBindingTransport)?
    private let testUploadDirectory = FileManager.default.temporaryDirectory
        .appendingPathComponent("push-binding-tests-\(UUID().uuidString)", isDirectory: true)

    init(testState: any PushBindingStateBacking, testCredentials: any PushBindingCredentials,
         testKeys: any PushBindingKeys, testOrigin: @escaping () throws -> String,
         testTransport: any PushBindingTransport) {
        self.testState = testState
        self.testCredentials = testCredentials
        self.keys = testKeys
        self.testOrigin = testOrigin
        self.testTransport = testTransport
    }
    #endif

    private init() {
        keys = KeychainPushBindingKeys()
    }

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

    private func foregroundTask(_ request: URLRequest, completion: @escaping (Data?, URLResponse?, Error?) -> Void)
        -> any PushBindingTask
    {
        #if DEBUG
        if let testTransport { return testTransport.foreground(request, completion: completion) }
        #endif
        return foregroundSession.dataTask(with: request, completionHandler: completion)
    }

    private func backgroundTask(_ request: URLRequest, file: URL) -> any PushBindingBackgroundTask {
        #if DEBUG
        if let testTransport { return testTransport.background(request, file: file) }
        #endif
        return backgroundSession.uploadTask(with: request, fromFile: file)
    }

    // MARK: Plugin calls

    func setRegistrationRequired(_ listener: @escaping () -> Void) {
        queue.async {
            self.registrationListener = listener
            if self.registrationRequested { self.requestRegistration() }
        }
    }

    private func requestRegistration() {
        guard let listener = registrationListener else {
            // A cold background completion can precede plugin load.
            registrationRequested = true
            return
        }
        registrationRequested = false
        listener()
    }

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
        let compiled = try resolvedOrigin()
        var isLocalDev = false
        #if DEBUG
        if let components = URLComponents(string: origin), components.scheme == "http",
           let host = components.host, !host.isEmpty,
           components.user == nil, components.password == nil, components.query == nil,
           components.fragment == nil, components.path.isEmpty || components.path == "/" {
            isLocalDev = true
        }
        #endif
        guard origin == compiled || isLocalDev else { throw BindingError(message: "origin is invalid") }
        legacyDev = isLocalDev
        pendingRegisters.removeAll()
        if isLocalDev {
            var state = try self.state()
            state.origin = origin
            try save(state)
            bootId = nil
            pendingTransition = nil
            startupConfirmed = false
            flushLocked(edge: false)
            return ["bootId": UUID().uuidString, "mode": "legacy-dev"]
        }
        var state = try self.state()
        state.origin = origin
        state.platform = platform
        state.environment = environment
        try resetAttempts(&state)
        _ = try installationKey(state)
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
        return ["bootId": id, "mode": "native"]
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
    private func handOff(_ key: String, attempt: Int, expectedHash: String? = nil) {
        guard backgrounded, let state = loadedState, stillPending(key, state) else { return }
        if scheduleBackground(key: key, expectedHash: expectedHash) != .failed { return }
        guard attempt + 1 < Self.maxAttempts else { return }
        queue.asyncAfter(deadline: .now() + Self.firstRetryDelay * pow(2, Double(attempt))) { [weak self] in
            self?.handOff(key, attempt: attempt + 1, expectedHash: expectedHash)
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

    private func stampRegister(incarnation: Int64, generation: Int64) throws -> [String: Any]? {
        var state = try self.state()
        guard pendingTransition == nil, var active = state.active, atEndpoint(state, active),
              active.incarnation == incarnation, state.tokenGeneration == generation,
              let token = state.token
        else {
            return ["request": NSNull()]
        }
        let prefs = state.users[active.userId] ?? UserPrefs(set: [], prefSeq: 0, dirty: false)
        let item = try installationItem(create: true)
        let secretHash = Self.hash(item.secret)
        state.seq += 1
        active.mayHaveRegistered = true
        state.active = active
        let signed = try sign(
            [
                "kind": "register",
                "installationSecretHash": secretHash,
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
                requestId: requestId, origin: active.origin, installationId: state.installationId,
                incarnation: active.incarnation, userId: active.userId,
                prefSeq: prefs.prefSeq, secretHash: secretHash, keyHash: Data(SHA256.hash(data: signed.spki))))
        if pendingRegisters.count > 32 { pendingRegisters.removeFirst(pendingRegisters.count - 32) }
        let binding = Self.envelope(stamp: signed.stamp, signature: signed.signature, spki: signed.spki)
        let request: [String: Any] = [
            "requestId": requestId,
            "token": token,
            "mutedSeverities": prefs.set,
            "binding": binding,
        ]
        return ["request": request]
    }

    /// A register is stamped and sent from native. The response can confirm only
    /// the current secure item and the hash carried by this exact request.
    func register(_ call: CAPPluginCall, incarnation: Int64, generation: Int64, bearer: String) {
        register(incarnation: incarnation, generation: generation, bearer: bearer) { result in
            switch result {
            case .success(let value): call.resolve(value)
            case .failure(let error): call.reject(error.message)
            }
        }
    }

    private func register(incarnation: Int64, generation: Int64, bearer: String,
                          completion: @escaping (Result<[String: Any], BindingError>) -> Void) {
        queue.async {
            do {
                guard !self.legacyDev, let stamped = try self.stampRegister(incarnation: incarnation, generation: generation),
                      let sent = stamped["request"] as? [String: Any],
                      let requestId = sent["requestId"] as? String,
                      let token = sent["token"] as? String,
                      let muted = sent["mutedSeverities"] as? [String],
                      let binding = sent["binding"] as? [String: Any],
                      let state = self.loadedState, let origin = state.origin else {
                    completion(.success(["request": NSNull(), "result": NSNull(), "confirmed": false,
                                         "reopen": false, "incarnation": NSNull()]))
                    return
                }
                let body: [String: Any] = ["token": token, "platform": state.platform,
                    "environment": state.environment, "mutedSeverities": muted, "binding": binding]
                let prepared = try self.post(origin: origin, path: "api/v3/user/push-tokens", body: body, bearer: bearer)
                self.foregroundTask(prepared.request) { data, response, error in
                    let status = error == nil ? ((response as? HTTPURLResponse)?.statusCode ?? 0) : 0
                    self.queue.async {
                        do {
                            let answer = Self.answer(data)
                            var confirmed = false
                            var ack: [String: Any] = ["reopen": false, "incarnation": NSNull()]
                            if let index = self.pendingRegisters.firstIndex(where: { $0.requestId == requestId }) {
                                let pending = self.pendingRegisters.remove(at: index)
                                var currentState = try self.state()
                                let sameIdentity = self.pendingTransition == nil && !self.legacyDev &&
                                    currentState.installationId == pending.installationId &&
                                    currentState.origin == pending.origin &&
                                    currentState.active?.origin == pending.origin &&
                                    currentState.active?.incarnation == pending.incarnation &&
                                    currentState.tokenGeneration == generation && currentState.token == token
                                if (200..<300).contains(status), let answer,
                                   ["applied", "replay"].contains(answer.outcome),
                                   answer.incarnation == pending.incarnation,
                                   answer.installationSecretHash == pending.secretHash, sameIdentity {
                                    var item = try self.installationItem(create: false)
                                    if Self.hash(item.secret) == pending.secretHash {
                                        // Persist the fence before making the item usable. A failed
                                        // save leaves the old item untouched. A failed Keychain write
                                        // leaves a candidate, never a newly confirmed item with an old
                                        // fence. Only a complete acknowledgement reopens this queue.
                                        self.registrationReady = false
                                        currentState.confirmationId = UUID()
                                        try self.save(currentState)
                                        self.keepEnrolledKey(pending.keyHash, state: currentState)
                                        if !item.confirmed {
                                            item.confirmed = true
                                            try self.updateInstallationItem(item)
                                        }
                                        confirmed = true
                                    }
                                }
                                // An answer for a lost item cannot reopen its replacement.
                                let currentMatches = (try? self.installationItem(create: false))
                                    .map { Self.hash($0.secret) == pending.secretHash } ?? false
                                if confirmed || ((200..<300).contains(status) && sameIdentity && currentMatches &&
                                    answer?.outcome == "closed") {
                                    ack = try self.ackRegister(pending, status: status, answer: answer) ?? ack
                                }
                                if confirmed {
                                    self.registrationRequested = false
                                    self.registrationReady = true
                                    self.flushLocked(edge: self.backgrounded)
                                    self.flushLocked(edge: true, viaBackground: true)
                                }
                            }
                            // The web layer's own reading of a status (`postPushTokens`).
                            let kind: String = (200..<300).contains(status) ? "ok" :
                                (status == 401 || status == 403 ? "unauthorized" :
                                    (status == 400 ? "rejected" : "network-error"))
                            var result: [String: Any] = ["kind": kind]
                            if kind == "ok", let answer {
                                result["answer"] = ["outcome": answer.outcome,
                                    "closedReason": answer.closedReason as Any? ?? NSNull(),
                                    "incarnation": answer.incarnation, "bindingRevision": answer.bindingRevision,
                                    "prefRevision": answer.prefRevision]
                            }
                            completion(.success(["request": ["token": token, "mutedSeverities": muted],
                                "result": result, "confirmed": confirmed, "reopen": ack["reopen"] ?? false,
                                "incarnation": ack["incarnation"] ?? NSNull()]))
                        } catch { completion(.failure(BindingError(message: "recording push registration failed"))) }
                    }
                }.resume()
            } catch { completion(.failure(BindingError(message: "preparing push registration failed"))) }
        }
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

    fileprivate struct BackgroundAttempt {
        let key: String
        let secretHash: String
        let installationId: String
        let requestURL: String
        let confirmationId: UUID?
    }

    fileprivate func finishBackground(_ sent: BackgroundAttempt, status: Int, body: Data?) {
        queue.async { self.settleBackground(sent, status: status, body: body, attempt: 0) }
    }

    fileprivate func unidentifiedBackgroundAttempt() {
        queue.async { self.requestRegistration() }
    }

    private func requireAuthenticatedRegistration(resetCurrentItem: Bool) {
        registrationReady = false
        if resetCurrentItem { pendingRegisters.removeAll() }
        if resetCurrentItem, var item = try? installationItem(create: false), item.confirmed {
            item.confirmed = false
            // A failed update leaves this process's retries held.
            try? updateInstallationItem(item)
        }
        requestRegistration()
    }

    /// Settles a background-session answer. A journal that can't be read now
    /// (the first read of a cold wake, say) is read again a few times while
    /// the wake is held: the upload is over, so nothing else retries it.
    /// Called on `queue`.
    private func settleBackground(_ sent: BackgroundAttempt, status: Int, body: Data?, attempt: Int) {
        if attempt < Self.wakeRetries, (try? state()) == nil {
            wakeWork.enter()
            queue.asyncAfter(deadline: .now() + Self.wakeRetryDelay * pow(2, Double(attempt))) {
                self.settleBackground(sent, status: status, body: body, attempt: attempt + 1)
                self.wakeWork.leave()
            }
            return
        }
        // Not recorded: the committed state still holds the request.
        let key = sent.key
        let verdict = (try? settle(key: key, status: status, answer: Self.answer(body), sentWithBearer: false,
                                   secretHash: sent.secretHash, installationId: sent.installationId,
                                   confirmationId: sent.confirmationId, requestURL: sent.requestURL)) ?? .retry
        if verdict == .unreadableRefusal {
            retryRefusalRead(sent, attempt: attempt, background: true)
            return
        }
        finishBackgroundSettlement(sent, status: status, verdict: verdict, rechecked: false)
    }

    private func currentRefusalRow(_ sent: BackgroundAttempt) -> JournaledRemove? {
        guard registrationReady, !legacyDev, let state = loadedState,
              state.installationId == sent.installationId, state.confirmationId == sent.confirmationId,
              let origin = try? resolvedOrigin(), state.origin == origin,
              sent.requestURL == origin + "/api/v3/user/push-tokens/remove",
              let row = state.removes.first(where: { "remove:\($0.requestId)" == sent.key }),
              row.origin == origin, Self.signedRemoveMatches(row, state: state, issuer: origin)
        else { return nil }
        return row
    }

    /// The upload has finished. Retry only the item observation, within the
    /// same wake as the journal read. The original refusal loses authority
    /// if another registration confirms, even with the same item.
    private func retryRefusalRead(_ sent: BackgroundAttempt, attempt: Int, background: Bool) {
        guard attempt < Self.wakeRetries else {
            guard let row = currentRefusalRow(sent) else { return }
            requestRegistration()
            // A signed-out phone may never register again. The bearer
            // reserved for this remove can still finish it in this wake.
            if background, row.bearerAccount != nil, row.attempts < Self.maxAttempts,
               (authenticatedAttempts[sent.key]?.step ?? 0) < Self.maxAttempts {
                finishBackgroundSettlement(sent, status: 403, verdict: .needsRegistration, rechecked: true)
            }
            return
        }
        let delay = Self.wakeRetryDelay * pow(2, Double(attempt))
        wakeWork.enter()
        let retry = { [self] in
            defer { wakeWork.leave() }
            guard currentRefusalRow(sent) != nil,
                  let verdict = try? settle(key: sent.key, status: 403, answer: nil, sentWithBearer: false,
                                            secretHash: sent.secretHash, installationId: sent.installationId,
                                            confirmationId: sent.confirmationId, requestURL: sent.requestURL,
                                            recheckingRefusal: true) else { return }
            if verdict == .unreadableRefusal {
                retryRefusalRead(sent, attempt: attempt + 1, background: background)
            } else if background {
                finishBackgroundSettlement(sent, status: 403, verdict: verdict, rechecked: true)
            } else if verdict == .retry {
                _ = scheduleBackground(key: sent.key, expectedHash: Self.presentedHash(sent.secretHash))
            }
        }
        #if DEBUG
        if let testTransport {
            testTransport.scheduleRefusalRead(after: delay) { [queue] in queue.async(execute: retry) }
            return
        }
        #endif
        queue.asyncAfter(deadline: .now() + delay, execute: retry)
    }

    private func finishBackgroundSettlement(_ sent: BackgroundAttempt, status: Int, verdict: Verdict, rechecked: Bool) {
        if verdict == .staleRefusal || verdict == .done { return }
        let key = sent.key
        if let bearerRequest = authenticatedRequest(key: key) {
            // iOS gave the app runnable time. Keep the wake open for the
            // authenticated cleanup, even when bearerless work must wait.
            wakeWork.enter()
            sendForeground(key: key, request: bearerRequest, sentWithBearer: true) {
                self.wakeWork.leave()
            }
            if verdict == .needsRegistration { return }
        } else if verdict != .retry {
            return
        }
        if rechecked {
            // The quick retries were for classification. A newly eligible
            // copy gets one handoff, never another loop in the same wake.
            _ = scheduleBackground(key: key, expectedHash: Self.presentedHash(sent.secretHash))
        } else {
            let expectedHash = Self.isTransient(status) && key.hasPrefix("remove:")
                ? Self.presentedHash(sent.secretHash) : nil
            retryHandOff(key, expectedHash: expectedHash)
        }
    }

    /// A failed handoff gets a few quick tries while the app can run.
    /// A background relaunch waits for them before completing. Then
    /// `handOff` backs off while the app stays in the background. The
    /// journal keeps the work for the next edge, activation or launch if iOS
    /// suspends the app first. Called on `queue`.
    private func retryHandOff(_ key: String, expectedHash: String?) {
        if scheduleBackground(key: key, expectedHash: expectedHash) != .failed { return }
        guard let state = loadedState, stillPending(key, state), attemptsLeft(key, state) else { return }
        wakeWork.enter()
        retryHandOffInWake(key, attempt: 0, expectedHash: expectedHash)
    }

    /// One quick retry of `key`'s handoff, holding the wake until it is done.
    private func retryHandOffInWake(_ key: String, attempt: Int, expectedHash: String?) {
        queue.asyncAfter(deadline: .now() + Self.wakeRetryDelay * pow(2, Double(attempt))) { [weak self] in
            guard let self else { return }
            guard let state = self.loadedState, self.stillPending(key, state), self.attemptsLeft(key, state),
                  self.scheduleBackground(key: key, expectedHash: expectedHash) == .failed
            else {
                self.wakeWork.leave()
                return
            }
            if attempt + 1 < Self.wakeRetries {
                self.retryHandOffInWake(key, attempt: attempt + 1, expectedHash: expectedHash)
            } else {
                self.wakeWork.leave()
                self.handOff(key, attempt: 1, expectedHash: expectedHash)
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
    private func authenticatedRequest(key: String) -> PreparedRequest? {
        guard inFlight[key] == nil, let state = loadedState,
              let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
              let bearer = keptBearer(remove)
        else { return nil }
        return try? removeRequest(remove, bearer: bearer, state: state)
    }

    // MARK: Lifecycle

    private func resetAttempts(_ state: inout State) throws {
        state.prefsAttempts = 0
        for index in state.removes.indices { state.removes[index].attempts = 0 }
        try save(state)
        // Only an authenticated copy still running counts in the new
        // interval. A later bearerless copy can occupy the same row.
        authenticatedAttempts = authenticatedAttempts
            .filter { inFlight[$0.key]?.taskIdentifier == $0.value.taskIdentifier }
            .mapValues { ForegroundAttempt(taskIdentifier: $0.taskIdentifier, step: 1) }
    }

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
                        try? self.resetAttempts(&state)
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
        #if DEBUG
        if testTransport != nil { return }
        #endif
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
                if scheduleBackground(key: key) == .scheduled {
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
        guard let state = loadedState else { return }
        for remove in state.removes {
            let key = "remove:\(remove.requestId)"
            if viaBackground {
                // Uncovered: a durable copy even beside a running foreground
                // copy, which suspension may stall. The attempts
                // `scheduleBackground` counts bound the duplicates; a failed
                // handoff is retried while the app stays runnable.
                if scheduleBackground(key: key) == .failed { handOff(key, attempt: 1) }
                continue
            }
            guard inFlight[key] == nil else { continue }
            let bearer = keptBearer(remove)
            guard let request = try? removeRequest(remove, bearer: bearer, state: state) else { continue }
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
        if viaBackground { return scheduleBackground(key: key) == .scheduled }
        if inFlight[key] != nil { return true }
        guard let request = try? prefsRequest(cached, origin: origin) else { return false }
        sendForeground(key: key, request: request, sentWithBearer: false)
        return true
    }

    /// Sends `request` on the foreground session; `settled` runs on `queue`
    /// once its answer is recorded, or once the expiry handed it off.
    private func sendForeground(
        key: String, request prepared: PreparedRequest, sentWithBearer: Bool,
        retryStep: Int = 1, settled: (() -> Void)? = nil
    ) {
        var authenticatedStep: Int?
        if sentWithBearer {
            guard let row = loadedState?.removes.first(where: { "remove:\($0.requestId)" == key }),
                  row.bearerAccount != nil else {
                settled?()
                return
            }
            let next = max(retryStep, row.attempts, (authenticatedAttempts[key]?.step ?? 0) + 1)
            guard row.attempts < Self.maxAttempts, next <= Self.maxAttempts else {
                settled?()
                return
            }
            authenticatedStep = next
        }
        let request = prepared.request
        let secretHash = attemptMarker(prepared, key: key)
        let installationId = loadedState?.installationId
        let confirmationId = loadedState?.confirmationId
        let slot = TaskSlot()
        let dataTask = foregroundTask(request) { [weak self] data, response, error in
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
                    key: key, status: status, answer: Self.answer(data), sentWithBearer: sentWithBearer,
                    secretHash: secretHash, installationId: installationId, confirmationId: confirmationId,
                    requestURL: request.url?.absoluteString)) ?? .retry
                if verdict == .unreadableRefusal, let secretHash, let installationId,
                   let requestURL = request.url?.absoluteString {
                    let sent = BackgroundAttempt(key: key, secretHash: secretHash, installationId: installationId,
                                                 requestURL: requestURL, confirmationId: confirmationId)
                    self.retryRefusalRead(sent, attempt: 0, background: false)
                } else if verdict == .retry {
                    if !sentWithBearer, key.hasPrefix("remove:"), Self.isTransient(status) {
                        // The same temporary read failure can outlast settlement.
                        // Retry the handoff even if the app stays in front.
                        self.retryHandOff(key, expectedHash: Self.presentedHash(secretHash))
                    } else if self.scheduleBackground(key: key) == .failed, self.backgrounded {
                        self.handOff(key, attempt: 1)
                    }
                    // Retry the authenticated copy on this no-redirect
                    // session while the app is up, until its attempts are spent.
                    if sentWithBearer { self.retryForeground(key: key) }
                }
                DispatchQueue.main.async { self.refreshTask() }
            }
        }
        slot.task = dataTask
        if let authenticatedStep {
            authenticatedAttempts[key] = ForegroundAttempt(taskIdentifier: dataTask.taskIdentifier, step: authenticatedStep)
        }
        inFlight[key] = dataTask
        dataTask.resume()
        DispatchQueue.main.async { self.refreshTask() }
    }

    private func retryForeground(key: String) {
        guard let sent = authenticatedAttempts[key],
              let pending = loadedState?.removes.first(where: { "remove:\($0.requestId)" == key }),
              pending.bearerAccount != nil else { return }
        let used = max(sent.step, pending.attempts)
        guard used < Self.maxAttempts else { return }
        let delay = Self.firstRetryDelay * pow(2, Double(used - 1))
        let retry = { [weak self] in
            guard let self, !self.backgrounded, self.inFlight[key] == nil,
                  self.authenticatedAttempts[key]?.taskIdentifier == sent.taskIdentifier,
                  let state = self.loadedState,
                  let row = state.removes.first(where: { "remove:\($0.requestId)" == key }),
                  row.attempts < Self.maxAttempts else { return }
            // Another background handoff may have advanced the backoff.
            if row.attempts > used {
                self.retryForeground(key: key)
                return
            }
            guard let request = self.authenticatedRequest(key: key) else { return }
            self.sendForeground(key: key, request: request, sentWithBearer: true, retryStep: used + 1)
        }
        #if DEBUG
        if let testTransport {
            testTransport.scheduleForegroundRetry(after: delay) { [queue] in queue.async(execute: retry) }
            return
        }
        #endif
        queue.asyncAfter(deadline: .now() + delay, execute: retry)
    }

    private enum Handoff { case scheduled, parked, failed }

    /// A failed handoff can be retried. A changed item parks the row for
    /// another edge, even if the settlement read failed. Called on `queue`.
    private func scheduleBackground(key: String, expectedHash: String? = nil) -> Handoff {
        guard var state = loadedState, let origin = state.origin else { return .failed }
        let request: URLRequest
        let attempt: Int
        let secretHash: String
        if key.hasPrefix("remove:") {
            let requestId = String(key.dropFirst("remove:".count))
            guard let index = state.removes.firstIndex(where: { $0.requestId == requestId }),
                  state.removes[index].attempts < Self.maxAttempts,
                  let built = try? removeRequest(state.removes[index], bearer: nil, state: state),
                  let marker = attemptMarker(built, key: key)
            else { return .failed }
            if let expectedHash, Self.presentedHash(marker) != expectedHash {
                // Building a candidate request already asks for registration.
                if !marker.hasPrefix("candidate-") { requestRegistration() }
                return .parked
            }
            secretHash = marker
            attempt = state.removes[index].attempts
            state.removes[index].attempts += 1
            request = built.request
        } else {
            // The same eligibility as the edge: never while a credential
            // change is unrecorded, or once the edit is acknowledged.
            guard prefsDue(state) != nil, let cached = state.prefs,
                  key == "prefs:\(cached.incarnation):\(cached.prefSeq)",
                  state.prefsAttempts < Self.maxAttempts,
                  let built = try? prefsRequest(cached, origin: origin),
                  let marker = attemptMarker(built, key: key)
            else { return .failed }
            secretHash = marker
            attempt = state.prefsAttempts
            state.prefsAttempts += 1
            request = built.request
        }
        guard let body = request.httpBody else { return .failed }
        let directory = uploadDirectory()
        let file = directory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try body.write(to: file, options: .atomic)
        } catch {
            return .failed
        }
        // The attempt counts once the body is ready to hand off.
        guard (try? save(state)) != nil else {
            try? FileManager.default.removeItem(at: file)
            return .failed
        }
        var upload = request
        upload.httpBody = nil
        let task = backgroundTask(upload, file: file)
        // A background session copies the body when the task is created.
        try? FileManager.default.removeItem(at: file)
        if key.hasPrefix("remove:"), let confirmationId = state.confirmationId {
            task.taskDescription = "v3|\(key)|\(secretHash)|\(state.installationId)|\(confirmationId.uuidString)"
        } else {
            task.taskDescription = "v2|\(key)|\(secretHash)|\(state.installationId)"
        }
        task.earliestBeginDate = Date().addingTimeInterval(Self.firstRetryDelay * pow(2, Double(attempt)))
        task.resume()
        return .scheduled
    }

    private func uploadDirectory() -> URL {
        #if DEBUG
        if testTransport != nil { return testUploadDirectory }
        #endif
        return FileManager.default.temporaryDirectory.appendingPathComponent("push-binding", isDirectory: true)
    }

    /// Bodies an interrupted launch wrote but never handed off.
    private func removeStaleUploads() {
        let directory = uploadDirectory()
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        else { return }
        for file in files { try? FileManager.default.removeItem(at: file) }
    }

    private struct PreparedRequest {
        let request: URLRequest
        let presentsCandidate: Bool
    }

    private func removeRequest(_ remove: JournaledRemove, bearer: String?, state: State) throws
        -> PreparedRequest
    {
        if bearer == nil, heldOldIssuerRemoves.contains(remove.requestId) {
            throw BindingError(message: "push registration is required")
        }
        guard let issuer = remove.origin ?? state.origin,
              remove.origin != nil || (issuer == state.origin && bearer == nil),
              Self.signedRemoveMatches(remove, state: state, issuer: issuer),
              let bytes = Self.base64urlDecoded(remove.stamp) else {
            throw BindingError(message: "push binding target is invalid")
        }
        // The journaled stamp is signed again now, by the key every write
        // uses, not with the signature saved at the close: authn tells writes
        // apart by the stamp's bytes alone.
        let signed = try signature(for: bytes, state: state)
        let binding = Self.envelope(stamp: remove.stamp, signature: signed.signature, spki: signed.spki)
        let body: [String: Any] = ["token": remove.cleanupToken ?? "", "binding": binding]
        return try post(
            origin: issuer, path: "api/v3/user/push-tokens/remove", body: body, bearer: bearer,
            includeSecret: bearer == nil && remove.origin != nil && issuer == state.origin,
            allowMissingItem: bearer == nil,
            scopedBearer: bearer != nil && remove.origin != nil && remove.bearerAccount != nil)
    }

    /// The bearer kept for `remove`, read only for a row that names the authn
    /// it goes to: a credential reaches only the origin that issued it.
    private func keptBearer(_ remove: JournaledRemove) -> String? {
        guard remove.origin != nil, let account = remove.bearerAccount else { return nil }
        return secret(account: account)
    }

    private func prefsRequest(_ cached: CachedPrefs, origin: String) throws -> PreparedRequest {
        let binding = Self.envelope(stamp: cached.stamp, signature: cached.signature, spki: nil)
        return try post(
            origin: origin, path: "api/v3/user/push-tokens/preferences", body: ["binding": binding], bearer: nil,
            includeSecret: true)
    }

    private func post(origin: String, path: String, body: [String: Any], bearer: String?,
                      includeSecret: Bool = false, allowMissingItem: Bool = false,
                      scopedBearer: Bool = false) throws -> PreparedRequest {
        let allowed = ["api/v3/user/push-tokens", "api/v3/user/push-tokens/remove",
                       "api/v3/user/push-tokens/preferences"]
        guard allowed.contains(path) else {
            throw BindingError(message: "push binding target is invalid")
        }
        let compiled = try resolvedOrigin()
        let authenticatedRemove = scopedBearer && bearer != nil && path == "api/v3/user/push-tokens/remove"
        let oldScopedBearer = authenticatedRemove &&
            (origin != compiled || origin != loadedState?.origin || legacyDev) &&
            path == "api/v3/user/push-tokens/remove"
        let oldHeaderless = allowMissingItem && bearer == nil && path == "api/v3/user/push-tokens/remove" &&
            (origin != compiled || origin != loadedState?.origin)
        if path != "api/v3/user/push-tokens", !registrationReady && !authenticatedRemove && !oldHeaderless {
            requestRegistration()
            throw BindingError(message: "push registration is required")
        }
        var item: InstallationItem?
        if path != "api/v3/user/push-tokens", !authenticatedRemove {
            let foreignLegacy = allowMissingItem && bearer == nil && path == "api/v3/user/push-tokens/remove" &&
                (legacyDev || origin != compiled || origin != loadedState?.origin)
            if foreignLegacy {
                item = nil
            } else {
                do {
                    let current = try installationItem(create: false)
                    // A bearerless remove for this authn presents the current
                    // item before a register confirms it, rather than wait
                    // for a register a signed-out phone never sends: authn
                    // closes with a candidate it holds, and refuses one it
                    // does not without writing. Preference writes wait.
                    let candidate = includeSecret && bearer == nil && path == "api/v3/user/push-tokens/remove" &&
                        !legacyDev && origin == compiled && origin == loadedState?.origin
                    guard current.confirmed || candidate else {
                        throw BindingError(message: "push registration is required")
                    }
                    if !current.confirmed { requestRegistration() }
                    item = current
                } catch is MissingInstallationItem where allowMissingItem && bearer == nil &&
                    path == "api/v3/user/push-tokens/remove" {
                    item = nil
                } catch {
                    requestRegistration()
                    throw BindingError(message: "push registration is required")
                }
            }
        }
        let noSecretRemove = path == "api/v3/user/push-tokens/remove" && bearer == nil &&
            (!includeSecret || item == nil)
        if noSecretRemove || oldScopedBearer {
            guard Self.legacyRemoveURL(origin) != nil else {
                throw BindingError(message: "push binding target is invalid")
            }
        } else {
            guard !legacyDev, origin == compiled else {
                throw BindingError(message: "push binding target is invalid")
            }
        }
        let base = origin.hasSuffix("/") ? origin : origin + "/"
        guard let url = URL(string: path, relativeTo: URL(string: base))?.absoluteURL else {
            throw BindingError(message: "origin is invalid")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if includeSecret, let item {
            request.setValue(Self.base64url(item.secret), forHTTPHeaderField: "x-push-installation-secret")
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.withoutEscapingSlashes])
        // Classify the exact item that supplied the header. A second
        // Keychain read could fail and mislabel a candidate as confirmed.
        return PreparedRequest(request: request, presentsCandidate: includeSecret && item?.confirmed == false)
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

    private static func isTransient(_ status: Int) -> Bool {
        status == 0 || status == 408 || status == 429 || status >= 500
    }

    /// What one answer to `key` settles. Called on `queue`.
    private func settle(key: String, status: Int, answer: Answer?, sentWithBearer: Bool,
                        secretHash: String?, installationId: String?, confirmationId: UUID?,
                        requestURL: String?, recheckingRefusal: Bool = false) throws -> Verdict {
        var state = try self.state()
        // An old installation's answer cannot alter the current installation.
        guard installationId == state.installationId else {
            requestRegistration()
            return .keep
        }
        let oldIssuerAttempt: Bool
        if key.hasPrefix("remove:"), let compiled = try? resolvedOrigin(),
           let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
           let issuer = remove.origin, (issuer != compiled || issuer != state.origin || legacyDev),
           Self.legacyRemoveURL(issuer)?.absoluteString == requestURL,
           Self.signedRemoveMatches(remove, state: state, issuer: issuer) {
            oldIssuerAttempt = true
        } else {
            oldIssuerAttempt = false
        }
        let scopedAuthenticatedAttempt: Bool
        if sentWithBearer, key.hasPrefix("remove:"),
           let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
           let issuer = remove.origin, remove.bearerAccount != nil,
           Self.signedRemoveMatches(remove, state: state, issuer: issuer),
           Self.legacyRemoveURL(issuer)?.absoluteString == requestURL {
            scopedAuthenticatedAttempt = true
        } else {
            scopedAuthenticatedAttempt = false
        }
        if sentWithBearer && !scopedAuthenticatedAttempt { return .keep }
        let settlingRemove = key.hasPrefix("remove:") && (200..<300).contains(status) &&
            (answer?.outcome == "applied" || answer?.outcome == "replay" || answer?.outcome == "superseded")
        let transient = Self.isTransient(status)
        // Classify a single observation. A read failure between the candidate
        // check and the hash check must not change a retry into a refusal.
        var attemptItem: InstallationItem?
        var unreadableRefusal = false
        if !oldIssuerAttempt, let secretHash {
            do {
                attemptItem = try installationItem(create: false)
            } catch is MissingInstallationItem {
                attemptItem = nil
            } catch {
                if registrationReady && !sentWithBearer && key.hasPrefix("remove:") &&
                    !secretHash.hasPrefix("legacy-") {
                    if transient { return .retry }
                    unreadableRefusal = status == 403
                }
            }
        }
        let itemMatchesAttempt: Bool
        if let secretHash, let item = attemptItem {
            let currentHash = Self.hash(item.secret)
            itemMatchesAttempt = secretHash == currentHash || secretHash == "legacy-" + currentHash ||
                secretHash == "candidate-" + currentHash
        } else {
            itemMatchesAttempt = false
        }
        // A bearerless remove for this authn that presented the current item
        // before any register confirmed it (its marker says so, see
        // `attemptMarker`). authn refusing it says nothing of a confirmed
        // secret, even once a register has confirmed that same item since.
        let candidateAttempt: Bool
        if key.hasPrefix("remove:"), !sentWithBearer, !oldIssuerAttempt, !legacyDev, let secretHash,
           let compiled = try? resolvedOrigin(), requestURL == compiled + "/api/v3/user/push-tokens/remove",
           let item = attemptItem, secretHash == "candidate-" + Self.hash(item.secret) {
            candidateAttempt = true
        } else {
            candidateAttempt = false
        }
        // authn refuses the kept bearer, and the bearerless signed remove can
        // present this installation's secret now: the bearer is released, as
        // on 401. Without such a secret the bearer stays.
        let releasesRefusedBearer: Bool
        if sentWithBearer, scopedAuthenticatedAttempt, status == 403, registrationReady, !legacyDev,
           let compiled = try? resolvedOrigin(), state.origin == compiled,
           state.removes.first(where: { "remove:\($0.requestId)" == key })?.origin == compiled,
           (try? installationItem(create: false)) != nil {
            releasesRefusedBearer = true
        } else {
            releasesRefusedBearer = false
        }
        if status == 403 {
            if key.hasPrefix("remove:") {
                guard let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
                      let issuer = remove.origin ?? state.origin,
                      Self.signedRemoveMatches(remove, state: state, issuer: issuer),
                      Self.legacyRemoveURL(issuer)?.absoluteString == requestURL else {
                    requestRegistration()
                    return .keep
                }
            } else {
                guard let cached = state.prefs,
                      key == "prefs:\(cached.incarnation):\(cached.prefSeq)",
                      let compiled = try? resolvedOrigin(),
                      requestURL == compiled + "/api/v3/user/push-tokens/preferences" else {
                    requestRegistration()
                    return .keep
                }
            }
            #if DEBUG
            if legacyDev || URL(string: requestURL ?? "")?.scheme == "http" {
                requestRegistration()
                return .keep
            }
            #endif
            if key.hasPrefix("remove:"), let compiled = try? resolvedOrigin(),
               let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
               let issuer = remove.origin, (issuer != compiled || issuer != state.origin),
               Self.legacyRemoveURL(issuer)?.absoluteString == requestURL {
                heldOldIssuerRemoves.insert(remove.requestId)
                return .keep
            }
            if key.hasPrefix("remove:"), let compiled = try? resolvedOrigin(),
               let requestURL, requestURL != compiled + "/api/v3/user/push-tokens/remove" {
                return .keep
            }
            // A v2 task and a pre-upgrade state both have no identifier.
            // Once a register confirms, only a refusal of that confirmation
            // can close its gate. Successes still settle the original row.
            if key.hasPrefix("remove:"), !sentWithBearer, let current = state.confirmationId,
               confirmationId != current {
                // Confirmation flushes the journal on both sessions. Leave
                // the row eligible without queuing yet another copy here.
                return .staleRefusal
            }
            if unreadableRefusal { return .unreadableRefusal }
            if recheckingRefusal && (!itemMatchesAttempt || !(candidateAttempt || attemptItem?.confirmed == true)) {
                return .staleRefusal
            }
        }
        guard registrationReady || oldIssuerAttempt || scopedAuthenticatedAttempt || settlingRemove else {
            if status == 403 && !candidateAttempt { requireAuthenticatedRegistration(resetCurrentItem: itemMatchesAttempt) }
            else { requestRegistration() }
            return .needsRegistration
        }
        let legacyAttempt = secretHash?.hasPrefix("legacy-") == true
        if legacyAttempt {
            if status == 403 {
                if itemMatchesAttempt || secretHash == currentLegacyMarker(allowUnconfirmed: true) {
                    requireAuthenticatedRegistration(resetCurrentItem: itemMatchesAttempt)
                    return .needsRegistration
                }
                requestRegistration()
                return .keep
            }
            guard !sentWithBearer, key.hasPrefix("remove:") else { return .keep }
            let requestId = String(key.dropFirst("remove:".count))
            guard let remove = state.removes.first(where: { $0.requestId == requestId }) else {
                requestRegistration()
                return .keep
            }
            guard let issuer = remove.origin ?? state.origin,
                  remove.origin != nil || issuer == state.origin,
                  Self.signedRemoveMatches(remove, state: state, issuer: issuer),
                  Self.legacyRemoveURL(issuer)?.absoluteString == requestURL else {
                requestRegistration()
                return .keep
            }
            if !oldIssuerAttempt, secretHash != currentLegacyMarker(allowUnconfirmed: settlingRemove) {
                requestRegistration()
                return .keep
            }
            if !(200..<300).contains(status) { return .retry }
        } else if (!sentWithBearer || status == 403) && !releasesRefusedBearer {
            guard let presentedHash = Self.presentedHash(secretHash), let item = attemptItem,
                  item.confirmed || settlingRemove || candidateAttempt,
                  Self.hash(item.secret) == presentedHash else {
                requestRegistration()
                return .keep
            }
        }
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
                } else if candidateAttempt {
                    // authn did not hold the candidate when it answered (its
                    // register had not landed, or never will). Nothing is
                    // reset: the remove waits for its next charged send,
                    // which presents the item as it is by then.
                    return .retry
                } else if hasBearer {
                    // The row is unchanged. A redundant save must not
                    // prevent the scoped cleanup on this wake.
                    return .keep
                } else {
                    // authn refuses the secret a register confirmed, and no
                    // bearer is kept: only a register can say which secret
                    // authn holds now. The remove is held until one confirms,
                    // never dropped for the refusal.
                    requireAuthenticatedRegistration(resetCurrentItem: itemMatchesAttempt)
                    return .needsRegistration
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
                        verdict = .keep
                    } else if sentWithBearer {
                        verdict = .retry
                    } else {
                        verdict = .keep
                    }
                case "applied", "replay", "superseded":
                    verdict = .done
                case "closed":
                    verdict = .keep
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
                heldOldIssuerRemoves.remove(requestId)
                state.removes.remove(at: index)
            }
            try save(state)
            if let released {
                authenticatedAttempts[key] = nil
                deleteSecret(account: released)
            }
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
        // Every close stays until its own removal is confirmed; none is evicted.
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
        -> (stamp: String, signature: String, spki: Data)
    {
        guard let origin = issuer ?? state.origin else {
            throw BindingError(message: "the push binding is not booted")
        }
        var stamp = fields
        stamp["v"] = 1
        stamp["origin"] = origin
        stamp["installationId"] = state.installationId
        let bytes = try JSONSerialization.data(withJSONObject: stamp, options: [.sortedKeys, .withoutEscapingSlashes])
        let signed = try signature(for: bytes, state: state)
        return (Self.base64url(bytes), signed.signature, signed.spki)
    }

    /// A signature over `bytes` and the SPKI that verifies it, both from the
    /// one key `installationKey` picks.
    private func signature(for bytes: Data, state: State) throws -> (signature: String, spki: Data) {
        let key = try installationKey(state)
        var error: Unmanaged<CFError>?
        guard let signature = SecKeyCreateSignature(key.key, .ecdsaSignatureMessageX962SHA256, bytes as CFData, &error)
            as Data?
        else {
            throw BindingError(message: "signing the stamp failed")
        }
        return (Self.base64url(signature), key.spki)
    }

    /// `spki` nil: a write that names no key (the preference write).
    private static func envelope(stamp: String, signature: String, spki: Data?) -> [String: Any] {
        ["stamp": stamp, "signature": signature, "publicKey": spki.map { $0.base64EncodedString() as Any } ?? NSNull()]
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// The bytes `value` encodes, only when it is their exact unpadded
    /// base64url.
    private static func base64urlDecoded(_ value: String) -> Data? {
        let encoded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - encoded.count % 4) % 4)
        guard let bytes = Data(base64Encoded: encoded + padding), base64url(bytes) == value else { return nil }
        return bytes
    }

    // MARK: Key

    /// The key every stamp is signed with and every SPKI names, chosen the
    /// same way on every call. A key is created only when the tag holds none
    /// and no pin is kept: a new key is never the one a pin names.
    private func installationKey(_ state: State) throws -> (key: SecKey, spki: Data) {
        let enrolled = try enrolledKey(state)
        var candidates = try keys.keys(installationId: state.installationId)
        if candidates.isEmpty, enrolled == nil { candidates = [try keys.create(installationId: state.installationId)] }
        return try Self.selectInstallationKey(candidates, enrolled: enrolled)
    }

    /// The Keychain account holding the SPKI hash of the key authn enrolled
    /// for this installation, beside its item; nil when `state` is not bound
    /// to this build's authn.
    private func enrolledKeyAccount(_ state: State) throws -> String? {
        let origin = try resolvedOrigin()
        guard state.origin == origin else { return nil }
        return "installation-key-v2-" + Self.hash(Data("\(origin)\n\(state.installationId)".utf8))
    }

    /// The kept pin, nil when none is kept: no pin item, or a value that is no
    /// SPKI hash. A read the Keychain fails throws: no key is picked without
    /// it.
    private func enrolledKey(_ state: State) throws -> Data? {
        guard let account = try enrolledKeyAccount(state), let value = try installationValue(account: account),
              value.count == SHA256.byteCount
        else { return nil }
        return value
    }

    /// Keeps `keyHash`, the key of a register authn applied, when no pin is
    /// kept: authn enrols an installation's first key and no other, so a kept
    /// pin is never replaced. A value that is no SPKI hash is replaced in
    /// place. Nothing else writes the pin, and this runs only on `queue`, so
    /// nothing changes it between the read and the write. A failed read or
    /// write keeps nothing, and the next confirmed register tries again.
    private func keepEnrolledKey(_ keyHash: Data, state: State) {
        do {
            guard let account = try enrolledKeyAccount(state) else { return }
            let kept = try installationValue(account: account)
            if kept == nil {
                try addInstallationValue(keyHash, account: account)
            } else if kept?.count != SHA256.byteCount {
                try updateInstallationValue(keyHash, account: account)
            }
        } catch {}
    }

    /// Among the keys under one tag: with a pin (`enrolled`, the SPKI hash a
    /// confirmed register kept), the key it names and no other, since authn
    /// accepts no other; with none, the one with the lowest SPKI hash,
    /// whatever order they are listed in.
    static func selectInstallationKey(_ candidates: [SecKey], enrolled: Data?) throws -> (key: SecKey, spki: Data) {
        let described = try candidates.map { key -> (key: SecKey, spki: Data, hash: Data) in
            let der = try Self.spki(of: key)
            return (key, der, Data(SHA256.hash(data: der)))
        }
        let chosen: (key: SecKey, spki: Data, hash: Data)?
        if let enrolled {
            chosen = described.first(where: { $0.hash == enrolled })
        } else {
            chosen = described.min(by: { $0.hash.lexicographicallyPrecedes($1.hash) })
        }
        guard let chosen else { throw BindingError(message: "reading the installation key failed") }
        return (chosen.key, chosen.spki)
    }

    /// The DER SubjectPublicKeyInfo of `key`'s public half.
    private static func spki(of key: SecKey) throws -> Data {
        guard let pub = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(pub, nil) as Data?,
              raw.count == 65
        else {
            throw BindingError(message: "reading the installation key failed")
        }
        return Data(spkiHeader) + raw
    }

    // The secret and its confirmation flag are one Keychain value. An update
    // replaces the value atomically; an unavailable item is not treated as loss.
    private struct InstallationItem {
        var secret: Data
        var confirmed: Bool
    }

    private static func compiledOrigin() throws -> String {
        switch Bundle.main.bundleIdentifier {
        case "ai.traycer.app.ios": return "https://authn.traycer.ai"
        case "ai.traycer.app.ios.staging": return "https://authn.dev.traycer.ai"
        default: throw BindingError(message: "unknown push binding target")
        }
    }

    private func resolvedOrigin() throws -> String {
        #if DEBUG
        if let testOrigin { return try testOrigin() }
        #endif
        return try Self.compiledOrigin()
    }

    private static func hash(_ secret: Data) -> String {
        SHA256.hash(data: secret).map { String(format: "%02x", $0) }.joined()
    }

    private static func legacyRemoveURL(_ origin: String) -> URL? {
        guard let components = URLComponents(string: origin), let scheme = components.scheme,
              components.host != nil, components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/" else { return nil }
        var allowed = scheme == "https"
        #if DEBUG
        allowed = allowed || scheme == "http"
        #endif
        guard allowed else { return nil }
        let base = origin.hasSuffix("/") ? origin : origin + "/"
        return URL(string: "api/v3/user/push-tokens/remove", relativeTo: URL(string: base))?.absoluteURL
    }

    private static func signedRemoveMatches(_ remove: JournaledRemove, state: State, issuer: String) -> Bool {
        guard let bytes = base64urlDecoded(remove.stamp),
              let stamp = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              (stamp["v"] as? NSNumber)?.intValue == 1, stamp["kind"] as? String == "remove",
              stamp["origin"] as? String == issuer, stamp["installationId"] as? String == state.installationId,
              (stamp["incarnation"] as? NSNumber)?.int64Value == remove.incarnation,
              (stamp["revision"] as? NSNumber)?.int64Value == remove.revision else { return false }
        return true
    }

    fileprivate static func requestSecretHash(_ request: URLRequest) -> String? {
        guard let value = request.value(forHTTPHeaderField: "x-push-installation-secret"), value.count == 43,
              let secret = Data(base64Encoded: value.replacingOccurrences(of: "-", with: "+")
                .replacingOccurrences(of: "_", with: "/") + "="),
              secret.count == 32, base64url(secret) == value else { return nil }
        return hash(secret)
    }

    private static func presentedHash(_ marker: String?) -> String? {
        guard let marker, !marker.hasPrefix("legacy-") else { return nil }
        return marker.hasPrefix("candidate-") ? String(marker.dropFirst("candidate-".count)) : marker
    }

    /// What an answer to `request` is settled against: the hash of the item it
    /// presents, `candidate-` before it when a remove presents an item no
    /// register had confirmed when it was sent, or a legacy marker.
    private func attemptMarker(_ prepared: PreparedRequest, key: String) -> String? {
        let request = prepared.request
        if let hash = Self.requestSecretHash(request) {
            return prepared.presentsCandidate ? "candidate-" + hash : hash
        }
        guard key.hasPrefix("remove:"), request.httpMethod == "POST",
              request.value(forHTTPHeaderField: "Authorization") == nil,
              request.value(forHTTPHeaderField: "x-push-installation-secret") == nil,
              let state = loadedState,
              let remove = state.removes.first(where: { "remove:\($0.requestId)" == key }),
              let issuer = remove.origin ?? state.origin, remove.origin != nil || issuer == state.origin,
              Self.signedRemoveMatches(remove, state: state, issuer: issuer),
              request.url == Self.legacyRemoveURL(issuer) else { return nil }
        if let compiled = try? resolvedOrigin(),
           remove.origin != nil, (issuer != compiled || issuer != state.origin) {
            return "legacy-foreign"
        }
        return currentLegacyMarker(allowUnconfirmed: false)
    }

    private func currentLegacyMarker(allowUnconfirmed: Bool) -> String? {
        guard let state = loadedState, let origin = state.origin, let compiled = try? resolvedOrigin() else {
            return nil
        }
        if legacyDev || origin != compiled { return "legacy-foreign" }
        do {
            let item = try installationItem(create: false)
            return item.confirmed || allowUnconfirmed ? "legacy-" + Self.hash(item.secret) : nil
        } catch is MissingInstallationItem {
            return "legacy-none"
        } catch {
            return nil
        }
    }

    fileprivate func backgroundAttempt(_ task: URLSessionTask) -> BackgroundAttempt? {
        backgroundAttempt(description: task.taskDescription, request: task.originalRequest)
    }

    private func backgroundAttempt(description: String?, request: URLRequest?) -> BackgroundAttempt? {
        guard let marker = description, let request,
              request.httpMethod == "POST",
              let url = request.url else { return nil }
        let parts = marker.split(separator: "|", omittingEmptySubsequences: false)
        let confirmationId: UUID?
        if parts.count == 4, parts[0] == "v2" {
            confirmationId = nil
        } else if parts.count == 5, parts[0] == "v3", parts[1].hasPrefix("remove:"),
                  let id = UUID(uuidString: String(parts[4])) {
            confirmationId = id
        } else {
            return nil
        }
        guard UUID(uuidString: String(parts[3])) != nil else { return nil }
        let key = String(parts[1])
        let attempt = String(parts[2])
        if attempt.hasPrefix("legacy-") {
            let suffix = attempt.dropFirst("legacy-".count)
            let isHash = suffix.count == 64 && suffix.allSatisfy { "0123456789abcdef".contains($0) }
            guard suffix == "none" || suffix == "foreign" || isHash else { return nil }
            guard key.hasPrefix("remove:"), request.value(forHTTPHeaderField: "Authorization") == nil,
                  request.value(forHTTPHeaderField: "x-push-installation-secret") == nil,
                  url.path == "/api/v3/user/push-tokens/remove" else { return nil }
        } else {
            let presented = key.hasPrefix("remove:") && attempt.hasPrefix("candidate-")
                ? String(attempt.dropFirst("candidate-".count)) : attempt
            guard let origin = try? resolvedOrigin(), Self.requestSecretHash(request) == presented,
                  url.absoluteString == origin + (key.hasPrefix("remove:")
                    ? "/api/v3/user/push-tokens/remove" : "/api/v3/user/push-tokens/preferences") else { return nil }
        }
        let path: String
        if key.hasPrefix("remove:") { path = "/api/v3/user/push-tokens/remove" }
        else if key.hasPrefix("prefs:") { path = "/api/v3/user/push-tokens/preferences" }
        else { return nil }
        guard url.path == path else { return nil }
        return BackgroundAttempt(key: key, secretHash: attempt, installationId: String(parts[3]),
                                 requestURL: url.absoluteString, confirmationId: confirmationId)
    }

    #if DEBUG
    func testOnQueue<T>(_ operation: (PushBindingStore) throws -> T) rethrows -> T {
        try queue.sync { try operation(self) }
    }

    func testDrain(_ completion: @escaping () -> Void) {
        queue.async(execute: completion)
    }

    func testRegister(incarnation: Int64, generation: Int64, bearer: String,
                      completion: @escaping (Result<[String: Any], BindingError>) -> Void) {
        register(incarnation: incarnation, generation: generation, bearer: bearer, completion: completion)
    }

    func testFlush(edge: Bool, viaBackground: Bool) {
        queue.async { self.flushLocked(edge: edge, viaBackground: viaBackground) }
    }

    func testWakeDrained(_ done: @escaping () -> Void) {
        queue.async { self.wakeWork.notify(queue: .main, execute: done) }
    }

    func testStateSnapshot() throws -> Data {
        try queue.sync { try JSONEncoder().encode(self.state()) }
    }

    func testDeliverBackground(description: String?, request: URLRequest?, responseURL: URL?,
                               status: Int, body: Data?) {
        guard let sent = backgroundAttempt(description: description, request: request)
        else {
            unidentifiedBackgroundAttempt()
            return
        }
        let effectiveStatus = request?.url == responseURL ? status : 0
        finishBackground(sent, status: effectiveStatus, body: body)
    }
    #endif

    /// The current item. A read the Keychain fails is never taken for loss: it
    /// throws, and is tried again later. Only a value read back whole that is
    /// not one this store writes (the flag byte, 0 or 1, then the 32-byte
    /// secret) is unusable for good. A register (`create`) replaces it in
    /// place, so it keeps its device-only protection, with a fresh unconfirmed
    /// secret that the register carries to authn.
    private func installationItem(create: Bool) throws -> InstallationItem {
        let account = try installationItemAccount()
        let stored = try installationValue(account: account)
        if let stored, stored.count == 33, stored.first == 0 || stored.first == 1 {
            return InstallationItem(secret: Data(stored.dropFirst()), confirmed: stored.first == 1)
        }
        guard create else {
            if stored == nil { throw MissingInstallationItem() }
            throw BindingError(message: "reading installation item failed")
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw BindingError(message: "creating installation item failed")
        }
        let item = InstallationItem(secret: Data(bytes), confirmed: false)
        if stored == nil {
            try addInstallationValue(Data([0]) + item.secret, account: account)
        } else {
            try updateInstallationItem(item)
        }
        return item
    }

    /// The stored value, or nil when there is none.
    private func installationValue(account: String) throws -> Data? {
        #if DEBUG
        if let testCredentials { return try testCredentials.readInstallation(account: account) }
        #endif
        var query = secretQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw BindingError(message: "reading installation item failed")
        }
        return data
    }

    /// Adds a new installation-scoped value; never replaces one.
    private func addInstallationValue(_ value: Data, account: String) throws {
        #if DEBUG
        if let testCredentials {
            try testCredentials.addInstallation(account: account, value: value)
            return
        }
        #endif
        var add = secretQuery(account: account)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecValueData as String] = value
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else {
            throw BindingError(message: "saving installation item failed")
        }
    }

    private func updateInstallationItem(_ item: InstallationItem) throws {
        try updateInstallationValue(Data([item.confirmed ? 1 : 0]) + item.secret, account: installationItemAccount())
    }

    /// Replaces an installation-scoped value in place, so the item keeps its
    /// device-only protection.
    private func updateInstallationValue(_ value: Data, account: String) throws {
        #if DEBUG
        if let testCredentials {
            try testCredentials.updateInstallation(account: account, value: value)
            return
        }
        #endif
        let changes = [kSecValueData as String: value]
        guard SecItemUpdate(secretQuery(account: account) as CFDictionary, changes as CFDictionary) == errSecSuccess else {
            throw BindingError(message: "updating installation item failed")
        }
    }

    private func installationItemAccount() throws -> String {
        let state = try self.state()
        let origin = try resolvedOrigin()
        guard state.origin == origin else { throw BindingError(message: "push binding target is invalid") }
        return "installation-v2-" + Self.hash(Data("\(origin)\n\(state.installationId)".utf8))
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
        #if DEBUG
        if let testCredentials {
            try testCredentials.putBearer(value, account: account)
            return
        }
        #endif
        SecItemDelete(secretQuery(account: account) as CFDictionary)
        var item = secretQuery(account: account)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw BindingError(message: "keeping the cleanup bearer failed") }
    }

    private func secret(account: String) -> String? {
        #if DEBUG
        if let testCredentials { return testCredentials.readBearer(account: account) }
        #endif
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
        #if DEBUG
        if let testCredentials {
            testCredentials.deleteBearer(account: account)
            return
        }
        #endif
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

    private func loadStateData() throws -> Data? {
        #if DEBUG
        if let testState { return try testState.load() }
        #endif
        let file = try stateFile()
        // Read directly: only a missing file means there is no state. Any
        // other read failure (the file still protected, say) is the store's,
        // and a later call reads it again.
        do {
            return try Data(contentsOf: file)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return nil
        } catch {
            throw BindingError(message: "reading the push binding failed")
        }
    }

    private func state() throws -> State {
        if let loadedState { return loadedState }
        let data = try loadStateData()
        if let data {
            guard let decoded = try? JSONDecoder().decode(State.self, from: data) else {
                throw BindingError(message: "reading the push binding failed")
            }
            loadedState = decoded
            return decoded
        }
        // A missing file starts a new installation with its own id and key.
        let fresh = State(installationId: UUID().uuidString)
        try save(fresh)
        return fresh
    }

    private func save(_ state: State) throws {
        let data = try JSONEncoder().encode(state)
        #if DEBUG
        if let testState {
            try testState.saveAtomically(data)
            loadedState = state
            return
        }
        #endif
        try data.write(to: try stateFile(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        loadedState = state
    }
}

/// The installation keys in the Keychain: a Secure Enclave key on a device, a
/// software key on the simulator, which has no Secure Enclave.
final class KeychainPushBindingKeys: PushBindingKeys {
    static func tag(installationId: String) -> Data {
        Data("com.traycer.push-binding.key.\(installationId)".utf8)
    }

    func keys(installationId: String) throws -> [SecKey] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: Self.tag(installationId: installationId),
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnRef as String: true,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        // Any other failure says nothing of which keys exist: a key made now
        // could sit beside the one authn enrolled.
        guard status == errSecSuccess, let keys = result as? [SecKey] else {
            throw PushBindingStore.BindingError(message: "reading the installation key failed")
        }
        return keys
    }

    /// On a device an enclave failure leaves the phone unbindable: boot
    /// rejects and the login takes the released path.
    func create(installationId: String) throws -> SecKey {
        var privateAttributes: [String: Any] = [
            kSecAttrIsPermanent as String: true,
            kSecAttrApplicationTag as String: Self.tag(installationId: installationId),
        ]
        var attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
        ]
        #if targetEnvironment(simulator)
            privateAttributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        #else
            guard let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil)
            else {
                throw PushBindingStore.BindingError(message: "creating the installation key failed")
            }
            privateAttributes[kSecAttrAccessControl as String] = access
            attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
        #endif
        attributes[kSecPrivateKeyAttrs as String] = privateAttributes
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, nil) else {
            throw PushBindingStore.BindingError(message: "creating the installation key failed")
        }
        return key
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
        guard let attempt = store.backgroundAttempt(task) else {
            store.unidentifiedBackgroundAttempt()
            return
        }
        var status = error == nil ? ((task.response as? HTTPURLResponse)?.statusCode ?? 0) : 0
        // Background sessions follow redirects without asking: an answer from
        // anywhere but the address the stamp was sent to settles nothing.
        if let sent = task.originalRequest?.url, task.response?.url != sent {
            status = 0
        }
        store.finishBackground(attempt, status: status, body: body)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        store.backgroundEventsFinished()
    }
}

/// The send a foreground completion belongs to, set once the task exists.
private final class TaskSlot {
    var task: (any PushBindingTask)?
}
