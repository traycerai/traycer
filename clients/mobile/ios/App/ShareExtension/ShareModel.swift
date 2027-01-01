import Foundation

struct ShareTask: Decodable, Identifiable, Hashable {
    let taskId: String
    let title: String
    var id: String { taskId }
}

struct ShareChat: Decodable, Identifiable {
    let destination: ShareDestination.Chat
    let title: String
    let computer: String
    let online: Bool
    let team: Bool
    var id: String { destination.chatId }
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
        case sent
    }

    private struct Account: Decodable {
        let userId: String
        let tracyEnabled: Bool
    }

    private struct TaskPage: Decodable {
        let tasks: [ShareTask]
        let cursor: String?
    }

    @Published private(set) var phase = Phase.opening
    @Published private(set) var content = SharedContent()
    @Published private(set) var tracyEnabled = false
    @Published private(set) var failure: ShareFailure?
    /// A share nobody confirmed, from this sheet or an earlier one. It is
    /// settled before anything else is sent.
    @Published private(set) var unconfirmed: PendingShare?
    @Published var note = ""
    @Published var picked: PickedDestination?

    private let engine: ShareEngine
    private let suggestedConversation: String?
    private var userId = ""
    /// This sheet's own share, once Send was pressed.
    private var sentMessageId: String?

    init(engine: ShareEngine, suggestedConversation: String?) {
        self.engine = engine
        self.suggestedConversation = suggestedConversation
    }

    var canSend: Bool { phase == .editing && picked != nil && unconfirmed == nil }

    func open(_ items: [NSExtensionItem]) async {
        do {
            let account: Account = try await engine.call("account", [:])
            userId = account.userId
            tracyEnabled = account.tracyEnabled
        } catch {
            phase = .blocked(Self.failure(error).message)
            return
        }
        do {
            content = try await SharedContent.read(items)
        } catch {
            phase = .blocked("Traycer can't send this. Share text, a link or up to \(SharedContent.imageLimit) images.")
            return
        }
        if let left = PendingShare.Store.load() {
            // Another account's words are not this one's to see or send.
            if left.userId == userId { unconfirmed = left } else { PendingShare.Store.remove() }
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
        let messageId = UUID().uuidString.lowercased()
        sentMessageId = messageId
        let share = PendingShare(
            userId: userId, destination: picked.destination, destinationName: picked.name, note: note,
            content: content, messageId: messageId, clientActionId: UUID().uuidString.lowercased())
        await deliver(share)
    }

    func sendUnconfirmed() async {
        guard phase == .editing, let share = unconfirmed else { return }
        await deliver(share)
    }

    func discardUnconfirmed() {
        PendingShare.Store.remove()
        unconfirmed = nil
        failure = nil
    }

    func tasks(matching query: String, after cursor: String?) async throws -> ([ShareTask], String?) {
        let page: TaskPage = try await engine.call("tasks", ["query": query, "cursor": cursor ?? NSNull()])
        return (page.tasks, page.cursor)
    }

    func chats(in task: ShareTask) async throws -> [ShareChat] {
        try await engine.call("chats", ["taskId": task.taskId])
    }

    private func deliver(_ share: PendingShare) async {
        phase = .sending
        failure = nil
        do {
            try PendingShare.Store.save(share)
            let _: ShareEngine.Empty = try await engine.call("send", share.wire)
            PendingShare.Store.remove()
            unconfirmed = nil
            phase = share.messageId == sentMessageId ? .sent : .editing
        } catch {
            let failure = Self.failure(error)
            if failure.code == .unconfirmed {
                unconfirmed = share
            } else {
                self.failure = failure
                // A definite no to a first try: nothing was added anywhere.
                if unconfirmed == nil { PendingShare.Store.remove() }
            }
            phase = .editing
        }
    }

    static func failure(_ error: Error) -> ShareFailure {
        error as? ShareFailure ?? ShareFailure(code: .offline, message: "Something went wrong. Try again.")
    }
}
