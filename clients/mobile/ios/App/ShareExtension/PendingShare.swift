import CryptoKit
import Foundation

/// Where a share goes (`ShareDestination` in `src/share/share-engine.ts`).
enum ShareDestination: Codable, Equatable {
    case tracy
    case chat(Chat)

    struct Chat: Codable, Equatable {
        let taskId: String
        let chatId: String
        let ownerUserId: String
        let hostId: String
    }

    var wire: [String: Any] {
        switch self {
        case .tracy:
            return ["kind": "tracy"]
        case .chat(let chat):
            return [
                "kind": "chat", "taskId": chat.taskId, "chatId": chat.chatId, "ownerUserId": chat.ownerUserId,
                "hostId": chat.hostId,
            ]
        }
    }
}

/// One share with the ids it keeps for life, so sending it again adds it once.
struct PendingShare: Codable {
    /// What a message is billed to (`accountContextSchema`).
    struct Billing: Codable {
        let type: String
        let teamId: String?

        var wire: [String: Any] {
            guard let teamId else { return ["type": type] }
            return ["type": type, "teamId": teamId]
        }
    }

    let userId: String
    let billing: Billing
    let destination: ShareDestination
    let destinationName: String
    let destinationDetail: String?
    let note: String
    let content: SharedContent
    let messageId: String
    /// A computer remembers a refusal under this, so a new try after one has
    /// its own.
    var clientActionId = UUID().uuidString.lowercased()

    var wire: [String: Any] {
        [
            "userId": userId,
            "accountContext": billing.wire,
            "destination": destination.wire,
            "message": [
                "note": note,
                "text": content.text ?? NSNull(),
                "url": content.url ?? NSNull(),
                "images": content.images.map(\.wire),
            ] as [String: Any],
            "ids": ["messageId": messageId, "clientActionId": clientActionId],
        ]
    }

    /// Kept from just before the first send until an answer, in the extension's
    /// own container: iOS can end the extension at any moment, and the next
    /// sheet then says so instead of the share being lost without a word. Each
    /// account has its own file, which no other account's sheet reads or
    /// removes.
    struct Store {
        let userId: String

        func save(_ share: PendingShare) throws {
            var file = try file()
            try JSONEncoder().encode(share).write(to: file, options: [.atomic, .completeFileProtection])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? file.setResourceValues(values)
        }

        /// `nil` when there is none. Throws when there is one it cannot read.
        func load() throws -> PendingShare? {
            let file = try file()
            guard FileManager.default.fileExists(atPath: file.path) else { return nil }
            return try JSONDecoder().decode(PendingShare.self, from: Data(contentsOf: file))
        }

        func remove() {
            if let file = try? file() { try? FileManager.default.removeItem(at: file) }
        }

        private func file() throws -> URL {
            let account = SHA256.hash(data: Data(userId.utf8)).map { String(format: "%02x", $0) }.joined()
            return try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
            ).appendingPathComponent("pending-share-\(account).json")
        }
    }
}
