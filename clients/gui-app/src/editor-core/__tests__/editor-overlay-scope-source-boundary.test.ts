import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * Keep editor anchored subscriptions, position/DOM reads, and portals behind
 * editor-overlay-scope.ts / EditorOverlayPortal. API names below follow the
 * composed implementation: observeEditorOverlay + attachment.on/listen/read,
 * readEditorOverlayAnchor, useEditorOverlayState, and onEditorOverlayDetach.
 *
 * Narrow baselines: observe-mounted-editor-view.ts is the lifecycle primitive;
 * floating-draft-popover.tsx has two transaction callbacks that only remap
 * durable draft/submitted ranges; comment-composer.tsx has one disable/dirty
 * useEditorState call and one mountedEditorView Suggestion exit; the toolbar
 * position helper may use one mountedEditorView dispatch. The anchored draft
 * uses a canvas rect. Comment card menus and frame triggers are card/canvas
 * anchored. Toolbar button files are generic wrappers. Mermaid and wireframe
 * dialogs render only beneath gated node-view callers. BubbleMenu stays
 * registered; its visibility and nested controls must use the shared scope.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ROOTS = [
  "editor-core",
  "components/comments",
  "components/epic-canvas/renderers/artifact-quote",
] as const;
const SCOPE = "editor-core/editor-overlay-scope.ts";
const PORTAL = "editor-core/editor-overlay-portal.tsx";
const VIEW_CORE = "editor-core/observe-mounted-editor-view.ts";
const CANVAS_PORTAL = "components/comments/anchored-draft-popover.tsx";

const EVENT_BASELINE: Readonly<Partial<Record<string, ReadonlySet<string>>>> = {
  [VIEW_CORE]: new Set([
    'editor.on("mount",mount)',
    'editor.on("unmount",unmount)',
    'editor.off("mount",mount)',
    'editor.off("unmount",unmount)',
  ]),
  "components/comments/floating-draft-popover.tsx": new Set([
    'editor.on("transaction",handleTransaction)',
    'editor.off("transaction",handleTransaction)',
    'editor.on("transaction",mapSubmittedRange)',
    'editor.off("transaction",mapSubmittedRange)',
  ]),
};
const MOUNTED_VIEW_BASELINE: Readonly<
  Record<string, Readonly<Partial<Record<string, number>>>>
> = {
  "components/comments/comment-composer.tsx": {
    "mountedEditorView(editor)": 1,
  },
  "editor-core/toolbar/artifact-toolbar-position.ts": {
    "mountedEditorView(editor)": 1,
  },
};
const STATE_BASELINE: Readonly<Partial<Record<string, number>>> = {
  "components/comments/comment-composer.tsx": 1,
};
const PORTAL_BASELINE = new Set([CANVAS_PORTAL]);
const TOOLBAR = "editor-core/toolbar/artifact-toolbar.tsx";
const OVERLAY_BASELINE: Readonly<Partial<Record<string, readonly string[]>>> = {
  "components/comments/comment-thread-card.tsx": ["DropdownMenu"],
  "components/comments/frame-comments.tsx": ["TooltipWrapper"],
  "editor-core/toolbar/toolbar-button.tsx": ["TooltipWrapper"],
  "editor-core/toolbar/toolbar-action-button.tsx": ["TooltipWrapper"],
};
const EDITOR_RENDERERS: Readonly<Partial<Record<string, string>>> = {
  ArtifactQuoteTargets:
    "components/epic-canvas/renderers/artifact-quote/artifact-quote-popover.tsx",
  LinkPreview: "editor-core/links/artifact-link-popover.tsx",
  FormattingControls: TOOLBAR,
  MermaidFullscreenDialog:
    "editor-core/nodes/mermaid/mermaid-fullscreen-dialog.tsx",
  WireframeFullscreenDialog:
    "editor-core/nodes/wireframe/wireframe-fullscreen-dialog.tsx",
};
const OVERLAYS = new Set([
  "BubbleMenu",
  "FloatingMenu",
  "DropdownMenu",
  "DropdownMenuRoot",
  "Tooltip",
  "TooltipRoot",
  "TooltipWrapper",
  "Popover",
  "PopoverRoot",
  "HoverCard",
  "HoverCardRoot",
  "ContextMenu",
  "ContextMenuRoot",
  "Dialog",
  "DialogRoot",
  "AlertDialog",
  "AlertDialogRoot",
  "Select",
]);
function isVendor(name: string): boolean {
  return (
    OVERLAYS.has(name) || OVERLAYS.has(name.replace(/(?:Content|Portal)$/, ""))
  );
}
const ANCHORS = new Set([
  "dom",
  "coordsAtPos",
  "domAtPos",
  "posAtDOM",
  "posAtCoords",
  "focus",
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "__tests__") return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.tsx?$/.test(name) &&
      !/\.(test|spec)\.[cm]?tsx?$/.test(name) &&
      !name.endsWith(".d.ts")
      ? [full]
      : [];
  });
}
function compact(node: ts.Node, sf: ts.SourceFile): string {
  return node.getText(sf).replace(/\s+/g, "");
}
function line(node: ts.Node, sf: ts.SourceFile): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}
function nameOf(call: ts.CallExpression): string | undefined {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) return expression.text;
  return ts.isPropertyAccessExpression(expression)
    ? expression.name.text
    : undefined;
}
function hasId(node: ts.Node, name: string): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === name) found = true;
    if (!found) ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}
