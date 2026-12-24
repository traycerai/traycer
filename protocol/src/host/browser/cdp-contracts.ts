/**
 * Curated CDP vocabulary carried by the Electron-tab transport.
 *
 * Address-free on purpose: a command names what to do, never which native
 * session does it. `contracts.ts` wraps these in the `browser.sessions` frames
 * that carry the addressing. Direct commands use `cdp-dispatch.ts`; field
 * edits are handled by the native reader. Re-exported from `contracts.ts`,
 * so consumers keep importing the whole browser vocabulary from one path.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  BROWSER_TEXT_EDIT_LIMIT,
  browserFieldReaderSampleSchema,
  browserTextEditSelectionSchema,
} from "./field-reader";

const browserCdpErrorSchema = lazySchema(() =>
  z
    .object({
      kind: z.enum(["not_attached", "tab_not_found", "cdp_error"]),
      message: z.string(),
      code: z.number().nullable(),
    })
    .strict(),
);
export type BrowserCdpError = z.infer<typeof browserCdpErrorSchema>;

const browserCdpFrameInfoSchema = lazySchema(() =>
  z
    .object({
      frameId: z.string(),
      parentFrameId: z.string().nullable(),
      url: z.string(),
    })
    .strict(),
);
export type BrowserCdpFrameInfo = z.infer<typeof browserCdpFrameInfoSchema>;

/** Logical page target. Native CDP session ids never cross the host wire. */
export const browserCdpTargetSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("root") }).strict(),
    z
      .object({
        kind: z.literal("frame"),
        frameId: z.string(),
        parentFrameId: z.string(),
      })
      .strict(),
  ]),
);
export type BrowserCdpTarget = z.infer<typeof browserCdpTargetSchema>;

const cdpNavigateCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpNavigate"),
      url: z.string().min(1),
    })
    .strict(),
);
const cdpCaptureScreenshotCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpCaptureScreenshot"),
      format: z.enum(["png", "jpeg"]),
      quality: z.number().int().min(0).max(100).nullable(),
    })
    .strict(),
);
const cdpGetFrameTreeCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpGetFrameTree"),
    })
    .strict(),
);
const cdpCreateIsolatedWorldCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpCreateIsolatedWorld"),
      frameId: z.string(),
      worldName: z.string(),
      grantUniversalAccess: z.boolean(),
    })
    .strict(),
);
const cdpEvaluateCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpEvaluate"),
      expression: z.string(),
      awaitPromise: z.boolean(),
      returnByValue: z.boolean(),
      // Targets the isolated world from `cdpCreateIsolatedWorld`; null evaluates
      // in the page's main world (CDP's own default when omitted).
      contextId: z.number().int().nullable(),
    })
    .strict(),
);
const cdpCallFunctionOnCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpCallFunctionOn"),
      target: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("object"), objectId: z.string() }).strict(),
        z
          .object({
            kind: z.literal("context"),
            executionContextId: z.number().int(),
          })
          .strict(),
      ]),
      functionDeclaration: z.string(),
      arguments: z.array(z.object({ value: z.json() }).strict()).nullable(),
      returnByValue: z.boolean(),
    })
    .strict(),
);
const cdpReleaseObjectCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpReleaseObject"),
      objectId: z.string(),
    })
    .strict(),
);
const cdpDispatchMouseEventCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpDispatchMouseEvent"),
      type: z.enum([
        "mousePressed",
        "mouseReleased",
        "mouseMoved",
        "mouseWheel",
      ]),
      x: z.number(),
      y: z.number(),
      button: z.enum(["left", "right", "middle", "none"]).nullable(),
      clickCount: z.number().int().nonnegative().nullable(),
      deltaX: z.number().nullable(),
      deltaY: z.number().nullable(),
    })
    .strict(),
);
/**
 * The native capture frame a remote person's input was aimed at, as that
 * frame's capture, navigation and view generations; `null` for an input aimed
 * at no frame, a release among them. The desktop sends a non-null one only
 * while that capture's navigation generation is settled at the same value, or,
 * for a touch or a wheel turn, while no navigation has committed since, and
 * otherwise refuses it with {@link NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE}. A
 * non-null `viewGeneration` must also be the capture's newest frame's, or it is
 * refused with {@link NATIVE_POINTER_VIEW_CHANGED_MESSAGE}; `null` skips that
 * check, for an input that moves the view itself or does not depend on it.
 * Never a CDP param.
 */
