/**
 * The curated CDP vocabulary's encode/decode table: one `BrowserCdpCommand`
 * becomes one raw CDP method call, and that call's unvalidated reply becomes
 * one `BrowserCdpResult`.
 *
 * Pure over `send`, so both runtimes that reach a real CDP endpoint - the
 * host's in-process Playwright session and the desktop shell's
 * `webContents.debugger` behind the host-to-renderer-to-IPC bridge - drive the
 * same decode. The method each kind sends comes from `contracts.ts`'s
 * `CURATED_CDP_METHOD_BY_KIND`, so the enumerated method set has one home.
 */
import {
  browserCdpValueSchema,
  CURATED_CDP_METHOD_BY_KIND,
  type BrowserCdpCommand,
  type BrowserCdpFrameInfo,
  type BrowserCdpResult,
  type BrowserCdpV211CommandKind,
  type BrowserCdpV212CommandKind,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserCompositionOperation } from "./composition";

/** One raw CDP call: method, params, and the transport's unvalidated reply. */
export type CuratedCdpSend = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

export const BROWSER_TEXT_INPUT_TYPES = [
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
];

/**
 * Isolated-world source for the shared expected-empty and focused-resume policy.
 * Each observer owns its own document identity, watch and report ordering.
 */
export const MARKED_COMPOSITION_WATCH_POLICY_SOURCE = `(() => {
  function isEditable(active, keyboard) {
    if (!active?.isConnected) return false;
    const realm = active.ownerDocument.defaultView;
    if (!realm) return false;
    if (active instanceof realm.HTMLInputElement) {
      if (!${JSON.stringify(BROWSER_TEXT_INPUT_TYPES)}.includes(active.type) ||
          (!keyboard && active.type === "number")) return false;
    } else if (!(active instanceof realm.HTMLTextAreaElement)) {
      return active instanceof realm.HTMLElement && active.isContentEditable;
    }
    return !active.readOnly && !active.matches(":disabled");
  }
  function activeEditable() {
    const active = document.activeElement;
    return isEditable(active, false) ? active : null;
  }
  function readTextFocus() {
    const roots = [];
    const frames = [];
    let active = document.activeElement;
    while (active) {
      const shadow = active.shadowRoot;
      if (shadow?.activeElement) {
        roots.push(shadow);
        active = shadow.activeElement;
        continue;
      }
      if (active.localName !== "iframe" && active.localName !== "frame") break;
      frames.push(active);
      const child = active.contentDocument;
      if (!child) return { editable: true, roots, frames };
      if (child.defaultView) roots.push(child.defaultView);
      active = child.activeElement;
    }
    return { editable: isEditable(active, true), roots, frames };
  }
  // The element focus rests on in a document or a shadow root, open roots
  // inside it included.
  function focusedIn(root) {
    let active = root.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }
  // One root's part of a tap's read: the frame element focus continues into,
  // which the caller reads next inside that frame, or whether the focused
  // element takes text.
  function focusStep(root) {
    const active = focusedIn(root);
    if (active?.localName === "iframe" || active?.localName === "frame") return active;
    return isEditable(active, true);
  }
  return {
    activeEditable,
    readTextFocus,
    focusedIn,
    focusStep,
    canResume: (target) => activeEditable() === target,
    observesEnd: (target, paused, event) =>
      !paused && target.isConnected && target.ownerDocument === document &&
      event.composedPath()[0] === target,
  };
})()`;

/**
 * Send a validated operation to Chromium's focused widget on the caller's
 * ordered input lane. An empty snapshot and cancellation use the same command.
 */
export async function dispatchMarkedComposition(
  send: CuratedCdpSend,
  operation: BrowserCompositionOperation,
): Promise<void> {
  if (operation.kind === "commit") {
    await send("Input.insertText", { text: operation.text });
    return;
  }
  const params =
    operation.kind === "update"
      ? {
          text: operation.text,
          selectionStart: operation.selectionStart,
          selectionEnd: operation.selectionEnd,
        }
      : { text: "", selectionStart: 0, selectionEnd: 0 };
  await send("Input.imeSetComposition", params);
}

/**
 * Rejects (never resolves `ok: false`) when the transport rejects or the reply
 * is malformed; each runtime classifies that rejection into its own transport
 * error vocabulary.
 */
