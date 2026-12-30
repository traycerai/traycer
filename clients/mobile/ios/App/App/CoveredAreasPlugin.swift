import Capacitor
import UIKit

/// Tells the page which parts of it the system covers right now
/// (`src/covered-areas.ts`): on the iPhone Duo, the clock and radios, which
/// take more of the screen while a badge beside them shows music, a call or a
/// timer. The safe area stays the same then, so nothing else says so.
///
/// Before iOS 27.1 the system does not tell, and this lists nothing.
@objc(CoveredAreasPlugin)
public class CoveredAreasPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CoveredAreasPlugin"
    public let jsName = "CoveredAreas"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
    ]

    private var areas: [CGRect] = []

    override public func load() {
        guard let webView = bridge?.webView else { return }
        let view = CoveredAreasView(frame: webView.bounds)
        view.onChange = { [weak self] areas in
            guard let self else { return }
            self.areas = areas
            self.notifyListeners("change", data: self.answer())
        }
        webView.addSubview(view)
    }

    @objc func get(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            call.resolve(self?.answer() ?? ["areas": []])
        }
    }

    private func answer() -> [String: Any] {
        ["areas": areas.map { area in
            ["x": Double(area.minX), "y": Double(area.minY), "width": Double(area.width), "height": Double(area.height)]
        }]
    }
}

/// Fills the web view, draws nothing and takes no touches. UIKit lays a view
/// out again when regions it read in `layoutSubviews` change.
private final class CoveredAreasView: UIView {
    var onChange: (([CGRect]) -> Void)?
    private var areas: [CGRect] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable)
    required init?(coder _: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard #available(iOS 27.1, *) else { return }
        let next = reservedRegions(kind: .occlusion).map(\.frame)
        guard next != areas else { return }
        areas = next
        onChange?(next)
    }
}