const nativeFrameDocumentSchema = lazySchema(() =>
  z
    .object({
      captureGeneration: z.number().int().nonnegative(),
      navigationGeneration: z.number().int().nonnegative(),
      viewGeneration: z.number().int().nonnegative().nullable(),
    })
    .strict()
    .nullable(),
);
/**
 * The whole of `Input.dispatchMouseEvent` that remote pointer input on a native
 * tab needs: without `modifiers` a shift- or cmd-click is a plain click,
 * without `buttons` a `mouseMoved` is never a drag, and the back and forward
 * buttons have no name. Null omits the param.
 *
 * A kind of its own rather than a wider `cdpDispatchMouseEvent`: a defaulted
 * field is required in the inferred type, so widening that arm would have put
 * the new keys on every existing sender's mouse event - agent clicks included -
 * and a 2.2 desktop's strict parse drops the whole request.
 */
const cdpDispatchPointerEventCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpDispatchPointerEvent"),
      type: z.enum([
        "mousePressed",
        "mouseReleased",
        "mouseMoved",
        "mouseWheel",
      ]),
      x: z.number(),
      y: z.number(),
      button: z
        .enum(["left", "right", "middle", "back", "forward", "none"])
        .nullable(),
      buttons: z.number().int().nonnegative().nullable(),
      modifiers: z.number().int().nonnegative().nullable(),
      clickCount: z.number().int().nonnegative().nullable(),
      deltaX: z.number().nullable(),
      deltaY: z.number().nullable(),
      frameDocument: nativeFrameDocumentSchema,
    })
    .strict(),
);

const cdpDispatchTouchEventCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpDispatchTouchEvent"),
      type: z.enum(["touchStart", "touchMove", "touchEnd", "touchCancel"]),
      touchPoints: z.array(
        z
          .object({
            x: z.number(),
            y: z.number(),
            id: z.number().int().nonnegative(),
          })
          .strict(),
      ),
      modifiers: z.number().int().nonnegative().nullable(),
      timestamp: z.number().nullable(),
      frameDocument: nativeFrameDocumentSchema,
    })
    .strict(),
);

export const browserCdpTextEditOperationSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("edit"),
        documentToken: z.string(),
        targetToken: z.string(),
        deleteBefore: z.number().int().nonnegative(),
        deleteAfter: z.number().int().nonnegative(),
        replaceComposing: z.boolean(),
        text: z.string().max(BROWSER_TEXT_EDIT_LIMIT),
        composing: z.boolean(),
        expectedSelection: browserTextEditSelectionSchema.nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("select"),
        documentToken: z.string(),
        targetToken: z.string(),
        selectionStart: z.number().int().nonnegative(),
        selectionEnd: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("read"),
        documentToken: z.string(),
        targetToken: z.string(),
      })
      .strict(),
  ]),
);
export type BrowserCdpTextEditOperation = z.infer<
  typeof browserCdpTextEditOperationSchema
>;
const cdpApplyTextEditCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpApplyTextEdit"),
      operation: browserCdpTextEditOperationSchema,
    })
    .strict(),
);

export const BROWSER_CLIPBOARD_TEXT_MAX_LENGTH = 8 * 1024 * 1024;

export const BROWSER_TOUCH_MENU_ACTIONS = [
  "copy",
  "cut",
  "paste",
  "selectAll",
  "openInNewTab",
  "copyLinkAddress",
  "copyLinkText",
  "openImageInNewTab",
  "copyImageAddress",
  "clearSelection",
  "openLink",
] as const;

export const browserTouchMenuActionSchema = lazySchema(() =>
  z.enum(BROWSER_TOUCH_MENU_ACTIONS),
);
export type BrowserTouchMenuAction = z.infer<
  typeof browserTouchMenuActionSchema
>;

export const browserTouchMenuOutcomeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("clipboard"),
        text: z.string().min(1).max(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH),
      })
      .strict(),
    z
      .object({
        kind: z.literal("openTab"),
        url: z.string(),
      })
      .strict(),
  ]),
);
export type BrowserTouchMenuOutcome = z.infer<
  typeof browserTouchMenuOutcomeSchema
>;

const cdpTouchSelectionHandleCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpTouchSelectionHandle"),
      frameDocument: nativeFrameDocumentSchema,
      which: z.enum(["start", "end"]),
      phase: z.enum(["start", "move", "end"]),
      x: z.number(),
      y: z.number(),
      armEpoch: z.number().int().nonnegative(),
      viewportEpoch: z.number().int().nonnegative(),
    })
    .strict(),
);

const cdpDropTouchSelectionHandleCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpDropTouchSelectionHandle"),
    })
    .strict(),
);

const cdpRefreshTouchSelectionCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpRefreshTouchSelection"),
    })
    .strict(),
);

const cdpTouchMenuActionCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpTouchMenuAction"),
      frameDocument: nativeFrameDocumentSchema,
      action: browserTouchMenuActionSchema,
      text: z.string().max(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH).nullable(),
    })
    .strict(),
);

/**
 * The `cdp_error` message of a native pointer, key or text input the desktop
 * refused because the tab's document is no longer the one its frame showed.
 */
export const NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE =
  "Input not sent: the tab's page changed after the frame it was aimed at";

/**
 * The `cdp_error` message of a pointer event the desktop refused because the
 * tab's page scrolled, zoomed or resized after the frame it was aimed at.
 */
export const NATIVE_POINTER_VIEW_CHANGED_MESSAGE =
  "Input not sent: the tab's page moved after the frame it was aimed at";

const cdpInsertTextCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpInsertText"),
      text: z.string(),
    })
    .strict(),
);
const cdpDispatchKeyEventCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpDispatchKeyEvent"),
      type: z.enum(["keyDown", "keyUp", "rawKeyDown", "char"]),
      key: z.string().nullable(),
      code: z.string().nullable(),
      text: z.string().nullable(),
      // Defaulted rather than merely nullable: a caller that omits one of these
      // means "let CDP decide", which dispatch encodes by omitting the param.
      modifiers: z.number().int().nullable().default(null),
      unmodifiedText: z.string().nullable().default(null),
      windowsVirtualKeyCode: z.number().int().nullable().default(null),
      location: z.number().int().nonnegative().nullable().default(null),
      isKeypad: z.boolean().nullable().default(null),
      autoRepeat: z.boolean().nullable().default(null),
      commands: z.array(z.string()).nullable().default(null),
    })
    .strict(),
);
/**
 * A remote person's key or text on a native tab, aimed at the document their
 * frame showed: without it, a key pressed just after a navigation commits
 * lands in the new page's focused field. Kinds of their own, as for
 * {@link cdpDispatchPointerEventCommandSchema}: `cdpDispatchKeyEvent` and
 * `cdpInsertText` are released 2.2 commands that agents send too.
 */
const cdpDispatchNativeKeyEventCommandSchema = lazySchema(() =>
  cdpDispatchKeyEventCommandSchema
    .extend({
      kind: z.literal("cdpDispatchNativeKeyEvent"),
      frameDocument: nativeFrameDocumentSchema,
    })
    .strict(),
);
const cdpInsertNativeTextCommandSchema = lazySchema(() =>
  cdpInsertTextCommandSchema
    .extend({
      kind: z.literal("cdpInsertNativeText"),
      frameDocument: nativeFrameDocumentSchema,
    })
    .strict(),
);
const cdpSetDeviceMetricsOverrideCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpSetDeviceMetricsOverride"),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      deviceScaleFactor: z.number().positive(),
      mobile: z.boolean(),
    })
    .strict(),
);
const cdpDescribeNodeCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpDescribeNode"),
      objectId: z.string(),
      depth: z.number().int().nullable(),
      pierce: z.boolean(),
    })
    .strict(),
);

/**
 * The closed shadow root an element hosts, which only the browser can name:
 * inside a page its host looks like any other element. The root is an object
 * in the world `executionContextId` names.
 */
const cdpResolveClosedRootCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpResolveClosedRoot"),
      objectId: z.string(),
      executionContextId: z.number().int(),
    })
    .strict(),
);

const cdpGetNavigationHistoryCommandSchema = lazySchema(() =>
  z.object({ kind: z.literal("cdpGetNavigationHistory") }).strict(),
);
/**
 * Back and forward are this plus {@link cdpGetNavigationHistoryCommandSchema}:
 * one command is one CDP call, so the host reads the history and names the
 * entry either side of `currentIndex`. Naming the entry by id rather than by an
 * offset means a history that moved in between lands on the page the host saw.
 */
const cdpNavigateToHistoryEntryCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpNavigateToHistoryEntry"),
      entryId: z.number().int(),
    })
    .strict(),
);
const cdpReloadCommandSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpReload"),
      ignoreCache: z.boolean(),
    })
    .strict(),
);

/**
 * The 2.0 to 2.2 vocabulary, frozen: `browser.sessions` at those minors carries
 * exactly these twelve commands, and a peer on them must neither send nor
 * accept anything in {@link BROWSER_CDP_V23_COMMAND_KINDS}.
 */
export const browserCdpCommandV20Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    cdpNavigateCommandSchema,
    cdpCaptureScreenshotCommandSchema,
    cdpGetFrameTreeCommandSchema,
    cdpCreateIsolatedWorldCommandSchema,
    cdpEvaluateCommandSchema,
    cdpCallFunctionOnCommandSchema,
    cdpReleaseObjectCommandSchema,
    cdpDispatchMouseEventCommandSchema,
    cdpInsertTextCommandSchema,
    cdpDispatchKeyEventCommandSchema,
    cdpSetDeviceMetricsOverrideCommandSchema,
    cdpDescribeNodeCommandSchema,
  ]),
);
export type BrowserCdpCommandV20 = z.infer<typeof browserCdpCommandV20Schema>;

/** Address-free CDP vocabulary shared by every browser runtime; `browser.sessions@2.3`. */
export const browserCdpCommandV23Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    cdpNavigateCommandSchema,
    cdpCaptureScreenshotCommandSchema,
    cdpGetFrameTreeCommandSchema,
    cdpCreateIsolatedWorldCommandSchema,
    cdpEvaluateCommandSchema,
    cdpCallFunctionOnCommandSchema,
    cdpReleaseObjectCommandSchema,
    cdpDispatchMouseEventCommandSchema,
    cdpInsertTextCommandSchema,
    cdpDispatchKeyEventCommandSchema,
    cdpSetDeviceMetricsOverrideCommandSchema,
    cdpDescribeNodeCommandSchema,
    cdpDispatchPointerEventCommandSchema,
    cdpDispatchNativeKeyEventCommandSchema,
    cdpInsertNativeTextCommandSchema,
    cdpGetNavigationHistoryCommandSchema,
    cdpNavigateToHistoryEntryCommandSchema,
    cdpReloadCommandSchema,
  ]),
);
export const browserCdpCommandV29Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserCdpCommandV23Schema.options,
    cdpDispatchTouchEventCommandSchema,
    cdpApplyTextEditCommandSchema,
  ]),
);
export type BrowserCdpCommandV29 = z.infer<typeof browserCdpCommandV29Schema>;

export const browserCdpCommandV211Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserCdpCommandV29Schema.options,
    cdpTouchSelectionHandleCommandSchema,
    cdpDropTouchSelectionHandleCommandSchema,
    cdpRefreshTouchSelectionCommandSchema,
    cdpTouchMenuActionCommandSchema,
  ]),
);
export type BrowserCdpCommandV211 = z.infer<typeof browserCdpCommandV211Schema>;

export const browserCdpCommandSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserCdpCommandV211Schema.options,
    cdpResolveClosedRootCommandSchema,
  ]),
);
export type BrowserCdpCommand = z.infer<typeof browserCdpCommandSchema>;

/** The command kinds `browser.sessions@2.12` added; a 2.11 or older peer has none of them. */
export const BROWSER_CDP_V212_COMMAND_KINDS = [
  "cdpResolveClosedRoot",
] as const satisfies readonly BrowserCdpCommand["kind"][];
export type BrowserCdpV212CommandKind =
  (typeof BROWSER_CDP_V212_COMMAND_KINDS)[number];

/** The command kinds `browser.sessions@2.11` added; a 2.10 or older peer has none of them. */
export const BROWSER_CDP_V211_COMMAND_KINDS = [
  "cdpTouchSelectionHandle",
  "cdpDropTouchSelectionHandle",
  "cdpRefreshTouchSelection",
  "cdpTouchMenuAction",
] as const satisfies readonly BrowserCdpCommand["kind"][];
export type BrowserCdpV211CommandKind =
  (typeof BROWSER_CDP_V211_COMMAND_KINDS)[number];

