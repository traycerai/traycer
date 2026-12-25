import ExpoModulesCore
import UIKit

public final class ArtifactWebViewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ArtifactWebView")

    AsyncFunction("printPdf") { (html: String) -> String in
      try PdfPrinter.print(html).absoluteString
    }
    .runOnQueue(.main)

    // Marks a build that has the PDF view and the find bar.
    Constant("drawsPdf") { true }

    View(ArtifactWebView.self) {
      Events("onMessage", "onEnded")

      Prop("page") { (view: ArtifactWebView, page: String) in
        view.load(page)
      }

      Prop("scrolls") { (view: ArtifactWebView, scrolls: Bool) in
        view.setScrolls(scrolls)
      }

      AsyncFunction("send") { (view: ArtifactWebView, message: String) in
        view.send(message)
      }

      AsyncFunction("find") { (view: ArtifactWebView) in
        view.find()
      }

      AsyncFunction("snapshot") { (view: ArtifactWebView, promise: Promise) in
        view.snapshot(promise)
      }
    }

    View(ArtifactPdfView.self) {
      Events(
        "onPick", "onMark", "onSelection", "onLink", "onReady", "onPage", "onFail")

      Prop("uri") { (view: ArtifactPdfView, uri: URL) in
        view.load(uri)
      }

      Prop("marks") { (view: ArtifactPdfView, marks: [PdfMark]) in
        view.setMarks(marks)
      }

      Prop("drawing") { (view: ArtifactPdfView, drawing: Bool) in
        view.setDrawing(drawing)
      }

      AsyncFunction("find") { (view: ArtifactPdfView) in
        view.find()
      }

      AsyncFunction("rotate") { (view: ArtifactPdfView) in
        view.rotate()
      }

      AsyncFunction("goTo") { (view: ArtifactPdfView, page: Int) in
        view.goTo(page)
      }

      AsyncFunction("follow") { (view: ArtifactPdfView, heading: Int) in
        view.follow(heading)
      }

      AsyncFunction("reveal") { (view: ArtifactPdfView, id: String) in
        view.reveal(id)
      }

      AsyncFunction("pickSelection") { (view: ArtifactPdfView) in
        view.pickSelection()
      }
    }
  }
}
