import { readFileSync } from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { transform } from "lightningcss";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";

const ROOT = path.resolve(__dirname, "../..");
const SURFACES_CSS = readFileSync(
  path.resolve(ROOT, "styles/theme-surfaces.css"),
  "utf8",
);
const DIALOG_SCROLL_SURFACES = [
  "components/settings/panels/profile-edit-dialog-presentation.tsx",
  "components/settings/panels/add-provider-profile-dialog.tsx",
  "components/settings/panels/provider-custom-model-provider-dialog.tsx",
].map((file) => readFileSync(path.resolve(ROOT, file), "utf8"));

function popoverSurfaceSelector(css: string): string {
  const compiled = transform({
    filename: "theme-surfaces.css",
    code: Buffer.from(css),
    minify: false,
  }).code.toString();
  const block = compiled
    .split("}")
    .find((entry) => /background-color:\s*var\(--popover\)/.test(entry));
  if (block === undefined) {
    throw new Error(
      "Missing --popover surface fill rule in theme-surfaces.css",
    );
  }
  const openBrace = block.lastIndexOf("{");
  if (openBrace === -1) {
    throw new Error("Malformed --popover surface fill rule");
  }
  const selectorStart =
    openBrace > 0 ? block.lastIndexOf("{", openBrace - 1) + 1 : 0;
  return block.slice(selectorStart, openBrace).trim();
}

describe("theme surfaces", () => {
  it("keeps dialog surfaces outside each scrolling body", () => {
    for (const source of DIALOG_SCROLL_SURFACES) {
      expect(source).toMatch(/<DialogContent[\s\S]{0,500}overflow-hidden/);
      expect(source).toMatch(/className="[^"]*min-h-0[^"]*overflow-y-auto/);
    }
  });

  it("compiles overlay and composer surfaces with solid fills", () => {
    const compiled = transform({
      filename: "theme-surfaces.css",
      code: Buffer.from(SURFACES_CSS),
      minify: false,
    }).code.toString();

    expect(compiled).toMatch(/background-color:\s*var\(--popover\)/);
    expect(compiled).toMatch(/background-color:\s*var\(--canvas\)/);
  });

  it("excludes callout popovers from the generic popover surface fill while matching ordinary popovers", () => {
    const selector = popoverSurfaceSelector(SURFACES_CSS);
    const view = render(
      createElement(
        "div",
        null,
        createElement(
          Popover,
          { open: true },
          createElement(PopoverAnchor, null),
          createElement(PopoverContent, { "aria-label": "ordinary" }, "Menu"),
        ),
        createElement(
          Popover,
          { open: true },
          createElement(PopoverAnchor, null),
          createElement(
            PopoverContent,
            { appearance: "callout", "aria-label": "callout" },
            "Copy",
          ),
        ),
      ),
    );

    const ordinary = view.baseElement.querySelector('[aria-label="ordinary"]');
    const callout = view.baseElement.querySelector('[aria-label="callout"]');
    if (!(ordinary instanceof Element) || !(callout instanceof Element)) {
      throw new Error("Expected both PopoverContent elements to mount");
    }

    expect(ordinary.matches(selector)).toBe(true);
    expect(callout.matches(selector)).toBe(false);
  });

  it("never selects through :is(), which Chrome cannot file under the attribute", () => {
    const rulesWithIs: string[] = [];
    transform({
      filename: "theme-surfaces.css",
      code: Buffer.from(SURFACES_CSS),
      visitor: {
        Rule: {
          style(rule) {
            const selectsThroughIs = rule.value.selectors.some((selector) =>
              selector.some(
                (component) =>
                  component.type === "pseudo-class" && component.kind === "is",
              ),
            );
            if (selectsThroughIs) {
              rulesWithIs.push(
                `theme-surfaces.css:${String(rule.value.loc.line + 1)}`,
              );
            }
            return undefined;
          },
        },
      },
    });

    expect(rulesWithIs).toEqual([]);
  });
});