/** The command kinds `browser.sessions@2.3` added; a 2.2 peer has none of them. */
export const BROWSER_CDP_V23_COMMAND_KINDS = [
  "cdpDispatchPointerEvent",
  "cdpDispatchNativeKeyEvent",
  "cdpInsertNativeText",
  "cdpGetNavigationHistory",
  "cdpNavigateToHistoryEntry",
  "cdpReload",
] as const satisfies readonly BrowserCdpCommand["kind"][];

/**
 * Raw CDP methods for commands dispatched directly. Field edits require the
 * native reader's target check and are intercepted before this table, and
 * `cdpResolveClosedRoot` takes two methods.
 */
export const CURATED_CDP_METHOD_BY_KIND = {
  cdpNavigate: "Page.navigate",
  cdpCaptureScreenshot: "Page.captureScreenshot",
  cdpGetFrameTree: "Page.getFrameTree",
  cdpCreateIsolatedWorld: "Page.createIsolatedWorld",
  cdpEvaluate: "Runtime.evaluate",
  cdpCallFunctionOn: "Runtime.callFunctionOn",
  cdpReleaseObject: "Runtime.releaseObject",
  cdpDispatchMouseEvent: "Input.dispatchMouseEvent",
  cdpInsertText: "Input.insertText",
  cdpDispatchKeyEvent: "Input.dispatchKeyEvent",
  cdpSetDeviceMetricsOverride: "Emulation.setDeviceMetricsOverride",
  cdpDescribeNode: "DOM.describeNode",
  cdpDispatchPointerEvent: "Input.dispatchMouseEvent",
  cdpDispatchTouchEvent: "Input.dispatchTouchEvent",
  cdpDispatchNativeKeyEvent: "Input.dispatchKeyEvent",
  cdpInsertNativeText: "Input.insertText",
  cdpGetNavigationHistory: "Page.getNavigationHistory",
  cdpNavigateToHistoryEntry: "Page.navigateToHistoryEntry",
  cdpReload: "Page.reload",
} as const satisfies Record<
  Exclude<
    BrowserCdpCommand["kind"],
    "cdpApplyTextEdit" | BrowserCdpV211CommandKind | BrowserCdpV212CommandKind
  >,
  string
>;

export type CuratedCdpMethod =
  (typeof CURATED_CDP_METHOD_BY_KIND)[keyof typeof CURATED_CDP_METHOD_BY_KIND];

export const CURATED_CDP_METHODS: readonly CuratedCdpMethod[] = Object.values(
  CURATED_CDP_METHOD_BY_KIND,
);

/**
 * Derived from the command union rather than hand-listed: a hand-written array
 * would only be `satisfies`-checked as a subset, so a new command could ship
 * with the failure arm silently rejecting its errors.
 */
const browserCdpCommandKindSchema = lazySchema(() =>
  z.enum(
    browserCdpCommandSchema.def.options.map(
      (option): BrowserCdpCommand["kind"] => option.shape.kind.def.values[0],
    ),
  ),
);
const browserCdpCommandKindV211Schema = lazySchema(() =>
  z.enum(
    browserCdpCommandV211Schema.def.options.map(
      (option): BrowserCdpCommandV211["kind"] =>
        option.shape.kind.def.values[0],
    ),
  ),
);
const browserCdpCommandKindV20Schema = lazySchema(() =>
  z.enum(
    browserCdpCommandV20Schema.def.options.map(
      (option): BrowserCdpCommandV20["kind"] => option.shape.kind.def.values[0],
    ),
  ),
);

/**
 * A returned JavaScript value. CDP distinguishes an absent `RemoteObject.value`
 * (JavaScript `undefined`) from a present JSON `null`; the wire must preserve
 * that distinction instead of using `null` as an absence sentinel.
 */
export const browserCdpValueSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("json"), value: z.json() }).strict(),
    z.object({ kind: z.literal("undefined") }).strict(),
  ]),
);