export async function dispatchCuratedCdp(
  send: CuratedCdpSend,
  command: BrowserCdpCommand,
): Promise<BrowserCdpResult> {
  switch (command.kind) {
    case "cdpNavigate": {
      const response = requireRecord(
        await sendCommand(send, command),
        "Page.navigate",
      );
      return {
        kind: command.kind,
        ok: true,
        errorText: nullableString(response.errorText),
      };
    }
    case "cdpCaptureScreenshot": {
      const response = requireRecord(
        await sendCommand(send, command),
        "Page.captureScreenshot",
      );
      return {
        kind: command.kind,
        ok: true,
        dataBase64: requireString(response.data, "Page.captureScreenshot.data"),
      };
    }
    case "cdpGetFrameTree": {
      const response = requireRecord(
        await sendCommand(send, command),
        "Page.getFrameTree",
      );
      return {
        kind: command.kind,
        ok: true,
        frames: flattenFrameTree(
          requireRecord(response.frameTree, "Page.getFrameTree.frameTree"),
        ),
      };
    }
    case "cdpCreateIsolatedWorld": {
      const response = requireRecord(
        await sendCommand(send, command),
        "Page.createIsolatedWorld",
      );
      return {
        kind: command.kind,
        ok: true,
        executionContextId: requireNumber(
          response.executionContextId,
          "Page.createIsolatedWorld.executionContextId",
        ),
      };
    }
    case "cdpEvaluate":
    case "cdpCallFunctionOn":
      return remoteObjectResult(command.kind, await sendCommand(send, command));
    case "cdpGetNavigationHistory": {
      const response = requireRecord(
        await sendCommand(send, command),
        "Page.getNavigationHistory",
      );
      if (!Array.isArray(response.entries)) {
        throw invalidResponse("Page.getNavigationHistory.entries");
      }
      return {
        kind: command.kind,
        ok: true,
        currentIndex: requireSafeInteger(
          response.currentIndex,
          "Page.getNavigationHistory.currentIndex",
        ),
        entries: response.entries.map((value: unknown) => {
          const entry = requireRecord(value, "Page.getNavigationHistory.entry");
          return {
            id: requireSafeInteger(
              entry.id,
              "Page.getNavigationHistory.entry.id",
            ),
            url: requireString(
              entry.url,
              "Page.getNavigationHistory.entry.url",
            ),
            title: nullableString(entry.title) ?? "",
          };
        }),
      };
    }
    case "cdpApplyTextEdit":
      throw new Error("Field edits require the native field reader handler");
    case "cdpTouchSelectionHandle":
    case "cdpDropTouchSelectionHandle":
    case "cdpRefreshTouchSelection":
    case "cdpTouchMenuAction":
      throw new Error(
        "Touch gesture commands require the desktop touch handler",
      );
    case "cdpReleaseObject":
    case "cdpDispatchMouseEvent":
    case "cdpDispatchPointerEvent":
    case "cdpDispatchTouchEvent":
    case "cdpInsertText":
    case "cdpInsertNativeText":
    case "cdpDispatchKeyEvent":
    case "cdpDispatchNativeKeyEvent":
    case "cdpSetDeviceMetricsOverride":
    case "cdpNavigateToHistoryEntry":
    case "cdpReload":
      await sendCommand(send, command);
      return { kind: command.kind, ok: true };
    case "cdpDescribeNode": {
      const response = requireRecord(
        await sendCommand(send, command),
        "DOM.describeNode",
      );
      const node = requireRecord(response.node, "DOM.describeNode.node");
      return {
        kind: command.kind,
        ok: true,
        frameId: nullableString(node.frameId),
      };
    }
    case "cdpResolveClosedRoot":
      return {
        kind: command.kind,
        ok: true,
        objectId: await resolveClosedRoot(
          send,
          command.objectId,
          command.executionContextId,
        ),
      };
    default: {
      const exhaustive: never = command;
      throw new Error(
        `Unhandled browser CDP command: ${JSON.stringify(exhaustive)}`,
      );
    }
  }
}

/**
 * The closed shadow root `objectId` hosts, as an object in the world
 * `executionContextId` names, or `null` when it hosts none. The browser also
 * lists the roots of its own controls (`user-agent`) and open ones. Throws
 * when a command fails. The caller releases the root.
 */
export async function resolveClosedRoot(
  send: CuratedCdpSend,
  objectId: string,
  executionContextId: number,
): Promise<string | null> {
  const described = requireRecord(
    await send("DOM.describeNode", { objectId }),
    "DOM.describeNode",
  );
  const { shadowRoots } = requireRecord(
    described.node,
    "DOM.describeNode.node",
  );
  const closed = Array.isArray(shadowRoots)
    ? shadowRoots.find(
        (root: unknown) => isRecord(root) && root.shadowRootType === "closed",
      )
    : undefined;
  if (closed === undefined) return null;
  const resolved = requireRecord(
    await send("DOM.resolveNode", {
      backendNodeId: requireNumber(
        requireRecord(closed, "DOM.describeNode.shadowRoot").backendNodeId,
        "DOM.describeNode.shadowRoot.backendNodeId",
      ),
      executionContextId,
    }),
    "DOM.resolveNode",
  );
  return requireString(
    requireRecord(resolved.object, "DOM.resolveNode.object").objectId,
    "DOM.resolveNode.object.objectId",
  );
}

