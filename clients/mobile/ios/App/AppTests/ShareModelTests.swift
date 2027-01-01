import XCTest

/// Built from the share extension's own sources: no test can host an extension.
@MainActor
final class ShareModelTests: XCTestCase {
    private let script = HeldScript()
    private let me = PendingShare.Store(userId: "share-model-tests-me")
    private lazy var model = ShareModel(engine: script, suggestedConversation: nil)

    override func tearDown() async throws {
        me.remove()
    }

    func testAnAnswerFromBeforeTheSheetWasLeftDoesNotUncoverIt() async throws {
        try await openWithPendingShare()
        let discarding = Task { await model.discardUnconfirmed() }
        let before = await script.nextCall()
        model.cover()
        let returning = Task { await model.uncover() }
        let after = await script.nextCall()

        before.resume(returning: Self.account(me.userId))
        await discarding.value
        XCTAssertTrue(model.covered)

        after.resume(throwing: Self.signedOut)
        await returning.value
        XCTAssertEqual(model.phase, .blocked(Self.signedOut.message))
    }

    func testALateAnswerDoesNotReopenASheetThatEnded() async throws {
        try await openWithPendingShare()
        let discarding = Task { await model.discardUnconfirmed() }
        let before = await script.nextCall()
        model.cover()
        let returning = Task { await model.uncover() }
        let after = await script.nextCall()

        after.resume(throwing: Self.signedOut)
        await returning.value
        before.resume(returning: Self.account(me.userId))
        await discarding.value

        XCTAssertEqual(model.phase, .blocked(Self.signedOut.message))
        XCTAssertNotNil(try me.load())
    }

    func testOpeningAsksAgainWhenTheSheetWasLeftMeanwhile() async throws {
        try me.save(Self.share(userId: me.userId))
        let opening = Task { await model.open([Self.text]) }
        let before = await script.nextCall()
        model.cover()
        await model.uncover()

        before.resume(returning: Self.account(me.userId))
        await script.nextCall().resume(returning: Self.account("share-model-tests-other"))
        await opening.value

        XCTAssertEqual(model.phase, .editing)
        XCTAssertNil(model.unconfirmed)
    }

    func testAnotherAccountsAnswerEndsTheSheet() async throws {
        try await openWithPendingShare()
        let discarding = Task { await model.discardUnconfirmed() }
        await script.nextCall().resume(returning: Self.account("share-model-tests-other"))
        await discarding.value

        guard case .blocked = model.phase else { return XCTFail("The sheet is \(model.phase)") }
        XCTAssertNotNil(try me.load())
    }

    private func openWithPendingShare() async throws {
        try me.save(Self.share(userId: me.userId))
        let opening = Task { await model.open([Self.text]) }
        await script.nextCall().resume(returning: Self.account(me.userId))
        await opening.value
        XCTAssertNotNil(model.unconfirmed)
    }

    private static let signedOut = ShareFailure(code: .signIn, message: "Open Traycer and sign in to share.")

    private static var text: NSExtensionItem {
        let item = NSExtensionItem()
        item.attachments = [NSItemProvider(object: "Shared text" as NSString)]
        return item
    }

    private static func account(_ userId: String) -> Data {
        Data(#"{"userId":"\#(userId)","tracyEnabled":true,"accountContext":{"type":"PERSONAL"}}"#.utf8)
    }

    private static func share(userId: String) -> PendingShare {
        PendingShare(
            userId: userId, billing: PendingShare.Billing(type: "PERSONAL", teamId: nil), destination: .tracy,
            destinationName: "Tracy", destinationDetail: nil, note: "Mine", content: SharedContent(text: "Shared text"),
            messageId: "message-1")
    }
}

/// The script, answering each call only when the test does.
@MainActor
private final class HeldScript: ShareCalls {
    typealias Call = CheckedContinuation<Data, Error>

    private var calls: [Call] = []
    private var waiting: CheckedContinuation<Call, Never>?

    func call<Value: Decodable>(_ name: String, _ input: [String: Any]) async throws -> Value {
        let data = try await withCheckedThrowingContinuation { (call: Call) in
            if let waiting {
                self.waiting = nil
                waiting.resume(returning: call)
            } else {
                calls.append(call)
            }
        }
        return try JSONDecoder().decode(Value.self, from: data)
    }

    func nextCall() async -> Call {
        if !calls.isEmpty { return calls.removeFirst() }
        return await withCheckedContinuation { waiting = $0 }
    }
}
