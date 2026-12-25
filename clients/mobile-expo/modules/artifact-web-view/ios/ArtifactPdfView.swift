import ExpoModulesCore
import PDFKit

/// A place on a page that has a comment. `box` is its left, top, right and
/// bottom as parts of the page the way it is shown, from 0 to 1.
struct PdfMark: Record {
  @Field var id: String = ""
  @Field var page: Int = 1
  @Field var box: [Double] = []
  @Field var picked: Bool = false
}

/// Shows a PDF, the places in it that have comments, and lets a person pick a
/// new one: some selected words, or an area drawn with a finger.
final class ArtifactPdfView: ExpoView, PDFViewDelegate, UIGestureRecognizerDelegate {
  let onPick = EventDispatcher()
  let onMark = EventDispatcher()
  let onSelection = EventDispatcher()
  let onLink = EventDispatcher()
  let onReady = EventDispatcher()
  let onPage = EventDispatcher()
  let onFail = EventDispatcher()

  private struct Drawn {
    let id: String
    let page: PDFPage
    let note: PDFAnnotation
  }

  private struct Heading {
    let item: PDFOutline
    let depth: Int
  }

  private let pdf = PDFView()
  private let area = AreaView()
  private var address: URL?
  private var marks: [PdfMark] = []
  private var drawn: [Drawn] = []
  private var headings: [Heading] = []
  /// How far the person turned the pages, in degrees.
  private var turned = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    pdf.displayMode = .singlePageContinuous
    pdf.displayDirection = .vertical
    pdf.autoScales = true
    pdf.backgroundColor = .clear
    pdf.delegate = self
    pdf.isFindInteractionEnabled = true
    addSubview(pdf)

    area.isHidden = true
    area.onDrawn = { [weak self] rect in self?.pickArea(rect) }
    addSubview(area)

    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
    tap.delegate = self
    pdf.addGestureRecognizer(tap)
    NotificationCenter.default.addObserver(
      self, selector: #selector(selectionChanged), name: .PDFViewSelectionChanged, object: pdf)
    NotificationCenter.default.addObserver(
      self, selector: #selector(pageChanged), name: .PDFViewPageChanged, object: pdf)
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    pdf.frame = bounds
    area.frame = bounds
  }

  func load(_ uri: URL) {
    guard uri != address else { return }
    address = uri
    drawn = []
    turned = 0
    guard let document = PDFDocument(url: uri), !document.isLocked, document.pageCount > 0 else {
      pdf.document = nil
      onFail()
      return
    }
    pdf.document = document
    draw()
    headings = document.outlineRoot.map { outline($0, depth: 0) } ?? []
    onReady([
      "pages": document.pageCount,
      "headings": headings.map { ["title": $0.item.label ?? "", "depth": $0.depth] },
    ])
  }

  private func outline(_ parent: PDFOutline, depth: Int) -> [Heading] {
    guard depth < 12 else { return [] }
    return (0..<parent.numberOfChildren).compactMap { parent.child(at: $0) }.flatMap {
      [Heading(item: $0, depth: depth)] + outline($0, depth: depth + 1)
    }
  }

  func follow(_ heading: Int) {
    guard headings.indices.contains(heading) else { return }
    let item = headings[heading].item
    if let place = item.destination ?? (item.action as? PDFActionGoTo)?.destination {
      pdf.go(to: place)
    } else if let url = (item.action as? PDFActionURL)?.url {
      onLink(["url": url.absoluteString])
    }
  }

  func goTo(_ page: Int) {
    if let page = pdf.document?.page(at: page - 1) { pdf.go(to: page) }
  }

  func rotate() {
    guard let document = pdf.document else { return }
    let here = pdf.currentPage
    turned = (turned + 90) % 360
    for index in 0..<document.pageCount {
      guard let page = document.page(at: index) else { continue }
      page.rotation = (page.rotation + 90) % 360
    }
    pdf.layoutDocumentView()
    if let here { pdf.go(to: here) }
  }

  /// Turns a page the way its file does, whatever the person turned it to since.
  private func upright(_ page: PDFPage) -> CGAffineTransform {
    CGAffineTransform(rotationAngle: -CGFloat(page.rotation - turned) * .pi / 180)
  }

  func setMarks(_ next: [PdfMark]) {
    marks = next
    draw()
  }

  func setDrawing(_ drawing: Bool) {
    area.isHidden = !drawing
    if drawing { pdf.clearSelection() }
  }

  /// Brings a comment's place to the middle of the screen.
  func reveal(_ id: String) {
    guard let mark = drawn.first(where: { $0.id == id }) else { return }
    let space = pdf.convert(pdf.bounds, to: mark.page).size
    let place = mark.note.bounds
    pdf.go(
      to: place.insetBy(
        dx: min(0, (place.width - space.width) / 2),
        dy: min(0, (place.height - space.height) / 2)),
      on: mark.page)
  }

  func find() {
    pdf.findInteraction.presentFindNavigator(showingReplace: false)
  }

  func pickSelection() {
    guard let selection = pdf.currentSelection, selection.pages.count == 1,
      let page = selection.pages.first
    else { return }
    report(selection.bounds(for: page), on: page, quote: selection.string ?? "")
    pdf.clearSelection()
  }

  private func pickArea(_ rect: CGRect) {
    let start = area.convert(rect.origin, to: pdf)
    guard let page = pdf.page(for: start, nearest: true) else { return }
    report(pdf.convert(area.convert(rect, to: pdf), to: page), on: page, quote: "")
  }

  private func report(_ place: CGRect, on page: PDFPage, quote: String) {
    guard let document = pdf.document else { return }
    let turn = upright(page)
    let shown = page.bounds(for: .cropBox).applying(turn)
    let box = place.applying(turn)
    guard shown.width > 0, shown.height > 0 else { return }
    onPick([
      "page": document.index(for: page) + 1,
      "box": [
        Double((box.minX - shown.minX) / shown.width),
        Double((shown.maxY - box.maxY) / shown.height),
        Double((box.maxX - shown.minX) / shown.width),
        Double((shown.maxY - box.minY) / shown.height),
      ],
      "quote": quote,
    ])
  }

  private func draw() {
    for mark in drawn { mark.page.removeAnnotation(mark.note) }
    drawn = []
    guard let document = pdf.document else { return }
    for mark in marks where mark.box.count == 4 {
      guard mark.page >= 1, mark.page <= document.pageCount,
        let page = document.page(at: mark.page - 1)
      else { continue }
      let turn = upright(page)
      let shown = page.bounds(for: .cropBox).applying(turn)
      let place = CGRect(
        x: shown.minX + shown.width * mark.box[0],
        y: shown.maxY - shown.height * mark.box[3],
        width: shown.width * (mark.box[2] - mark.box[0]),
        height: shown.height * (mark.box[3] - mark.box[1])
      ).applying(turn.inverted())
      let note = PDFAnnotation(bounds: place, forType: .square, withProperties: nil)
      note.color = .systemYellow
      note.interiorColor = UIColor.systemYellow.withAlphaComponent(mark.picked ? 0.35 : 0.2)
      let border = PDFBorder()
      border.lineWidth = mark.picked ? 2 : 1
      note.border = border
      page.addAnnotation(note)
      drawn.append(Drawn(id: mark.id, page: page, note: note))
    }
  }

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    let point = tap.location(in: pdf)
    guard let page = pdf.page(for: point, nearest: false) else { return }
    let place = pdf.convert(point, to: page)
    let mark = drawn.last {
      $0.page === page && $0.note.bounds.insetBy(dx: -6, dy: -6).contains(place)
    }
    if let mark { onMark(["id": mark.id]) }
  }