function sendCommand(
  send: CuratedCdpSend,
  command: Exclude<
    BrowserCdpCommand,
    {
      kind:
        | "cdpApplyTextEdit"
        | BrowserCdpV211CommandKind
        | BrowserCdpV212CommandKind;
    }
  >,
): Promise<unknown> {
  return send(
    CURATED_CDP_METHOD_BY_KIND[command.kind],
    encodeCdpParams(command),
  );
}

/**
 * Null is absence throughout the curated vocabulary, so a null-valued field is
 * omitted rather than sent as a literal null - an omitted param is exactly what
 * makes CDP apply its own default (`Runtime.evaluate` without `contextId`
 * evaluates in the main world). `target` is the one curated-only field: it is
 * addressing rather than a CDP param, and flattens into the two mutually
 * exclusive raw fields `Runtime.callFunctionOn` accepts.
 */
function encodeCdpParams(command: BrowserCdpCommand): Record<string, unknown> {
  const fields: Readonly<Record<string, unknown>> = command;
  const params: Record<string, unknown> = {};
  for (const field of Object.keys(fields)) {
    const value = fields[field];
    // A native input's frame document is the desktop's check, not a CDP param.
    if (
      field === "kind" ||
      field === "target" ||
      field === "frameDocument" ||
      value === null
    ) {
      continue;
    }
    params[field] = value;
  }
  if (command.kind === "cdpCallFunctionOn") {
    if (command.target.kind === "object") {
      params.objectId = command.target.objectId;
    } else {
      params.executionContextId = command.target.executionContextId;
    }
  }
  return params;
}

function remoteObjectResult(
  kind: "cdpEvaluate" | "cdpCallFunctionOn",
  value: unknown,
): BrowserCdpResult {
  const response = requireRecord(value, kind);
  const result = requireRecord(response.result, `${kind}.result`);
  const exceptionDetails = isRecord(response.exceptionDetails)
    ? response.exceptionDetails
    : null;
  return {
    kind,
    ok: true,
    value: browserCdpValueSchema.parse(
      result.value === undefined
        ? { kind: "undefined" }
        : { kind: "json", value: result.value },
    ),
    objectId: nullableString(result.objectId),
    exceptionDescription:
      exceptionDetails === null ? null : describeException(exceptionDetails),
  };
}

/**
 * `exceptionDetails.text` alone is a generic CDP placeholder ("Uncaught" /
 * "Uncaught (in promise)") whenever the thrown/rejected value isn't itself an
 * `Error` with a message baked into that placeholder - a syntax error's real
 * reason lives only in `exceptionDetails.exception.description`, and a
 * rejected primitive (`Promise.reject("boom")`) has no `description` at all
 * and would otherwise vanish entirely behind the bare placeholder. Enriching
 * only when `text` is one of the known-generic placeholders leaves the
 * already-informative case (a thrown `Error`, whose `text` already includes
 * its message) untouched. `browser-cell-runner-page.ts` keeps a separate
 * first-line-only variant for cell output; the two are intentionally not
 * shared.
 */
const GENERIC_EXCEPTION_TEXT = new Set(["Uncaught", "Uncaught (in promise)"]);

function describeException(exceptionDetails: Record<string, unknown>): string {
  const text = nullableString(exceptionDetails.text) ?? "Uncaught exception";
  if (!GENERIC_EXCEPTION_TEXT.has(text)) return text;
  const exception = isRecord(exceptionDetails.exception)
    ? exceptionDetails.exception
    : null;
  if (exception === null) return text;
  const description = nullableString(exception.description);
  if (description !== null) return `${text}: ${description}`;
  if ("value" in exception)
    return `${text}: ${JSON.stringify(exception.value)}`;
  return text;
}

function flattenFrameTree(
  root: Record<string, unknown>,
): BrowserCdpFrameInfo[] {
  const frames: BrowserCdpFrameInfo[] = [];
  collectFrameTreeNode(root, frames);
  return frames;
}

function collectFrameTreeNode(
  node: Record<string, unknown>,
  frames: BrowserCdpFrameInfo[],
): void {
  const frame = requireRecord(node.frame, "Page.getFrameTree.frame");
  frames.push({
    frameId: requireString(frame.id, "Page.getFrameTree.frame.id"),
    parentFrameId: nullableString(frame.parentId),
    url: requireString(frame.url, "Page.getFrameTree.frame.url"),
  });
  if (node.childFrames === undefined) return;
  if (!Array.isArray(node.childFrames)) {
    throw invalidResponse("Page.getFrameTree.childFrames");
  }
  for (const child of node.childFrames) {
    collectFrameTreeNode(
      requireRecord(child, "Page.getFrameTree.childFrame"),
      frames,
    );
  }
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse(field);
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalidResponse(field);
  return value;
}

function requireNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(field);
  }
  return value;
}

/** For a field the result schema types `.int()`: a fractional id would pass decode here and fail the frame's parse instead. */
function requireSafeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw invalidResponse(field);
  }
  return value;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function invalidResponse(field: string): Error {
  return new Error(`Malformed CDP response: ${field}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
