/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A touch screen's Safari answers a tap on something that shows content on
 * `:hover` by showing it and keeping the click back, so the person taps twice.
 * A hand-written rule that shows or hides on hover applies only where a pointer
 * can hover (Tailwind's `hover:` variants already do), unless that tap is a
 * finger's only way to what it shows.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOWS_OR_HIDES = /(^|;)\s*(display|visibility|opacity|width)\s*:/;
/** The handle is drawn without hover too, only fainter. */
const DRAWN_ANYWAY =
  ".tc-node-wireframe__preview:hover .tc-node-wireframe__resize-handle";
/**
 * Block toolbars, shown on hover everywhere: a tap on a diagram opens it large
 * and selects nothing, so hover is how a finger could get the bar and its
 * "Edit source".
 */
const FINGER_NEEDS_HOVER = [
  [
    ".tc-node-mermaid:hover > .tc-node-block-toolbar",
    ".tc-node-wireframe:hover > .tc-node-block-toolbar",
    ".tc-node-mermaid:focus-within > .tc-node-block-toolbar",
    ".tc-node-wireframe:focus-within > .tc-node-block-toolbar",
    ".tc-node-mermaid.is-selected > .tc-node-block-toolbar",
    ".tc-node-wireframe.is-selected > .tc-node-block-toolbar",
    ".tc-node-mermaid.ProseMirror-selectednode > .tc-node-block-toolbar",
    ".tc-node-wireframe.ProseMirror-selectednode > .tc-node-block-toolbar",
  ].join(", "),
  [
    ".tc-node-app:hover > .tc-node-block-toolbar",
    ".tc-node-app:focus-within > .tc-node-block-toolbar",
  ].join(", "),
];

interface Rule {
  /** The enclosing at-rules and selectors, outermost first, then its own. */
  readonly chain: ReadonlyArray<string>;
  readonly body: string;
}

function rulesOf(file: string): Rule[] {
  const css = readFileSync(path.join(SRC, file), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const rules: Rule[] = [];
  const open: { prelude: string; body: string }[] = [];
  let text = "";
  for (const char of css) {
    if (char === "{") {
      const cut = text.lastIndexOf(";") + 1;
      const parent = open.at(-1);
      if (parent !== undefined) parent.body += text.slice(0, cut);
      open.push({
        prelude: text.slice(cut).replace(/\s+/g, " ").trim(),
        body: "",
      });
      text = "";
    } else if (char === "}") {
      const closed = open.pop();
      if (closed === undefined) throw new Error(`unbalanced ${file}`);
      rules.push({
        chain: [...open.map((outer) => outer.prelude), closed.prelude],
        body: closed.body + text,
      });
      text = "";
    } else {
      text += char;
    }
  }
  return rules;
}

const rules = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".css"))
  .flatMap(rulesOf);

const under = (rule: Rule, media: string): boolean =>
  rule.chain.some((part) => part.startsWith("@media") && part.includes(media));

describe("hand-written hover rules", () => {
  it("show or hide nothing on a touch screen", () => {
    const unguarded = rules
      .filter(
        (rule) =>
          rule.chain.some((part) => part.includes(":hover")) &&
          SHOWS_OR_HIDES.test(rule.body) &&
          !under(rule, "(hover: hover)"),
      )
      .map((rule) => rule.chain.join(" { "))
      .filter(
        (found) =>
          !found.includes(DRAWN_ANYWAY) && !FINGER_NEEDS_HOVER.includes(found),
      );

    expect(unguarded).toEqual([]);
  });

  it("show a finger the block toolbars", () => {
    for (const selectors of FINGER_NEEDS_HOVER) {
      const rule = rules.find(
        (candidate) => candidate.chain.join(" { ") === selectors,
      );
      expect(rule?.body, selectors).toMatch(/\bopacity:\s*1;/);
      expect(rule?.body, selectors).toMatch(/\bpointer-events:\s*auto;/);
    }
  });

  it("show a touch screen the selected header tab's close button", () => {
    const touch = rules.filter((rule) => under(rule, "(hover: none)"));
    const body = (part: string) =>
      touch.find(
        (rule) =>
          rule.chain.at(-1) ===
          `.group\\/tab[aria-selected="true"] .header-tab-${part}`,
      )?.body;

    expect(body("title")).toContain("padding-inline-end:");
    expect(body("trailing-slot")).toMatch(/\bopacity:\s*1;/);
    expect(body("trailing-slot")).toMatch(/\bwidth:\s*[1-9]/);
    expect(body("close-button")).toMatch(/\bpointer-events:\s*auto;/);
  });
});
