#if DEBUG
import Foundation
import WebKit
import XCTest
@testable import App

@MainActor
final class HostPageViewNavigationTests: XCTestCase {
    func testFailureAfterCommittedDocumentDoesNotCloseThePage() throws {
        guard let url = URL(string: "http://localhost:5173/") else {
            XCTFail("test URL should be valid")
            return
        }
        let proxy = try HostPageProxy(events: .init(
            connection: { _ in },
            data: { _, _ in },
            end: { _ in },
            closed: { _, _ in }
        ))
        var closeReasons: [String] = []
        let controller = HostPageViewController(
            url: url,
            proxy: proxy,
            port: 5173,
            onClose: { closeReasons.append($0) }
        )
        let webView = WKWebView()

        controller.webView(webView, didCommit: nil)
        controller.webView(webView, didFail: nil, withError: URLError(.cannotConnectToHost))

        XCTAssertEqual(closeReasons, [])
    }
}
#endif