const browserCdpSuccessResultV20Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("cdpNavigate"),
        ok: z.literal(true),
        errorText: z.string().nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpCaptureScreenshot"),
        ok: z.literal(true),
        dataBase64: z.string(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpGetFrameTree"),
        ok: z.literal(true),
        frames: z.array(browserCdpFrameInfoSchema),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpCreateIsolatedWorld"),
        ok: z.literal(true),
        executionContextId: z.number().int(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpEvaluate"),
        ok: z.literal(true),
        value: browserCdpValueSchema,
        objectId: z.string().nullable(),
        exceptionDescription: z.string().nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpCallFunctionOn"),
        ok: z.literal(true),
        value: browserCdpValueSchema,
        objectId: z.string().nullable(),
        exceptionDescription: z.string().nullable(),
      })
      .strict(),
    z
      .object({ kind: z.literal("cdpReleaseObject"), ok: z.literal(true) })
      .strict(),
    z
      .object({ kind: z.literal("cdpDispatchMouseEvent"), ok: z.literal(true) })
      .strict(),
    z
      .object({ kind: z.literal("cdpInsertText"), ok: z.literal(true) })
      .strict(),
    z
      .object({ kind: z.literal("cdpDispatchKeyEvent"), ok: z.literal(true) })
      .strict(),
    z
      .object({
        kind: z.literal("cdpSetDeviceMetricsOverride"),
        ok: z.literal(true),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpDescribeNode"),
        ok: z.literal(true),
        frameId: z.string().nullable(),
      })
      .strict(),
  ]),
);

const browserCdpNavigationEntrySchema = lazySchema(() =>
  z
    .object({
      id: z.number().int(),
      url: z.string(),
      title: z.string(),
    })
    .strict(),
);
export type BrowserCdpNavigationEntry = z.infer<
  typeof browserCdpNavigationEntrySchema
>;

const browserCdpSuccessResultV23Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserCdpSuccessResultV20Schema.options,
    z
      .object({
        kind: z.literal("cdpGetNavigationHistory"),
        ok: z.literal(true),
        currentIndex: z.number().int(),
        entries: z.array(browserCdpNavigationEntrySchema),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpNavigateToHistoryEntry"),
        ok: z.literal(true),
      })
      .strict(),
    z.object({ kind: z.literal("cdpReload"), ok: z.literal(true) }).strict(),
    z
      .object({
        kind: z.literal("cdpDispatchPointerEvent"),
        ok: z.literal(true),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpDispatchNativeKeyEvent"),
        ok: z.literal(true),
      })
      .strict(),
    z
      .object({ kind: z.literal("cdpInsertNativeText"), ok: z.literal(true) })
      .strict(),
  ]),
);

/** The 2.0 to 2.2 result vocabulary, frozen beside {@link browserCdpCommandV20Schema}. */
export const browserCdpResultV20Schema = lazySchema(() =>
  z.union([
    browserCdpSuccessResultV20Schema,
    z
      .object({
        kind: browserCdpCommandKindV20Schema,
        ok: z.literal(false),
        error: browserCdpErrorSchema,
      })
      .strict(),
  ]),
);
export type BrowserCdpResultV20 = z.infer<typeof browserCdpResultV20Schema>;

const browserCdpCommandKindV23Schema = lazySchema(() =>
  z.enum(
    browserCdpCommandV23Schema.def.options.map(
      (option) => option.shape.kind.def.values[0],
    ),
  ),
);
export const browserCdpResultV23Schema = lazySchema(() =>
  z.union([
    browserCdpSuccessResultV23Schema,
    z
      .object({
        kind: browserCdpCommandKindV23Schema,
        ok: z.literal(false),
        error: browserCdpErrorSchema,
      })
      .strict(),
  ]),
);
const browserCdpCommandKindV29Schema = lazySchema(() =>
  z.enum(
    browserCdpCommandV29Schema.def.options.map(
      (option): BrowserCdpCommandV29["kind"] => option.shape.kind.def.values[0],
    ),
  ),
);
const browserCdpApplyTextEditSuccessSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpApplyTextEdit"),
      ok: z.literal(true),
      outcome: z.enum(["applied", "target-changed"]),
      sample: browserFieldReaderSampleSchema.nullable(),
      compositionNotSent: z.literal(true).optional(),
    })
    .strict()
    .refine(
      (result) =>
        result.compositionNotSent !== true ||
        result.outcome === "target-changed",
    ),
);
export const browserCdpResultV29Schema = lazySchema(() =>
  z.union([
    z.discriminatedUnion("kind", [
      ...browserCdpSuccessResultV23Schema.options,
      browserCdpApplyTextEditSuccessSchema,
      z
        .object({
          kind: z.literal("cdpDispatchTouchEvent"),
          ok: z.literal(true),
        })
        .strict(),
    ]),
    z
      .object({
        kind: browserCdpCommandKindV29Schema,
        ok: z.literal(false),
        error: browserCdpErrorSchema,
      })
      .strict(),
  ]),
);
export type BrowserCdpResultV29 = z.infer<typeof browserCdpResultV29Schema>;

