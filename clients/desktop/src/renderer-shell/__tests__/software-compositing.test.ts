import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import type { AccessibilityThemeSnapshot } from "../../ipc-contracts/platform-types";
import { followSoftwareCompositing } from "../software-compositing";

it("switches the desktop overlay rule live and ignores an older startup reply", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(join(__dirname, "../index.css"), "utf8");
  const overlay = document.createElement("div");
  overlay.dataset.slot = "dialog-overlay";
  document.head.append(style);
  document.body.append(overlay);
  onTestFinished(() => {
    document.documentElement.removeAttribute("data-software-compositing");
    overlay.remove();
    style.remove();
  });
  const initial = {
    softwareCompositing: false,
    prefersReducedTransparency: false,
    shouldUseHighContrastColors: false,
    shouldUseInvertedColorScheme: false,
    shouldUseDarkColors: false,
  };
  const response = Promise.resolve(initial);
  let update: (theme: AccessibilityThemeSnapshot) => void = () => {
    throw new Error("Missing theme listener");
  };
  followSoftwareCompositing({
    getAccessibilityTheme: () => response,
    onAccessibilityThemeChange: (listener) => {
      update = listener;
      return { dispose: () => undefined };
    },
  });

  // jsdom ignores a whole rule in getComputedStyle when one selector
  // targets ::backdrop. Match the actual selector list against the overlay.
  function skipsBlur(): boolean {
    return Array.from(style.sheet?.cssRules ?? []).some(
      (rule) =>
        rule instanceof CSSStyleRule &&
        rule.style.getPropertyValue("backdrop-filter") === "none" &&
        overlay.matches(rule.selectorText),
    );
  }
  update({ ...initial, softwareCompositing: true });
  await response;
  expect(skipsBlur()).toBe(true);
  update(initial);
  expect(skipsBlur()).toBe(false);
});
