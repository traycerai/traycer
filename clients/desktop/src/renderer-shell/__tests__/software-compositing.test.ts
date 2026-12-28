import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import type { AccessibilityThemeSnapshot } from "../../ipc-contracts/platform-types";
import { followSoftwareCompositing } from "../software-compositing";

const legacyTheme = {
  prefersReducedTransparency: false,
  shouldUseHighContrastColors: false,
  shouldUseInvertedColorScheme: false,
  shouldUseDarkColors: false,
};

function follow(initial: AccessibilityThemeSnapshot) {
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

  return { response, update };
}

it("keeps blur on across repeated snapshots from an older main process", async () => {
  const root = document.documentElement;
  const attribute = "data-software-compositing";
  onTestFinished(() => root.removeAttribute(attribute));
  const { response, update } = follow(legacyTheme);
  await response;
  expect(root.hasAttribute(attribute)).toBe(false);
  update(legacyTheme);
  expect(root.hasAttribute(attribute)).toBe(false);
});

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
  const { update, response } = follow({
    ...legacyTheme,
    softwareCompositing: false,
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
  update({ ...legacyTheme, softwareCompositing: true });
  await response;
  expect(skipsBlur()).toBe(true);
  update({ ...legacyTheme, softwareCompositing: false });
  expect(skipsBlur()).toBe(false);
});
