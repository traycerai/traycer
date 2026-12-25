/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * `content-visibility: hidden` and `auto` stay out of the app, in style sheets,
 * classes, inline styles and library patches.
 *
 * Chromium 156, which the desktop app ships from Electron 45.8.1 on, stops the
 * whole page (`CHECK(!SkippedContainerRecalc())`, a security fix made fatal)
 * when a box such a rule skips holds a size container and what is in the
 * container changes. An ancestor's rule can't know what is inside: every
 * assistant row is a container (`@container`), and so is a diff, in a shadow
 * root. No order of our own reads and writes avoids it, and jsdom and
 * Playwright's Chrome don't show it; `browser-tests/chat-panel-drag.spec.ts`
 * does, in the desktop package's Electron.
 *
 * Use what keeps the content drawn or takes it out altogether: `visibility:
 * hidden`, `opacity: 0`, unmounting, or a held size
 * (`chat-timeline-panel-resize-snapshot.ts`). A place whose content is all ours
 * and holds no container is listed in {@link ALLOWED} with the reason.
 */
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const SOURCE_ROOTS = [
  "clients/desktop/src",
  "clients/gui-app/src",
  "clients/mobile/src",
  "clients/shared",
];

const ALLOWED: ReadonlyMap<string, string> = new Map([
  [
    "clients/gui-app/src/components/epic-canvas/pptx-preview/pptx-dom-renderer.ts",
    "A slide in its own shadow root with its own style sheet: the renderer makes every element in it, from text and pictures only, and none is a container.",
  ],
]);

/** `visible` skips nothing; everything else, a variable included, may. */
const CSS_DECLARATION = /content-visibility\s*:(?!\s*visible\b)/;
/** The attribute the engine's own style sheet gives the rule. */
const UNTIL_FOUND = "until-found";

function isVisible(node: ts.Expression): boolean {
  return ts.isStringLiteralLike(node) && node.text === "visible";
}

function nameOf(node: ts.Node): string | null {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node))
    return nameOf(node.argumentExpression);
  return null;
}

function namesTheProperty(node: ts.Node): boolean {
  const name = nameOf(node);
  return name === "contentVisibility" || name === "content-visibility";
}

/** CSS or a class in a string, a template or JSX text. */
function saysTheRule(node: ts.Node): boolean {
  return (
    (ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isJsxText(node)) &&
    (CSS_DECLARATION.test(node.text) || node.text === UNTIL_FOUND)
  );
}

/** The value a style object, an assignment or `setProperty` gives the property. */
function valueGiven(node: ts.Node): ts.Expression | null {
  if (ts.isPropertyAssignment(node) && namesTheProperty(node.name)) {
    return node.initializer;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    namesTheProperty(node.left)
  ) {
    return node.right;
  }
  if (
    ts.isCallExpression(node) &&
    nameOf(node.expression) === "setProperty" &&
    node.arguments.length > 1 &&
    namesTheProperty(node.arguments[0])
  ) {
    return node.arguments[1];
  }
  return null;
}

function setsTheRule(node: ts.Node): boolean {
  if (saysTheRule(node)) return true;
  const value = valueGiven(node);
  return value !== null && !isVisible(value);
}

/** The lines of `source` that set the rule. Comments and reads don't count. */
function linesThatSetIt(fileName: string, source: string): number[] {
  if (/\.(?:css|html)$/.test(fileName)) {
    const code = source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (text) =>
      text.replace(/[^\n]/g, " "),
    );
    return code
      .split("\n")
      .flatMap((line, index) =>
        CSS_DECLARATION.test(line) || line.includes(UNTIL_FOUND)
          ? [index + 1]
          : [],
      );
  }
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (setsTheRule(node)) {
      lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

const NAMES_IT = /content-?visibility|until-found/i;

function sourcesUnder(root: string): string[] {
  return readdirSync(path.join(REPO_ROOT, root), {
    recursive: true,
    encoding: "utf8",
  })
    .map((name) => path.posix.join(root, name.split(path.sep).join("/")))
    .filter(
      (name) =>
        /\.(?:[cm]?[jt]sx?|css|html)$/.test(name) &&
        !/(?:^|\/)(?:__tests__|node_modules|dist)\//.test(name),
    );
}

function read(name: string): string {
  return readFileSync(path.join(REPO_ROOT, name), "utf8");
}

describe("content-visibility stays out of the app", () => {
  it("is set by no source file outside the allowed ones, and by each of those", () => {
    const setters = SOURCE_ROOTS.flatMap(sourcesUnder).filter((name) => {
      const source = read(name);
      return NAMES_IT.test(source) && linesThatSetIt(name, source).length > 0;
    });
    expect(setters).toEqual([...ALLOWED.keys()]);
  });

  it("is added by no library patch", () => {
    const patches = readdirSync(path.join(REPO_ROOT, "patches")).map((name) =>
      path.posix.join("patches", name),
    );
    expect(patches.length).toBeGreaterThan(0);
    expect(
      patches.flatMap((name) =>
        read(name)
          .split("\n")
          .filter((line) => line.startsWith("+") && NAMES_IT.test(line))
          .map((line) => `${name}: ${line}`),
      ),
    ).toEqual([]);
  });

  it.each([
    ["a class", "a.tsx", 'const c = "flex [content-visibility:hidden]";'],
    [
      "a class with a variant",
      "a.tsx",
      'const c = <div className="[.dragging_&:not([data-kept])]:[content-visibility:hidden]" />;',
    ],
    ["auto", "a.tsx", "const c = `[content-visibility:auto] ${x}`;"],
    [
      "a sheet in a template",
      "a.ts",
      "const s = `${a} b { content-visibility: ${v}; }`;",
    ],
    ["a style object", "a.tsx", 'const s = { contentVisibility: "hidden" };'],
    [
      "a value we don't know",
      "a.tsx",
      "const s = { contentVisibility: value };",
    ],
    ["a style by hand", "a.ts", 'box.style.contentVisibility = "auto";'],
    [
      "setProperty",
      "a.ts",
      'box.style.setProperty("content-visibility", "hidden");',
    ],
    ["the attribute", "a.tsx", 'const d = <div hidden="until-found" />;'],
    ["a style sheet", "a.css", ".a {\n  content-visibility: auto;\n}"],
  ])("finds it as %s", (_form, fileName, source) => {
    expect(linesThatSetIt(fileName, source)).toHaveLength(1);
  });

  it.each([
    [
      "a comment",
      "a.ts",
      "// content-visibility: hidden skips it\nconst a = 1;",
    ],
    [
      "a comment in a sheet",
      "a.css",
      "/* content-visibility: hidden */ .a { top: 0; }",
    ],
    ["a read", "a.ts", 'if (style.contentVisibility === "hidden") stop();'],
    ["visible", "a.css", ".a { content-visibility: visible; }"],
    [
      "a question to the engine",
      "a.ts",
      "box.checkVisibility({ contentVisibilityAuto: true });",
    ],
  ])("leaves %s alone", (_form, fileName, source) => {
    expect(linesThatSetIt(fileName, source)).toEqual([]);
  });
});