function imports(
  sf: ts.SourceFile,
  exported: string,
  from: (s: string) => boolean,
): Set<string> {
  const names = new Set<string>();
  for (const s of sf.statements)
    if (
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      from(s.moduleSpecifier.text) &&
      s.importClause?.namedBindings &&
      ts.isNamedImports(s.importClause.namedBindings)
    ) {
      for (const e of s.importClause.namedBindings.elements)
        if ((e.propertyName?.text ?? e.name.text) === exported)
          names.add(e.name.text);
    }
  return names;
}
function localOverlays(sf: ts.SourceFile): Set<string> {
  const names = new Set(OVERLAYS);
  for (const s of sf.statements)
    if (
      ts.isImportDeclaration(s) &&
      s.importClause?.namedBindings &&
      ts.isNamedImports(s.importClause.namedBindings)
    ) {
      for (const e of s.importClause.namedBindings.elements)
        if (isVendor(e.propertyName?.text ?? e.name.text))
          names.add(e.name.text);
    }
  return names;
}
function withinPortal(node: ts.Node, gates: ReadonlySet<string>): boolean {
  let child = node;
  for (
    let parent = child.parent;
    !ts.isSourceFile(child);
    parent = parent.parent
  ) {
    if (
      ts.isJsxElement(parent) &&
      gates.has(parent.openingElement.tagName.getText()) &&
      parent.children.some((element) => element === child)
    )
      return true;
    child = parent;
  }
  return false;
}

function rendererOwner(node: ts.Node): ts.FunctionDeclaration | undefined {
  for (
    let parent = node.parent;
    !ts.isSourceFile(parent);
    parent = parent.parent
  ) {
    if (ts.isFunctionDeclaration(parent)) return parent;
  }
  return undefined;
}

function toolbarShell(
  node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  sf: ts.SourceFile,
  gates: ReadonlySet<string>,
): boolean {
  const owner = rendererOwner(node);
  if (owner?.name?.text !== "ArtifactToolbar" || !ts.isJsxElement(node.parent))
    return false;
  const declarations =
    owner.body?.statements.flatMap((statement) =>
      ts.isVariableStatement(statement)
        ? [...statement.declarationList.declarations]
        : [],
    ) ?? [];
  const initializer = (name: string): string => {
    const declaration = declarations.find(
      (entry) => entry.name.getText(sf) === name,
    );
    return declaration?.initializer ? compact(declaration.initializer, sf) : "";
  };
  const children = node.parent.children.filter(
    (child) =>
      !ts.isJsxText(child) && !(ts.isJsxExpression(child) && !child.expression),
  );
  return (
    children.length === 1 &&
    ts.isJsxElement(children[0]) &&
    gates.has(children[0].openingElement.tagName.getText()) &&
    node.attributes.properties.some(
      (prop) =>
        ts.isJsxAttribute(prop) &&
        compact(prop, sf) === "shouldShow={shouldShow}",
    ) &&
    imports(sf, "editorOverlayAttachment", (name) =>
      name.endsWith("editor-overlay-scope"),
    ).has("editorOverlayAttachment") &&
    initializer("canShowToolbar").includes(
      "if(editorOverlayAttachment(currentEditor)===null)returnfalse;",
    ) &&
    initializer("shouldShow").includes(
      "return!suppressBubbleMenu&&canShowToolbar(currentEditor,from,to);",
    )
  );
}

function portalCall(call: ts.CallExpression, sf: ts.SourceFile): boolean {
  const named = imports(sf, "createPortal", (s) => s.includes("react-dom"));
  if (ts.isIdentifier(call.expression)) return named.has(call.expression.text);
  return (
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "createPortal"
  );
}