const browserCdpSuccessResultV211Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserCdpSuccessResultV23Schema.options,
    browserCdpApplyTextEditSuccessSchema,
    z
      .object({
        kind: z.literal("cdpDispatchTouchEvent"),
        ok: z.literal(true),
        pageScaleFactor: z.number().positive().optional(),
        tapDelayed: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpTouchSelectionHandle"),
        ok: z.literal(true),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpDropTouchSelectionHandle"),
        ok: z.literal(true),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpRefreshTouchSelection"),
        ok: z.literal(true),
      })
      .strict(),
    z
      .object({
        kind: z.literal("cdpTouchMenuAction"),
        ok: z.literal(true),
        outcome: browserTouchMenuOutcomeSchema.nullable(),
      })
      .strict(),
  ]),
);
export const browserCdpResultV211Schema = lazySchema(() =>
  z.union([
    browserCdpSuccessResultV211Schema,
    z
      .object({
        kind: browserCdpCommandKindV211Schema,
        ok: z.literal(false),
        error: browserCdpErrorSchema,
      })
      .strict(),
  ]),
);

export const browserCdpResultSchema = lazySchema(() =>
  z.union([
    z.discriminatedUnion("kind", [
      ...browserCdpSuccessResultV211Schema.options,
      z
        .object({
          kind: z.literal("cdpResolveClosedRoot"),
          ok: z.literal(true),
          /** The root itself, or `null` when the element hosts none that is closed. */
          objectId: z.string().nullable(),
        })
        .strict(),
    ]),
    z
      .object({
        kind: browserCdpCommandKindSchema,
        ok: z.literal(false),
        error: browserCdpErrorSchema,
      })
      .strict(),
  ]),
);
export type BrowserCdpResult = z.infer<typeof browserCdpResultSchema>;

const V23_COMMAND_KINDS: ReadonlySet<string> = new Set(
  BROWSER_CDP_V23_COMMAND_KINDS,
);
const V211_AND_LATER_COMMAND_KINDS: ReadonlySet<string> = new Set([
  ...BROWSER_CDP_V211_COMMAND_KINDS,
  ...BROWSER_CDP_V212_COMMAND_KINDS,
]);

/**
 * A 2.3 command as a 2.2 peer may receive it, or `null` for a command kind
 * 2.3 added. Every other command is the 2.2 one, unchanged.
 */
export function projectBrowserCdpCommandToV20(
  command: BrowserCdpCommand,
): BrowserCdpCommandV20 | null {
  switch (command.kind) {
    case "cdpResolveClosedRoot":
    case "cdpTouchSelectionHandle":
    case "cdpDropTouchSelectionHandle":
    case "cdpRefreshTouchSelection":
    case "cdpTouchMenuAction":
    case "cdpApplyTextEdit":
    case "cdpDispatchTouchEvent":
    case "cdpDispatchPointerEvent":
    case "cdpDispatchNativeKeyEvent":
    case "cdpInsertNativeText":
    case "cdpGetNavigationHistory":
    case "cdpNavigateToHistoryEntry":
    case "cdpReload":
      return null;
    default:
      return command;
  }
}

/**
 * A 2.3 result as a 2.2 peer may receive it, or `null` for a result of a 2.3
 * command - which a 2.2 peer never asked for.
 */
export function projectBrowserCdpResultToV20(
  result: BrowserCdpResult,
): BrowserCdpResultV20 | null {
  if (
    result.kind === "cdpApplyTextEdit" ||
    result.kind === "cdpDispatchTouchEvent" ||
    V23_COMMAND_KINDS.has(result.kind) ||
    V211_AND_LATER_COMMAND_KINDS.has(result.kind)
  ) {
    return null;
  }
  return browserCdpResultV20Schema.parse(result);
}