  @objc private func selectionChanged() {
    let words = pdf.currentSelection?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    onSelection(["selected": !words.isEmpty && pdf.currentSelection?.pages.count == 1])
  }

  @objc private func pageChanged() {
    guard let page = pdf.currentPage, let document = pdf.document else { return }
    onPage(["page": document.index(for: page) + 1])
  }

  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
    onLink(["url": url.absoluteString])
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}

/// Lies over the pages while an area is drawn, so that a finger draws in place
/// of scrolling.
private final class AreaView: UIView {
  var onDrawn: ((CGRect) -> Void)?

  private let shape = CAShapeLayer()
  private var start: CGPoint?

  init() {
    super.init(frame: .zero)
    backgroundColor = .clear
    shape.fillColor = UIColor.systemYellow.withAlphaComponent(0.25).cgColor
    shape.strokeColor = UIColor.systemYellow.cgColor
    shape.lineWidth = 2
    layer.addSublayer(shape)
  }

  required init?(coder: NSCoder) {
    nil
  }

  private func rect(to touch: UITouch) -> CGRect? {
    guard let start else { return nil }
    let end = touch.location(in: self)
    return CGRect(
      x: min(start.x, end.x), y: min(start.y, end.y),
      width: abs(end.x - start.x), height: abs(end.y - start.y))
  }

  private func clear() {
    start = nil
    shape.path = nil
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    start = touches.first?.location(in: self)
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first, let rect = rect(to: touch) else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    shape.path = UIBezierPath(roundedRect: rect, cornerRadius: 4).cgPath
    CATransaction.commit()
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    let drawn = touches.first.flatMap { rect(to: $0) }
    clear()
    if let drawn, drawn.width >= 8, drawn.height >= 8 { onDrawn?(drawn) }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    clear()
  }
}