function scan(file: string): string[] {
  const rel = path.relative(SRC, file).split(path.sep).join("/");
  if (rel === SCOPE || rel === PORTAL) return [];
  const source = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: string[] = [];
  const gates = imports(sf, "EditorOverlayPortal", (name) =>
    name.endsWith("editor-overlay-portal"),
  );
  const overlays = localOverlays(sf);
  const events = EVENT_BASELINE[rel] ?? new Set<string>();
  const mountFns = imports(sf, "mountedEditorView", (s) =>
    s.replace(/\\/g, "/").endsWith("observe-mounted-editor-view"),
  );
  const observerFns = imports(sf, "observeMountedEditorView", (s) =>
    s.replace(/\\/g, "/").endsWith("observe-mounted-editor-view"),
  );
  const stateFns = imports(sf, "useEditorState", (s) => s === "@tiptap/react");
  const mountCounts = new Map<string, number>();
  let stateCount = 0;
  const viewVars = new Set<string>();
  const domVars = new Set<string>();
  const isView = (e: ts.Expression): boolean =>
    (ts.isIdentifier(e) && viewVars.has(e.text)) ||
    (ts.isPropertyAccessExpression(e) &&
      e.name.text === "view" &&
      hasId(e.expression, "editor")) ||
    (ts.isCallExpression(e) && mountFns.has(nameOf(e) ?? ""));
  const isDom = (e: ts.Expression): boolean =>
    (ts.isIdentifier(e) && domVars.has(e.text)) ||
    (ts.isPropertyAccessExpression(e) &&
      e.name.text === "dom" &&
      isView(e.expression));
  let changed = true;
  while (changed) {
    changed = false;
    const aliases = (n: ts.Node): void => {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer
      ) {
        if (isView(n.initializer) && !viewVars.has(n.name.text)) {
          viewVars.add(n.name.text);
          changed = true;
        }
        if (isDom(n.initializer) && !domVars.has(n.name.text)) {
          domVars.add(n.name.text);
          changed = true;
        }
      }
      ts.forEachChild(n, aliases);
    };
    aliases(sf);
  }
  const report = (node: ts.Node, kind: string): void => {
    out.push(
      `${rel}:${line(node, sf)} [${kind}] ${compact(node, sf).slice(0, 120)}`,
    );
  };
  const checkImports = (node: ts.CallExpression, method: string): void => {
    if (mountFns.has(method)) {
      const sig = compact(node, sf);
      const used = mountCounts.get(sig) ?? 0;
      mountCounts.set(sig, used + 1);
      if (used >= (MOUNTED_VIEW_BASELINE[rel]?.[sig] ?? 0))
        report(node, "mounted view");
    }
    if (observerFns.has(method) && rel !== VIEW_CORE)
      report(node, "mount observer");
    if (stateFns.has(method) && ++stateCount > (STATE_BASELINE[rel] ?? 0))
      report(node, "useEditorState");
  };
  const checkCall = (node: ts.CallExpression): void => {
    const method = nameOf(node) ?? "";
    checkImports(node, method);
    if (ts.isPropertyAccessExpression(node.expression)) {
      const recv = node.expression.expression;
      if (
        ["on", "off"].includes(method) &&
        hasId(recv, "editor") &&
        !events.has(compact(node, sf))
      ) {
        report(node, "editor event");
      }
      if (
        ["addEventListener", "removeEventListener"].includes(method) &&
        isDom(recv)
      ) {
        report(node, "editor DOM listener");
      }
    }
    if (portalCall(node, sf) && !PORTAL_BASELINE.has(rel))
      report(node, "createPortal");
    if (["tippy", "createTippy"].includes(method) && !withinPortal(node, gates))
      report(node, "tippy");
  };
  const checkMarkup = (
    node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  ): void => {
    const tag = node.tagName.getText(sf);
    if (withinPortal(node, gates)) return;
    if (EDITOR_RENDERERS[tag] !== undefined) report(node, "ungated renderer");
    if (!overlays.has(tag) && !isVendor(tag.split(".").at(-1) ?? tag)) return;

    const owner = rendererOwner(node)?.name?.text;
    if (owner !== undefined && EDITOR_RENDERERS[owner] === rel) return;
    if (OVERLAY_BASELINE[rel]?.includes(tag.replace(/(?:Content|Portal)$/, "")))
      return;
    if (
      rel === TOOLBAR &&
      tag === "BubbleMenu" &&
      toolbarShell(node, sf, gates)
    )
      return;
    report(node, "vendor overlay");
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) checkCall(node);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      checkMarkup(node);
    if (
      ts.isPropertyAccessExpression(node) &&
      ANCHORS.has(node.name.text) &&
      (isView(node.expression) || isDom(node.expression))
    )
      report(node, "editor anchor");
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

it("routes editor anchored subscriptions, anchors, and overlays through the shared scope", () => {
  const sourceFiles = ROOTS.flatMap((root) => files(path.join(SRC, root)));
  const violations = sourceFiles.flatMap(scan).sort();
  expect(violations).toEqual([]);
});
