import ExpoModulesCore
import UIKit

/// Command-Return on a hardware keyboard, while JavaScript listens for it.
public final class HardwareKeysModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HardwareKeys")

    Events("onCommandReturn")

    OnStartObserving("onCommandReturn") {
      DispatchQueue.main.async { [self] in
        CommandReturn.shared.start(for: self)
      }
    }

    OnStopObserving("onCommandReturn") {
      DispatchQueue.main.async { [self] in
        CommandReturn.shared.stop(for: self)
      }
    }

    OnDestroy {
      DispatchQueue.main.async { [self] in
        CommandReturn.shared.stop(for: self)
      }
    }
  }
}

/// The key command sits on the window's root view controller, which is in the
/// responder chain of a field on any screen or sheet. `UIApplication` ends that
/// chain, so it answers the command.
@MainActor
private final class CommandReturn {
  static let shared = CommandReturn()

  private weak var module: HardwareKeysModule?
  private weak var controller: UIViewController?
  private var command: UIKeyCommand?

  func start(for module: HardwareKeysModule) {
    remove()
    let command = UIKeyCommand(
      title: "Send",
      action: #selector(UIApplication.hardwareKeysCommandReturn(_:)),
      input: "\r",
      modifierFlags: .command
    )
    // Otherwise the text field being edited takes the key first.
    command.wantsPriorityOverSystemBehavior = true
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
    window?.rootViewController?.addKeyCommand(command)
    controller = window?.rootViewController
    self.command = command
    self.module = module
  }

  /// After a reload the old module can stop later than the new one starts.
  func stop(for module: HardwareKeysModule) {
    if self.module === module { remove() }
  }

  func press() {
    module?.sendEvent("onCommandReturn")
  }

  private func remove() {
    if let command { controller?.removeKeyCommand(command) }
    command = nil
    controller = nil
    module = nil
  }
}

extension UIApplication {
  @objc fileprivate func hardwareKeysCommandReturn(_ sender: UIKeyCommand) {
    CommandReturn.shared.press()
  }
}
