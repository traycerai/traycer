#if DEBUG
import Capacitor
import Foundation
import WebKit
import XCTest
@testable import App

/// The real `ArtifactSchemeHandler`, with a fake `WKURLSchemeTask` and a
/// `SandboxArtifactsPlugin` that records span requests and leaves every reply
/// held until the test delivers it, the way the page does.
@MainActor
final class ArtifactSchemeHandlerTests: XCTestCase {
    private static let spanBytes = 4 * 1024 * 1024
    private let representation = String(repeating: "a", count: 64)
    private let replacement = String(repeating: "b", count: 64)

    /// The handler under test and the plugin the page's side is faked by,
    /// built inside each test so no synchronous XCTest hook needs isolation.
    private struct Fixture {
        let handler: ArtifactSchemeHandler
        let plugin: RecordingArtifactsPlugin

        init() {
            handler = ArtifactSchemeHandler()
            plugin = RecordingArtifactsPlugin()
            handler.plugin = plugin
        }
    }

    func testEverySpanOfOneStableFileArrivesAsOneBody() throws {
        let fixture = Fixture()
        let total = Self.spanBytes + 100
        let task = start(fixture, path: "stable.bin")

        try deliver(fixture, span: 0, total: total, representationId: representation,
                    bytes: Data(repeating: 1, count: Self.spanBytes))
        XCTAssertEqual(task.responses.count, 1)
        XCTAssertEqual(fixture.plugin.spans.map(\.offset), [0, Self.spanBytes])
        try deliver(fixture, span: 1, total: total, representationId: representation,
                    bytes: Data(repeating: 2, count: 100))

        XCTAssertTrue(task.finished)
        XCTAssertNil(task.failure)
        XCTAssertEqual(task.received,
                       Data(repeating: 1, count: Self.spanBytes) + Data(repeating: 2, count: 100))
    }

    func testAContinuationUnderAnotherIdentityFailsTheBodyAndItsBytesNeverReachTheTask() throws {
        let fixture = Fixture()
        let total = Self.spanBytes + 100
        let task = start(fixture, path: "swapped.bin")

        try deliver(fixture, span: 0, total: total, representationId: representation,
                    bytes: Data(repeating: 1, count: Self.spanBytes))
        try deliver(fixture, span: 1, total: total, representationId: replacement,
                    bytes: Data(repeating: 3, count: 100))

        XCTAssertEqual(task.responses.count, 1)
        // Only the original prefix was delivered: no byte of the replacement.
        XCTAssertEqual(task.received, Data(repeating: 1, count: Self.spanBytes))
        XCTAssertFalse(task.received.contains(3))
        XCTAssertFalse(task.finished)
        XCTAssertNotNil(task.failure)
    }

    func testAFirstSpanWithoutAValidIdentityIsRefusedBeforeAnyByteIsServed() throws {
        let invalid: [String?] = [
            nil, "", String(repeating: "a", count: 63), String(repeating: "a", count: 65),
            String(repeating: "A", count: 64), String(repeating: "g", count: 64),
        ]
        for representationId in invalid {
            let fixture = Fixture()
            let task = start(fixture, path: "refused.bin")
            try deliver(fixture, span: 0, total: 16, representationId: representationId,
                        bytes: Data(repeating: 9, count: 16))

            XCTAssertEqual(task.responses.last?.statusCode, 503, "\(String(describing: representationId))")
            XCTAssertEqual(task.received, Data("Invalid artifact span".utf8))
            XCTAssertTrue(task.finished)
        }
    }

    // MARK: - Fixtures

    private func start(_ fixture: Fixture, path: String) -> RecordingSchemeTask {
        let task = RecordingSchemeTask(url: URL(string: "traycer-artifact://artifact-a1--m1/\(path)")!)
        fixture.handler.webView(WKWebView(), start: task)
        return task
    }

    /// Answers the `index`-th request the page was asked, held until now.
    private func deliver(_ fixture: Fixture, span index: Int, total: Int, representationId: String?,
                         bytes: Data) throws {
        let request = try XCTUnwrap(fixture.plugin.spans.indices.contains(index) ? fixture.plugin.spans[index] : nil)
        var options: [AnyHashable: Any] = [
            "requestId": request.requestId,
            "kind": "bytes",
            "offset": Double(request.offset),
            "totalBytes": Double(total),
            "mediaType": "application/octet-stream",
            "base64": bytes.base64EncodedString(),
        ]
        if let representationId { options["representationId"] = representationId }
        fixture.handler.respond(CAPPluginCall(callbackId: request.requestId, methodName: "respond",
                                              options: options, success: { _, _ in }, error: { _ in }))
    }
}

/// Records each span the handler asks the page for, and each cancel; the page
/// answers by calling `respond` itself.
final class RecordingArtifactsPlugin: SandboxArtifactsPlugin {
    struct Span {
        let requestId: String
        let offset: Int
        let length: Int
    }

    private(set) var spans: [Span] = []
    private(set) var cancelled: [String] = []

    override func request(_ data: JSObject) {
        guard let requestId = data["requestId"] as? String,
              let offset = data["offset"] as? Int,
              let length = data["length"] as? Int else {
            XCTFail("a span request lacked its fields")
            return
        }
        spans.append(Span(requestId: requestId, offset: offset, length: length))
    }

    override func cancel(_ requestId: String) {
        cancelled.append(requestId)
    }
}

@MainActor
final class RecordingSchemeTask: NSObject, WKURLSchemeTask {
    let request: URLRequest
    private(set) var responses: [HTTPURLResponse] = []
    private(set) var received = Data()
    private(set) var finished = false
    private(set) var failure: Error?

    init(url: URL) {
        request = URLRequest(url: url)
    }

    func didReceive(_ response: URLResponse) {
        if let http = response as? HTTPURLResponse { responses.append(http) }
    }

    func didReceive(_ data: Data) {
        received.append(data)
    }

    func didFinish() {
        finished = true
    }

    func didFailWithError(_ error: Error) {
        failure = error
    }
}
#endif
