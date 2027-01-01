import Foundation

/// Why a share did not go out (`src/share/share-failure.ts`).
struct ShareFailure: Error, Decodable {
    enum Code: String, Decodable {
        case signIn = "sign-in"
        case tracyOff = "tracy-off"
        case noAccess = "no-access"
        case offline
        case refused
        case unconfirmed
    }

    let code: Code
    let message: String
}

/// What the sheet asks of the script (`src/share/share-page.ts`).
@MainActor
protocol ShareCalls: AnyObject {
    func call<Value: Decodable>(_ name: String, _ input: [String: Any]) async throws -> Value
}

/// The answer of a call that has nothing to say but that it is done.
struct ShareDone: Decodable {}
