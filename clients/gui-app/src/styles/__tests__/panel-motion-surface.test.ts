import { readFileSync } from "node:fs";
import path from "node:path";
import { transform, type Selector, type SelectorComponent } from "lightningcss";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(
  path.resolve(__dirname, "../theme-surfaces.css"),
  "utf8",
);

function selectorKey(component: SelectorComponent): string {
  if (component.type !== "attribute") return component.type;
  const { operation } = component;
  return operation
    ? `[${component.name}="${operation.value}"]`
    : `[${component.name}]`;
}

// The surface `X` of a `:root X` selector.
function surfaceUnderRoot(selector: Selector): string | null {
  if (selector.length < 3) return null;
  const [root, combinator, ...target] = selector;
  if (
    root.type !== "pseudo-class" ||
    root.kind !== "root" ||
    combinator.type !== "combinator"
  ) {
    return null;
  }
  return target.map(selectorKey).join("");
}

function surfacesWithDuration(): Set<string> {
  const surfaces = new Set<string>();
  transform({
    filename: "theme-surfaces.css",
    code: Buffer.from(CSS),
    visitor: {
      Rule: {
        style(rule) {
          const setsDuration = rule.value.declarations.declarations.some(
            (declaration) =>
              declaration.property === "unparsed" &&
              declaration.value.propertyId.property === "animation-duration" &&
              declaration.value.value.some(
                (token) =>
                  token.type === "var" &&
                  token.value.name.ident === "--panel-motion-duration",
              ),
          );
          if (!setsDuration) return undefined;
          for (const selector of rule.value.selectors) {
            const surface = surfaceUnderRoot(selector);
            if (surface !== null) surfaces.add(surface);
          }
          return undefined;
        },
      },
    },
  });
  return surfaces;
}

describe("panel motion duration bridge", () => {
  it("routes core animated surfaces through the effective duration variable", () => {
    const selectors = surfacesWithDuration();
    for (const selector of [
      '[data-slot="dialog-content"]',
      '[data-slot="dialog-overlay"]',
      '[data-slot="popover-content"]',
      '[data-slot="dropdown-menu-content"]',
      '[data-slot="dropdown-menu-sub-content"]',
      '[data-slot="context-menu-content"]',
      '[data-slot="context-menu-sub-content"]',
      '[data-slot="select-content"]',
      '[data-slot="hover-card-content"]',
      '[data-slot="tooltip-content"]',
      '[data-slot="sheet-content"]',
      '[data-slot="sheet-overlay"]',
      '[data-slot="drawer-content"]',
      '[data-slot="drawer-overlay"]',
      '[data-slot="collapsible-content"]',
      '[data-slot="sidebar-gap"]',
      "[data-landing-terminal-panel]",
    ]) {
      expect(selectors).toContain(selector);
    }
    expect(CSS).toContain("--panel-motion-duration");
    expect(CSS).toMatch(/animation-duration:\s*var\(--panel-motion-duration\)/);
    expect(CSS).toMatch(
      /transition-duration:\s*var\(--panel-motion-duration\)/,
    );
  });
});
