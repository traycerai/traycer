import Foundation

struct ShareTask: Decodable, Identifiable, Hashable {
    let taskId: String
    let title: String
    let hostId: String
    var id: String { taskId }
}

struct ShareChat: Decodable, Identifiable {
    let destination: ShareDestination.Chat
    let title: String
    let computer: String
    let online: Bool
    let team: Bool
    /// A chat's own id is not unique: a person and their team can each have one.
    var id: String { "\(destination.ownerUserId) \(destination.chatId)" }
}

/// What the person picked, with the name the sheet shows for it.
struct PickedDestination: Equatable {
    let destination: ShareDestination
    let name: String
    let detail: String?

    static let tracy = PickedDestination(destination: .tracy, name: TracyConversation.name, detail: nil)
}

/// The sheet's state. A share goes only where `picked` says, only on a press
/// of Send, and counts as sent only once the chat's computer has taken it.
@MainActor
final class ShareModel: ObservableObject {
    enum Phase: Equatable {
        case opening
        /// Nothing can be sent from this sheet.
        case blocked(String)
        case editing
        case sending
        /// To the destination named.
        case sent(String)
    }

    private struct Account: Decodable {
        let userId: String
        let tracyEnabled: Bool
        let accountContext: PendingShare.Billing
    }

    private struct TaskPage: Decodable {
        let tasks: [ShareTask]
        let cursor: String?
    }

    @Published private(set) var phase = Phase.opening
    @Published private(set) var content = SharedContent()
    @Published private(set) var tracyEnabled = false
    @Published private(set) var failure: ShareFailure?
    /// A share nobody confirmed, from this sheet or an earlier one. It is all
    /// the sheet shows until it is settled.
    @Published private(set) var unconfirmed: PendingShare?
    /// There is an earlier share and it cannot be read.
    @Published private(set) var unreadable = false
    /// Nothing shows while the sheet is behind another app, nor after that
    /// until its account is known to be signed in still.
    @Published private(set) var covered = false
    @Published var note = ""
    @Published var picked: PickedDestination?

    private let engine: ShareEngine
    private let suggestedConversation: String?
    private var userId = ""
    /// Counts each time the sheet is left or returned to.
    private var turns = 0
    /// This sheet's own share, once Send was pressed.
    private var sentMessageId: String?

    init(engine: ShareEngine, suggestedConversation: String?) {
        self.engine = engine
        self.suggestedConversation = suggestedConversation
    }

    var canSend: Bool { phase == .editing && picked != nil && unconfirmed == nil && !unreadable }
    private var store: PendingShare.Store { PendingShare.Store(userId: userId) }

    func open(_ items: [NSExtensionItem]) async {
        do {
            content = try await SharedContent.read(items)
        } catch {
            phase = .blocked("Traycer can't send this. Share text, a link or up to \(SharedContent.imageLimit) images.")
            return
        }
        // Only now: the other app may have taken long to hand over its content.
        // Asked again if the sheet was left meanwhile.
        var asked: Int
        repeat {
            asked = turns
            guard let account = await account() else { return }
            tracyEnabled = account.tracyEnabled
            if asked == turns { userId = account.userId }
        } while asked != turns
        do {
            unconfirmed = try store.load()
        } catch {
            unreadable = true
        }
        if let suggestedConversation {
            if suggestedConversation != TracyConversation.identifier(userId: userId) {
                failure = ShareFailure(
                    code: .noAccess, message: "That suggestion is for another account. Choose where to send this.")
            } else if !tracyEnabled {
                failure = ShareFailure(
                    code: .tracyOff, message: "Tracy is turned off in Traycer's settings. Choose where to send this.")
            } else {
                picked = .tracy
            }
        }
        phase = .editing
    }

    func send() async {
        guard canSend, let picked else { return }
        phase = .sending
        guard let account = await account(), phase == .sending else { return }
        let messageId = UUID().uuidString.lowercased()
        sentMessageId = messageId
        let share = PendingShare(
            userId: userId, billing: account.accountContext, destination: picked.destination, destinationName: picked.name,
            destinationDetail: picked.detail, note: note, content: content, messageId: messageId)
        await deliver(share)
    }

    func sendUnconfirmed() async {
        guard phase == .editing, let share = unconfirmed else { return }
        await deliver(share)
    }

    func discardUnconfirmed() async {
        guard phase == .editing else { return }
        // Nothing else can start while the sign-in is checked.
        phase = .opening
        guard await account() != nil, phase == .opening else { return }
        store.remove()
        unconfirmed = nil
        unreadable = false
        failure = nil
        phase = .editing
    }

    func tasks(matching query: String, after cursor: String?) async throws -> ([ShareTask], String?) {
        let page: TaskPage = try await list("tasks", ["query": query, "cursor": cursor ?? NSNull()])
        return (page.tasks, page.cursor)
    }

    func chats(in task: ShareTask) async throws -> [ShareChat] {
        try await list("chats", ["taskId": task.taskId, "hostId": task.hostId])
    }

    private func list<Value: Decodable>(_ name: String, _ input: [String: Any]) async throws -> Value {
        do {
            return try await engine.call(name, input.merging(["userId": userId]) { $1 })
        } catch let failure as ShareFailure where failure.code == .signIn {
            phase = .blocked(failure.message)
            throw failure
        }
    }

    func cover() {
        turns += 1
        covered = true
    }

    /// An answer asked for before the sheet was left may name a login that has
    /// ended since, so the cover waits for one of its own.
    func uncover() async {
        turns += 1
        let turn = turns
        if !userId.isEmpty { _ = await account() }
        if turn == turns { covered = false }
    }

    /// The sheet's account while it is signed in. Without it the sheet ends:
    /// what it shows is that account's, and a pending share stays stored.
    private func account() async -> Account? {
        do {
            let account: Account = try await engine.call("account", [:])
            // The script starts over when WebKit ends it, for whoever is
            // signed in by then.
            guard userId.isEmpty || account.userId == userId else {
                throw ShareFailure(
                    code: .signIn, message: "You switched accounts in Traycer. Close this and share again.")
            }
            return account
        } catch {
            phase = .blocked(Self.failure(error).message)
            return nil
        }
    }

    private func deliver(_ share: PendingShare) async {
        phase = .sending
        failure = nil
        do {
            try store.save(share)
            let _: ShareEngine.Empty = try await engine.call("send", share.wire)
            store.remove()
            unconfirmed = nil
            guard phase == .sending else { return }
            phase = share.messageId == sentMessageId ? .sent(share.destinationName) : .editing
        } catch {
            let failure = Self.failure(error)
            if failure.code == .unconfirmed {
                unconfirmed = share
            } else {
                self.failure = failure
                if unconfirmed == nil {
                    // A definite no to a first try: nothing was added anywhere.
                    store.remove()
                } else if failure.code == .refused {
                    unconfirmed?.clientActionId = UUID().uuidString.lowercased()
                }
            }
            guard phase == .sending else { return }
            if failure.code == .signIn {
                phase = .blocked(failure.message)
            } else if await account() != nil, phase == .sending {
                phase = .editing
            }
        }
    }

    static func failure(_ error: Error) -> ShareFailure {
        error as? ShareFailure ?? ShareFailure(code: .offline, message: "Something went wrong. Try again.")
    }
}
