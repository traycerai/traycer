#if DEBUG
import Foundation
import WebKit
import XCTest
@testable import App

@MainActor
final class HostPageViewNavigationTests: XCTestCase {
    private final class CloseRecorder {
        var reasons: [String] = []
    }

    private func makeController(recorder: CloseRecorder) throws -> HostPageViewController {
        let url = try XCTUnwrap(URL(string: "http://localhost:5173/"))
        let proxy = try HostPageProxy(events: .init(
            connection: { _ in },
            data: { _, _ in },
            end: { _ in },
            closed: { _, _ in }
        ))
        return HostPageViewController(
            url: url,
            proxy: proxy,
            port: 5173,
            onClose: { recorder.reasons.append($0) }
        )
    }

    func testFailureAfterCommittedDocumentClosesSameNavigationGenerically() throws {
        let recorder = CloseRecorder()
        let controller = try makeController(recorder: recorder)
        let webView = WKWebView()
        let navigation = try XCTUnwrap(
            webView.loadHTMLString("<p>opening document</p>", baseURL: nil)
        )

        controller.webView(webView, didCommit: navigation)
        controller.webView(
            webView,
            didFail: navigation,
            withError: URLError(.networkConnectionLost)
        )

        XCTAssertEqual(recorder.reasons, ["failed"])
    }

    func testFailureOfReplacementWhileCommittedDocumentIsStillLoadingIsSilent() throws {
        let recorder = CloseRecorder()
        let controller = try makeController(recorder: recorder)
        let webView = WKWebView()
        let opening = try XCTUnwrap(
            webView.loadHTMLString("<p>opening document</p>", baseURL: nil)
        )
        let replacement = try XCTUnwrap(
            webView.loadHTMLString("<p>replacement</p>", baseURL: nil)
        )

        controller.webView(webView, didCommit: opening)
        controller.webView(
            webView,
            didFailProvisionalNavigation: replacement,
            withError: URLError(.networkConnectionLost)
        )

        XCTAssertEqual(recorder.reasons, [])
    }

    func testFinishedOrReplacedNavigationIgnoresItsStaleFailure() throws {
        let recorder = CloseRecorder()
        let controller = try makeController(recorder: recorder)
        let webView = WKWebView()
        let finished = try XCTUnwrap(
            webView.loadHTMLString("<p>finished document</p>", baseURL: nil)
        )
        let replacement = try XCTUnwrap(
            webView.loadHTMLString("<p>replacement document</p>", baseURL: nil)
        )

        controller.webView(webView, didCommit: finished)
        controller.webView(webView, didFinish: finished)
        controller.webView(
            webView,
            didFail: finished,
            withError: URLError(.networkConnectionLost)
        )
        controller.webView(webView, didCommit: replacement)
        controller.webView(
            webView,
            didFail: replacement,
            withError: URLError(.networkConnectionLost)
        )

        XCTAssertEqual(recorder.reasons, [])
    }

    func testFailureOfOriginalNavigationAfterReplacementCommitsIsSilent() throws {
        let recorder = CloseRecorder()
        let controller = try makeController(recorder: recorder)
        let webView = WKWebView()
        let original = try XCTUnwrap(
            webView.loadHTMLString("<p>original document</p>", baseURL: nil)
        )
        let replacement = try XCTUnwrap(
            webView.loadHTMLString("<p>replacement document</p>", baseURL: nil)
        )

        controller.webView(webView, didCommit: original)
        controller.webView(webView, didCommit: replacement)
        controller.webView(
            webView,
            didFail: original,
            withError: URLError(.networkConnectionLost)
        )

        XCTAssertEqual(recorder.reasons, [])
    }

    func testCancellationDoesNotCloseThePage() throws {
        let recorder = CloseRecorder()
        let controller = try makeController(recorder: recorder)
        let webView = WKWebView()
        let navigation = try XCTUnwrap(
            webView.loadHTMLString("<p>opening document</p>", baseURL: nil)
        )

        controller.webView(webView, didCommit: navigation)
        controller.webView(
            webView,
            didFail: navigation,
            withError: URLError(.cancelled)
        )

        XCTAssertEqual(recorder.reasons, [])
    }
}
#endif
