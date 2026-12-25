import UIKit

/// Lays a document out on A4 pages, as printing it would.
enum PdfPrinter {
  static func print(_ html: String) throws -> URL {
    let paper = CGRect(x: 0, y: 0, width: 595.2, height: 841.8)
    let renderer = UIPrintPageRenderer()
    renderer.addPrintFormatter(
      UIMarkupTextPrintFormatter(markupText: html), startingAtPageAt: 0)
    // Both are read-only outside a print job, and are set by key.
    renderer.setValue(paper, forKey: "paperRect")
    renderer.setValue(paper.insetBy(dx: 40, dy: 48), forKey: "printableRect")

    let data = NSMutableData()
    UIGraphicsBeginPDFContextToData(data, paper, nil)
    let pages = renderer.numberOfPages
    renderer.prepare(forDrawingPages: NSRange(location: 0, length: pages))
    for page in 0..<pages {
      UIGraphicsBeginPDFPage()
      renderer.drawPage(at: page, in: UIGraphicsGetPDFContextBounds())
    }
    UIGraphicsEndPDFContext()

    let file = FileManager.default.temporaryDirectory
      .appendingPathComponent(UUID().uuidString)
      .appendingPathExtension("pdf")
    try data.write(to: file, options: .atomic)
    return file
  }
}
