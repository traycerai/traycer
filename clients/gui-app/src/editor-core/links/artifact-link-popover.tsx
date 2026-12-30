import {
  editorOverlayAttachment,
  observeEditorOverlay,
  readEditorOverlayAnchor,
} from "@/editor-core/editor-overlay-scope";
import { EditorOverlayPortal } from "@/editor-core/editor-overlay-portal";
import { artifactCollaborationRebindKey } from "@/editor-core/artifact-collaboration-rebind";
import {
  registerCollaborationAnchor,
  translatedCollaborationAnchor,
} from "@/editor-core/translate-collaboration-anchor";
import { getMarkRange, type Editor, type Range } from "@tiptap/core";
import type { Mark } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  editorAbsoluteToRelativePosition,
  editorRelativeToAbsolutePosition,
  editorYjsBinding,
} from "@/editor-core/yjs-editor-positions";
import {
  autoUpdate,
  computePosition,
  flip,
  hide,
  offset,
  shift,
  type VirtualElement,
} from "@floating-ui/dom";
import { Check, Copy, File, Globe2, Hash, Link2, Link2Off } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
} from "react";
import type * as Y from "yjs";
import { Button } from "@/components/ui/button";
import { HOVER_PREVIEW_SURFACE_CLASS } from "@/components/ui/hover-preview-surface";
import {
  isPresentationLossBlur,
  usePanePortalContainer,
} from "@/components/epic-tabs/pane-visibility-context";
import { Input } from "@/components/ui/input";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  classifyHref,
  type ClassifiedHref,
} from "@/markdown/links/classify-href";
import type { LinkClickEvent } from "@/lib/links/open-link";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { cn } from "@/lib/utils";
import { isSingleTextblockLinkRange } from "./artifact-link-selection";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
const HOVER_SHOW_DELAY_MS = 300;
const HOVER_HIDE_DELAY_MS = 100;

export const ARTIFACT_LINK_CREATE_EVENT = "traycer:artifact-link-create";

export type OpenableArtifactLink = Extract<
  ClassifiedHref,
  { readonly kind: "external" | "file" }
>;

/** A keyboard or card activation, which carries no mouse button. */
const PLAIN_ACTIVATION: LinkClickEvent = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  button: 0,
};

export interface ArtifactLinkPopoverProps {
  readonly editor: Editor;
  readonly editable: boolean;
  readonly scrollContainer: HTMLElement | null;
  /**
   * The activating event travels with the link: `ctrl`/`meta` forces the OS
   * browser and `alt` inverts the configured mode, and both are decided by
   * the link seam, not here (A3).
   */
  readonly openLink: (
    link: OpenableArtifactLink,
    event: LinkClickEvent,
  ) => void;
  readonly onOpenChange: (open: boolean) => void;
}

interface LinkTargetBase {
  readonly range: Range;
  readonly href: string;
  readonly text: string;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly anchor: VirtualElement;
  readonly yBookmark: YRangeBookmark | null;
  /**
   * Document position this target visually anchors to - the caret's own
   * position for a caret trigger, or wherever `posAtCoords` resolved the
   * pointer for a hover trigger (clamped into `range`). `rangeAnchor` re-reads
   * `coordsAtPos` of THIS position live on every floating-ui reposition
   * (`autoUpdate`, which fires on scroll/resize), so the anchor never goes
   * stale - unlike a frozen viewport pixel point, a ProseMirror document
   * position is scroll-independent and always resolves to wherever that
   * character currently renders. Re-mapped through each transaction (locally
   * via `transaction.mapping`, or across remote edits via `yBookmark`) so it
   * keeps tracking the SAME character rather than resetting to the link's
   * start.
   */
  readonly anchorDocPosition: number;
}

interface EditLinkTarget extends LinkTargetBase {
  readonly mode: "edit";
  readonly trigger: "hover" | "caret";
  /**
   * Display substate for an already-open edit-mode target: `false` is the
   * default READ state (text + URL shown read-only, with Open/Copy/Edit
   * actions); `true` is the editable state (URL/text fields, Apply/Remove)
   * reached via the card's Edit action. Both hover-open and caret-open start
   * `false` - only `beginEditing` flips it to `true`, and reverting via
   * Escape flips it back without closing the card.
   */
  readonly editing: boolean;
}

interface CreateLinkTarget extends LinkTargetBase {
  readonly mode: "create";
}

type LinkTarget = EditLinkTarget | CreateLinkTarget;

interface YRangeBookmark {
  readonly from: Y.RelativePosition;
  readonly to: Y.RelativePosition;
  readonly anchor: Y.RelativePosition;
}

interface ResolvedYBookmark {
  readonly range: Range;
  readonly anchor: number;
}

function linkAnchor(target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.closest<HTMLAnchorElement>("a");
}

// The hover and edit card only targets text marks.
function textLinkAnchor(target: EventTarget | null): HTMLAnchorElement | null {
  const anchor = linkAnchor(target);
  return anchor?.hasAttribute("data-image-link") ? null : anchor;
}

function anchorPosition(
  editor: Editor,
  anchor: HTMLAnchorElement,
): number | null {
  return readEditorOverlayAnchor(editor, (view) =>
    view.posAtDOM(anchor.firstChild ?? anchor, 0),
  );
}

function linkElementAtRange(editor: Editor, range: Range): HTMLElement | null {
  return readEditorOverlayAnchor(editor, (view) => {
    const { node } = view.domAtPos(range.from);
    const element = node instanceof HTMLElement ? node : node.parentElement;
    return element?.closest<HTMLElement>("a[data-link-href]") ?? view.dom;
  });
}

/**
 * Resolves the ProseMirror document position under viewport coordinates
 * (`event.clientX`/`clientY`), falling back to `fallback` when the point
 * doesn't land inside the document (rare - e.g. a coordinate right at a
 * scrollbar edge). Called ONCE at hover-entry: the returned position is a
 * STABLE document identity, unlike the raw pixel coordinates, so capturing it
 * early and re-resolving its on-screen rect later (via `coordsAtPos` in
 * `rangeAnchor`) never goes stale across a scroll.
 */
function pointerDocPosition(
  editor: Editor,
  event: PointerEvent,
  fallback: number,
): number {
  const result = readEditorOverlayAnchor(editor, (view) =>
    view.posAtCoords({
      left: event.clientX,
      top: event.clientY,
    }),
  );
  return result === null ? fallback : result.pos;
}

function clampToRange(position: number, range: Range): number {
  return Math.min(Math.max(position, range.from), range.to);
}

/**
 * The `coordsAtPos` side to resolve `position` on: `range.to` is the
 * end-EXCLUSIVE boundary of the mark, so the default positive side (biased
 * toward the character AFTER the position) would report coordinates for
 * whatever follows the link - at a line-wrap boundary, that's the start of
 * the NEXT visual line, landing the card a line low. Every other position
 * (including `range.from`, the boundary BEFORE the mark's first character)
 * wants the default positive side.
 */
function anchorSide(position: number, range: Range): number {
  return position === range.to ? -1 : 1;
}

/**
 * Builds the floating-ui reference for a link target, anchored to a single
 * ProseMirror document position re-resolved LIVE on every call via
 * `coordsAtPos`.
 *
 * Anchoring must resolve to a SINGLE visual line, never a box spanning
 * several: a link (or a create-mode selection) that wraps across lines, or
 * sits inside a table cell, exposes multiple client rects. Unioning
 * `coordsAtPos(range.from)`/`coordsAtPos(range.to)` - an earlier approach -
 * builds a box enclosing every fragment, so `placement: "top-start"` lands
 * the card above the topmost line at the leftmost edge, which can be far from
 * the line the pointer is actually over. Because `coordsAtPos` is invoked
 * FRESH every time floating-ui's `autoUpdate` calls this (scroll, resize,
 * mutation), the anchor also can't go stale the way a frozen viewport pixel
 * point could - there's no cached rect to invalidate. `side` carries the
 * endpoint bias from `anchorSide` so a boundary position resolves to the
 * correct side of the wrap.
 */
function rangeAnchor(
  editor: Editor,
  contextElement: HTMLElement | null,
  position: number,
  side: number,
): VirtualElement {
  const attachment = editorOverlayAttachment(editor);
  return {
    ...(contextElement === null ? {} : { contextElement }),
    getBoundingClientRect: () =>
      attachment?.read((view) => {
        const coords = view.coordsAtPos(position, side);
        return new DOMRect(
          coords.left,
          coords.top,
          Math.max(coords.right - coords.left, 0),
          coords.bottom - coords.top,
        );
      }) ?? new DOMRect(),
  };
}

function replaceLinkLabel(
  transaction: Transaction,
  { from, to }: Range,
  text: string,
): void {
  // Count inline atoms as one position. Compare code points, but keep offsets
  // in UTF-16 units for ProseMirror and never match the same character twice.
  const before = transaction.doc.textBetween(from, to, "", "\uFFFC");
  let start = 0;
  for (const char of before) {
    if (!text.startsWith(char, start)) break;
    start += char.length;
  }
  let end = text.length;
  for (const char of Array.from(before.slice(start)).reverse()) {
    if (end - char.length < start || !text.endsWith(char, end)) break;
    end -= char.length;
  }
  const replaceTo = to - (text.length - end);
  if (start === end) {
    transaction.delete(from + start, replaceTo);
    return;
  }

  // Preserve only whole-label marks on new text. Thread anchors can share a
  // mark type while pointing at different comments.
  const schema = transaction.doc.type.schema;
  let marks: Mark[] | undefined;
  transaction.doc.nodesBetween(from, to, (node) => {
    if (!node.isInline) return;
    marks =
      marks === undefined
        ? node.marks.filter((mark) => mark.type !== schema.marks.link)
        : marks.filter((mark) => mark.isInSet(node.marks));
    return false;
  });
  transaction.replaceWith(
    from + start,
    replaceTo,
    schema.text(text.slice(start, end), marks),
  );
}

function markAtRange(editor: Editor, range: Range): Mark | null {
  const linkType = editor.schema.marks.link;
  return (
    editor.state.doc
      .nodeAt(range.from)
      ?.marks.find((candidate) => candidate.type === linkType) ?? null
  );
}

function rangeContainsPosition(range: Range, position: number): boolean {
  return position >= range.from && position <= range.to;
}

function targetExcludesPosition(target: LinkTarget, position: number): boolean {
  return position < target.range.from || position > target.range.to;
}

function createYBookmark(
  editor: Editor,
  range: Range,
  anchorPositionValue: number,
): YRangeBookmark | null {
  const binding = editorYjsBinding(editor);
  if (binding === null) return null;
  return {
    from: editorAbsoluteToRelativePosition(range.from, binding),
    to: editorAbsoluteToRelativePosition(range.to, binding),
    anchor: editorAbsoluteToRelativePosition(anchorPositionValue, binding),
  };
}

function resolveYBookmark(
  editor: Editor,
  bookmark: YRangeBookmark,
  fallback: { readonly range: Range; readonly anchor: number },
): ResolvedYBookmark | null {
  const binding = editorYjsBinding(editor);
  if (binding === null) return null;
  const from = editorRelativeToAbsolutePosition(
    bookmark.from,
    binding,
    fallback.range.from,
  );
  const to = editorRelativeToAbsolutePosition(
    bookmark.to,
    binding,
    fallback.range.to,
  );
  const anchor = editorRelativeToAbsolutePosition(
    bookmark.anchor,
    binding,
    fallback.anchor,
  );
  if (from === null || to === null || anchor === null || from >= to) {
    return null;
  }
  return { range: { from, to }, anchor };
}

function linkTargetAtPosition(
  editor: Editor,
  position: number | null,
  options: {
    readonly trigger: "hover" | "caret";
    readonly contextElement: HTMLElement | null;
    readonly anchorDocPosition: number | null;
  },
): EditLinkTarget | null {
  if (position === null) return null;
  const safePosition = Math.max(
    0,
    Math.min(position, editor.state.doc.content.size),
  );
  const range = getMarkRange(
    editor.state.doc.resolve(safePosition),
    editor.schema.marks.link,
  );
  if (range === undefined) return null;
  const mark = markAtRange(editor, range);
  const href = typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
  if (mark === null || href.length === 0) return null;
  const liveContext =
    options.contextElement ?? linkElementAtRange(editor, range);
  const anchorDocPosition = clampToRange(
    options.anchorDocPosition ?? safePosition,
    range,
  );
  return {
    range,
    href,
    text: editor.state.doc.textBetween(range.from, range.to),
    attrs: mark.attrs,
    anchor: rangeAnchor(
      editor,
      liveContext,
      anchorDocPosition,
      anchorSide(anchorDocPosition, range),
    ),
    mode: "edit",
    trigger: options.trigger,
    editing: false,
    yBookmark: createYBookmark(editor, range, anchorDocPosition),
    anchorDocPosition,
  };
}

function linkHref(
  editor: Editor,
  anchor: HTMLAnchorElement,
  event: Event,
): string | null {
  if (anchor.hasAttribute("data-image-link")) {
    const current = readEditorOverlayAnchor(editor, (view) => {
      if (!view.dom.contains(anchor)) return null;
      const pos = view.posAtDOM(anchor, 0, -1);
      const node = view.state.doc.nodeAt(pos);
      if (node?.type.name !== "image" || !view.nodeDOM(pos)?.contains(anchor))
        return null;
      const href: unknown = node.attrs.href;
      return typeof href === "string" ? href : null;
    });
    // A peer can change or remove a fragment before React redraws the link.
    const native = anchor.getAttribute("href");
    if (
      native !== null &&
      (!native.startsWith("#") || native !== current?.trim())
    ) {
      event.preventDefault();
    }
    return current;
  }
  const position = anchorPosition(editor, anchor);
  if (position === null) return null;
  const safePosition = Math.max(
    0,
    Math.min(position, editor.state.doc.content.size),
  );
  const range = getMarkRange(
    editor.state.doc.resolve(safePosition),
    editor.schema.marks.link,
  );
  if (range === undefined) return null;
  const href: unknown = markAtRange(editor, range)?.attrs.href;
  return typeof href === "string" && href.length > 0 ? href : null;
}

function refreshCreateTarget(
  editor: Editor,
  target: CreateLinkTarget,
  mappedRange: Range,
  mappedAnchor: number,
): LinkTarget | null {
  if (!isSingleTextblockLinkRange(editor, mappedRange)) return null;
  return {
    ...target,
    range: mappedRange,
    text: editor.state.doc.textBetween(mappedRange.from, mappedRange.to),
    anchorDocPosition: mappedAnchor,
    anchor: rangeAnchor(
      editor,
      readEditorOverlayAnchor(editor, (view) => view.dom),
      mappedAnchor,
      anchorSide(mappedAnchor, mappedRange),
    ),
  };
}

function refreshEditTarget(
  editor: Editor,
  target: EditLinkTarget,
  mappedRange: Range,
  mappedAnchor: number,
): LinkTarget | null {
  const { from, to } = mappedRange;
  const linkType = editor.schema.marks.link;
  const startRange = getMarkRange(editor.state.doc.resolve(from), linkType);
  const endRange = getMarkRange(editor.state.doc.resolve(to - 1), linkType);
  if (startRange === undefined || endRange === undefined) return null;
  const rangeIsExact =
    startRange.from === endRange.from &&
    startRange.to === endRange.to &&
    startRange.from === from &&
    startRange.to === to;
  if (!rangeIsExact) return null;
  const mark = markAtRange(editor, startRange);
  const href = typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
  if (mark === null || href.length === 0) return null;
  const mappedText = editor.state.doc.textBetween(from, to);
  // A same-link insertion can expand both the bookmark and the mark together.
  if (
    mappedText !== target.text &&
    (mappedText.startsWith(target.text) || mappedText.endsWith(target.text))
  )
    return null;
  return {
    ...target,
    range: mappedRange,
    href,
    attrs: mark.attrs,
    text: mappedText,
    anchorDocPosition: mappedAnchor,
    anchor: rangeAnchor(
      editor,
      linkElementAtRange(editor, mappedRange),
      mappedAnchor,
      anchorSide(mappedAnchor, mappedRange),
    ),
  };
}

function refreshReboundTarget(
  editor: Editor,
  target: LinkTarget,
  transaction: Transaction,
  anchors: { readonly key: symbol; readonly appended: readonly Transaction[] },
): LinkTarget | null {
  const range = translatedCollaborationAnchor(
    transaction,
    anchors.key,
    anchors.appended,
  );
  if (range === null) return null;
  let mappedAnchor = transaction.mapping.map(target.anchorDocPosition, 1);
  for (const appended of anchors.appended)
    mappedAnchor = appended.mapping.map(mappedAnchor, 1);
  const anchor = clampToRange(mappedAnchor, range);
  const refreshed =
    target.mode === "create"
      ? refreshCreateTarget(editor, target, range, anchor)
      : refreshEditTarget(editor, target, range, anchor);
  return refreshed === null
    ? null
    : { ...refreshed, yBookmark: createYBookmark(editor, range, anchor) };
}

function refreshMappedTarget(
  editor: Editor,
  target: LinkTarget,
  transaction: Transaction,
  anchors: { readonly key: symbol; readonly appended: readonly Transaction[] },
): LinkTarget | null {
  if (transaction.getMeta(artifactCollaborationRebindKey) !== undefined)
    return refreshReboundTarget(editor, target, transaction, anchors);
  const yResolved =
    target.yBookmark === null
      ? null
      : resolveYBookmark(editor, target.yBookmark, {
          range: target.range,
          anchor: target.anchorDocPosition,
        });
  if (target.yBookmark !== null && yResolved === null) return null;
  const mappedFrom =
    yResolved?.range.from ?? transaction.mapping.map(target.range.from, 1);
  const mappedTo =
    yResolved?.range.to ?? transaction.mapping.map(target.range.to, -1);
  if (mappedFrom >= mappedTo) return null;
  const mappedRange = { from: mappedFrom, to: mappedTo };
  const mappedAnchor = clampToRange(
    yResolved?.anchor ?? transaction.mapping.map(target.anchorDocPosition, 1),
    mappedRange,
  );
  if (target.mode === "create") {
    return refreshCreateTarget(editor, target, mappedRange, mappedAnchor);
  }
  return refreshEditTarget(editor, target, mappedRange, mappedAnchor);
}

/**
 * Moves the anchor to `position` (the caret's new spot, still within
 * `target.range`) without touching `href`/`text` or any of
 * the dirty-edit-field bookkeeping the caller owns - unlike `open`, this
 * must not reset an in-progress edit just because the caret moved to a
 * different visual fragment of the same wrapped link.
 */
function refreshCaretAnchor(
  editor: Editor,
  target: EditLinkTarget,
  position: number,
): EditLinkTarget {
  return {
    ...target,
    anchorDocPosition: position,
    anchor: rangeAnchor(
      editor,
      linkElementAtRange(editor, target.range),
      position,
      anchorSide(position, target.range),
    ),
    yBookmark: createYBookmark(editor, target.range, position),
  };
}

function createTargetFromSelection(editor: Editor): LinkTarget | null {
  const { from, to } = editor.state.selection;
  const caretOptions = {
    trigger: "caret" as const,
    contextElement: null,
    anchorDocPosition: null,
  };
  if (from === to) {
    // Cmd/Ctrl+K (and the BubbleMenu Link action) on a caret inside an
    // existing link is the keyboard edit affordance: open the form directly
    // rather than the compact read preview that caret/hover use.
    const existing = linkTargetAtPosition(editor, from, caretOptions);
    return existing === null ? null : { ...existing, editing: true };
  }
  const existing = linkTargetAtPosition(editor, from, caretOptions);
  if (
    existing !== null &&
    existing.range.from <= from &&
    existing.range.to >= to
  ) {
    return { ...existing, editing: true };
  }
  const range = { from, to };
  if (!isSingleTextblockLinkRange(editor, range)) return null;
  return {
    range,
    href: "",
    text: editor.state.doc.textBetween(from, to),
    attrs: {},
    anchor: rangeAnchor(
      editor,
      readEditorOverlayAnchor(editor, (view) => view.dom),
      range.from,
      anchorSide(range.from, range),
    ),
    mode: "create",
    yBookmark: createYBookmark(editor, range, range.from),
    anchorDocPosition: range.from,
  };
}

interface LinkKindIndicatorProps {
  readonly classifiedHref: ClassifiedHref;
  readonly href: string;
}

function LinkKindIndicator(props: LinkKindIndicatorProps) {
  const iconClassName = "mx-1 size-3.5 shrink-0 text-muted-foreground/75";
  if (props.classifiedHref.kind === "external") {
    return (
      <Globe2 role="img" aria-label="External link" className={iconClassName} />
    );
  }
  if (props.classifiedHref.kind === "file") {
    return (
      <File
        role="img"
        aria-label="Internal file link"
        className={iconClassName}
      />
    );
  }
  if (props.href.trim().startsWith("#")) {
    return (
      <Hash role="img" aria-label="Section link" className={iconClassName} />
    );
  }
  return <Link2 role="img" aria-label="Link" className={iconClassName} />;
}

interface LinkPreviewProps {
  readonly classifiedHref: ClassifiedHref;
  readonly copied: boolean;
  readonly editable: boolean;
  readonly href: string;
  readonly onCopy: () => void;
  readonly onEdit: () => void;
  readonly onOpen: () => void;
}

function LinkPreview(props: LinkPreviewProps) {
  const openable =
    props.classifiedHref.kind === "external" ||
    props.classifiedHref.kind === "file";
  return (
    <>
      <LinkKindIndicator
        classifiedHref={props.classifiedHref}
        href={props.href}
      />
      {openable ? (
        <TooltipWrapper
          label={props.href}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span className="inline-flex">
            <Button
              type="button"
              size="xs"
              variant="muted"
              aria-label={`Open link: ${props.href}`}
              className="min-w-0 max-w-[min(55vw,16rem)] justify-start font-normal"
              disabled={props.href.trim().length === 0}
              onClick={props.onOpen}
            >
              <span className="truncate">{props.href}</span>
            </Button>
          </span>
        </TooltipWrapper>
      ) : (
        <TooltipWrapper
          label={props.href}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span className="min-w-0 max-w-[min(55vw,16rem)] truncate px-1.5 text-ui-xs text-muted-foreground">
            {props.href}
          </span>
        </TooltipWrapper>
      )}
      <TooltipWrapper
        label={props.copied ? "Copied" : "Copy link"}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="inline-flex">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={props.href.trim().length === 0}
            aria-label={props.copied ? "Copied" : "Copy link"}
            onClick={props.onCopy}
          >
            {props.copied ? (
              <Check aria-hidden="true" />
            ) : (
              <Copy aria-hidden="true" />
            )}
          </Button>
        </span>
      </TooltipWrapper>
      {props.editable ? (
        <Button type="button" size="xs" variant="muted" onClick={props.onEdit}>
          Edit
        </Button>
      ) : null}
    </>
  );
}

/**
 * One trigger-aware floating surface for authored ProseMirror links.
 *
 * Viewer links participate in Tab order and activate with Enter. Editable
 * links deliberately use caret ownership instead: a plain or Cmd/Ctrl click
 * navigates (matching a viewer click) without moving the caret, so this card
 * only opens via hover or arrow-key caret entry - always starting in a
 * read-only state with an Edit action that promotes it to the editable
 * fields.
 */
export function ArtifactLinkPopover(props: ArtifactLinkPopoverProps) {
  const { editor, editable, scrollContainer, openLink, onOpenChange } = props;
  const [target, setTargetState] = useState<LinkTarget | null>(null);
  const [href, setHref] = useState("");
  const [displayText, setDisplayText] = useState("");
  const [anchorKey] = useState(() => Symbol());
  const targetRef = useRef<LinkTarget | null>(null);
  useEffect(
    () =>
      registerCollaborationAnchor(editor, anchorKey, () => {
        const current = targetRef.current;
        return current === null
          ? null
          : { range: current.range, relative: current.yBookmark };
      }),
    [editor, anchorKey],
  );
  const hrefDirtyRef = useRef(false);
  // Render into the pane's portal host so this kept-mounted link editor (its
  // typed URL/title survive focus changes) hides with the pane instead of
  // covering a focused split partner. `null` outside a pane → `document.body`.
  // Declared here (before the positioning effects) so those effects can depend
  // on it and rebind to the live node once the host ref settles.
  const paneContainer = usePanePortalContainer();
  const textDirtyRef = useRef(false);
  const expectedCaretPositionRef = useRef<number | null>(null);
  const focusEditUrlRef = useRef(false);
  // The trigger the current edit promotion started from, captured by
  // `beginEditing` so Escape can revert the card to a read state that keeps
  // its original ownership: a hover-opened card must return to
  // `trigger: "hover"` (so `scheduleHoverHide` still closes it on pointer
  // leave) even though editing itself runs under caret ownership. `null`
  // means the open editor was not promoted from a read card (create mode or
  // Cmd+K on an existing link), so Escape dismisses instead of reverting.
  const revertTriggerRef = useRef<"hover" | "caret" | null>(null);
  // Tracks whether the pointer is over the open card or a document link so
  // hover-hide re-arm after Escape can decide without relying on CSS :hover
  // (unreliable under jsdom synthetic pointer events).
  const pointerOverHoverSurfaceRef = useRef(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  // Filled after `commit` is declared so `routeAnchor` can flush a dirty
  // draft before close without reading commit before initialization.
  const commitRef = useRef<() => void>(() => undefined);
  const fieldId = useId();
  const urlFieldId = `${fieldId}-url`;
  const displayFieldId = `${fieldId}-display`;
  const { copied, copy } = useClipboardCopy({
    resetMs: 1_600,
    onSuccess: null,
    onError: () =>
      reportableErrorToast("Couldn't copy to clipboard.", undefined, {
        title: "Could not copy to clipboard",
        message: null,
        code: null,
        source: "Clipboard",
      }),
  });

  const setLiveTarget = useCallback((nextTarget: LinkTarget | null): void => {
    targetRef.current = nextTarget;
    setTargetState(nextTarget);
  }, []);

  const cancelShow = useCallback((): void => {
    if (showTimerRef.current === null) return;
    window.clearTimeout(showTimerRef.current);
    showTimerRef.current = null;
  }, []);

  const cancelHide = useCallback((): void => {
    if (hideTimerRef.current === null) return;
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  }, []);

  const close = useCallback((): void => {
    cancelShow();
    cancelHide();
    pointerOverHoverSurfaceRef.current = false;
    if (targetRef.current === null) return;
    setLiveTarget(null);
    onOpenChange(false);
  }, [cancelHide, cancelShow, onOpenChange, setLiveTarget]);

  const open = useCallback(
    (nextTarget: LinkTarget): void => {
      if (editorOverlayAttachment(editor) === null) return;
      cancelShow();
      cancelHide();
      hrefDirtyRef.current = false;
      textDirtyRef.current = false;
      // Cmd/Ctrl+K and create-mode opens are not promoted-from-read edits, so
      // Escape dismisses rather than reverting to a read card.
      revertTriggerRef.current = null;
      if (nextTarget.mode === "edit" && nextTarget.editing) {
        focusEditUrlRef.current = true;
      }
      setLiveTarget(nextTarget);
      setHref(nextTarget.href);
      setDisplayText(nextTarget.text);
      onOpenChange(true);
    },
    [cancelHide, cancelShow, editor, onOpenChange, setLiveTarget],
  );

  const scheduleHoverHide = useCallback((): void => {
    cancelHide();
    const current = targetRef.current;
    if (current?.mode !== "edit" || current.trigger !== "hover") return;
    if (cardRef.current?.contains(document.activeElement)) return;
    hideTimerRef.current = window.setTimeout(() => {
      const liveTarget = targetRef.current;
      if (liveTarget?.mode !== "edit" || liveTarget.trigger !== "hover") return;
      if (cardRef.current?.contains(document.activeElement)) return;
      close();
    }, HOVER_HIDE_DELAY_MS);
  }, [cancelHide, close]);

  const beginEditing = useCallback((): void => {
    const current = targetRef.current;
    if (!editable || current?.mode !== "edit") return;
    cancelHide();
    focusEditUrlRef.current = true;
    revertTriggerRef.current = current.trigger;
    setLiveTarget({ ...current, trigger: "caret", editing: true });
  }, [cancelHide, editable, setLiveTarget]);

  const revertDraft = useCallback((): void => {
    const current = targetRef.current;
    if (current === null || current.mode !== "edit") return;
    hrefDirtyRef.current = false;
    textDirtyRef.current = false;
    setHref(current.href);
    setDisplayText(current.text);
    const trigger = revertTriggerRef.current ?? current.trigger;
    revertTriggerRef.current = null;
    setLiveTarget({ ...current, trigger, editing: false });
    if (trigger !== "hover") return;
    // Editing ran under caret ownership, so a pointer leave during the
    // edit did not arm hide. After restoring hover ownership, re-arm the
    // normal hide path when the pointer is already outside the card/link.
    // Defer so the compact-card commit can drop edit-field focus that would
    // otherwise suppress scheduleHoverHide via the activeElement gate.
    queueMicrotask(() => {
      const live = targetRef.current;
      if (
        live?.mode !== "edit" ||
        live.trigger !== "hover" ||
        live.editing ||
        pointerOverHoverSurfaceRef.current
      ) {
        return;
      }
      scheduleHoverHide();
    });
  }, [scheduleHoverHide, setLiveTarget]);

  const expectCaretPosition = useCallback((position: number): void => {
    expectedCaretPositionRef.current = position;
    queueMicrotask(() => {
      if (expectedCaretPositionRef.current === position) {
        expectedCaretPositionRef.current = null;
      }
    });
  }, []);

  const routeHref = useCallback(
    (rawHref: string, event: LinkClickEvent): "default" | "handled" => {
      const classified = classifyHref(rawHref);
      if (classified.kind === "default") return "default";
      if (classified.kind === "external" || classified.kind === "file") {
        openLink(classified, event);
      }
      return "handled";
    },
    [openLink],
  );

  const handlePointerOver = useEffectEvent((event: PointerEvent): void => {
    const anchor = textLinkAnchor(event.target);
    if (anchor !== null) pointerOverHoverSurfaceRef.current = true;
    if (!editor.state.selection.empty) return;
    if (targetRef.current !== null) return;
    if (cardRef.current?.contains(document.activeElement)) return;
    if (anchor === null) return;
    cancelShow();
    const fallbackPosition = anchorPosition(editor, anchor);
    const attachment = editorOverlayAttachment(editor);
    if (fallbackPosition === null || attachment === null) return;
    // Captured at hover-entry so the card anchors to the character the
    // pointer actually entered through, even if the link itself spans
    // several visual lines (a wrapped link) by the time the show delay
    // elapses - a document position stays valid across that delay, unlike a
    // frozen viewport pixel point.
    const anchorDocPosition = pointerDocPosition(
      editor,
      event,
      fallbackPosition,
    );
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      if (attachment.read((view) => view.dom.contains(anchor)) !== true) return;
      if (!editor.state.selection.empty) return;
      const nextTarget = linkTargetAtPosition(editor, fallbackPosition, {
        trigger: "hover",
        contextElement: anchor,
        anchorDocPosition,
      });
      if (nextTarget !== null) open(nextTarget);
    }, HOVER_SHOW_DELAY_MS);
  });

  const handlePointerOut = useEffectEvent((event: PointerEvent): void => {
    const from = textLinkAnchor(event.target);
    const to = textLinkAnchor(event.relatedTarget);
    if (from !== null && from === to) return;
    const related = event.relatedTarget;
    if (related instanceof Node && cardRef.current?.contains(related)) {
      pointerOverHoverSurfaceRef.current = true;
    } else if (from !== null) {
      pointerOverHoverSurfaceRef.current = false;
    }
    cancelShow();
    scheduleHoverHide();
  });

  const dismissCardAfterRoutedClick = useEffectEvent((): void => {
    // Drop any open card / pending hover-show after a handled click. If an
    // editable form is open, mousedown suppression also prevented field blur,
    // so commit the live draft first (blur-parity) rather than silently
    // discarding via close(). Create mode always has a form; edit mode only
    // when `editing`.
    const current = targetRef.current;
    if (current !== null && (current.mode !== "edit" || current.editing)) {
      commitRef.current();
      return;
    }
    close();
  });

  const routeAnchor = useEffectEvent(
    (event: MouseEvent, routeAuxiliary: boolean): void => {
      // Shift+click extends ProseMirror selection; never navigate from it on
      // editable surfaces (Cmd/Ctrl+Shift still routes like a modifier click).
      if (
        editable &&
        !routeAuxiliary &&
        event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        return;
      }
      const anchor = linkAnchor(event.target);
      if (anchor === null) return;
      const rawHref = linkHref(editor, anchor, event);
      if (rawHref === null) return;
      // Plain and modifier clicks route identically now: a navigable href
      // (external/file) always drives the opener via `routeHref` below; a
      // hash or empty href falls through as "default" and, outside the
      // editable+modifier+hash carve-out just below, does nothing - letting
      // ProseMirror's own mousedown handling (unblocked by `handleMouseDown`
      // for those hrefs) place the caret. An `ignore`-classified href
      // (unrecognized scheme) is deliberately suppressed instead: clicks
      // neither navigate nor move the caret, and the link stays reachable
      // for editing through the hover card.
      const result = routeHref(rawHref, event);
      if (result === "default") {
        const normalizedHref = rawHref.trim();
        if (
          editable &&
          !routeAuxiliary &&
          (event.metaKey || event.ctrlKey) &&
          normalizedHref.startsWith("#")
        ) {
          // Match chat parity until the heading-anchor follow-up adds tile-local targets.
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      dismissCardAfterRoutedClick();
      event.preventDefault();
      event.stopPropagation();
    },
  );

  const handleClick = useEffectEvent((event: MouseEvent): void => {
    routeAnchor(event, false);
  });

  const handleAuxClick = useEffectEvent((event: MouseEvent): void => {
    if (event.button !== 1) return;
    routeAnchor(event, true);
  });

  const handleMouseDown = useEffectEvent((event: MouseEvent): void => {
    const anchor = linkAnchor(event.target);
    if (anchor === null) return;
    const primaryClick = event.button === 0;
    const modifierPrimary = primaryClick && (event.metaKey || event.ctrlKey);
    const middleClick = event.button === 1;
    // A plain (unmodified) primary click on an editable link now navigates
    // just like a Cmd/Ctrl click, so it needs the SAME capture-phase
    // caret-preservation: block ProseMirror's own bubble-phase mousedown
    // handler from placing the caret before `routeAnchor` decides to open
    // the link on `click`. Shift+click is excluded so selection can extend.
    // A picture needs primary mousedown for node selection and dragging.
    const plainEditableClick =
      editable &&
      primaryClick &&
      !event.shiftKey &&
      !anchor.hasAttribute("data-image-link");
    if (!modifierPrimary && !middleClick && !plainEditableClick) return;
    const rawHref = linkHref(editor, anchor, event);
    if (rawHref === null) return;
    const classified = classifyHref(rawHref);
    const editableHash =
      editable &&
      modifierPrimary &&
      classified.kind === "default" &&
      rawHref.trim().startsWith("#");
    if (classified.kind === "default" && !editableHash) return;
    event.preventDefault();
    event.stopPropagation();
  });

  const openFromSelection = useEffectEvent((): void => {
    if (!editable) return;
    const nextTarget = createTargetFromSelection(editor);
    if (nextTarget !== null) open(nextTarget);
  });

  const handleKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    const anchor = linkAnchor(event.target);
    if (anchor !== null && event.key === "Enter") {
      const rawHref = linkHref(editor, anchor, event);
      if (rawHref === null) return;
      if (
        routeHref(rawHref, { ...PLAIN_ACTIVATION, ...modifiersOf(event) }) ===
        "default"
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key.toLowerCase() !== "k" || (!event.metaKey && !event.ctrlKey)) {
      return;
    }
    const nextTarget = createTargetFromSelection(editor);
    if (!editable || nextTarget === null) return;
    event.preventDefault();
    open(nextTarget);
  });

  const handleFocusIn = useEffectEvent((event: FocusEvent): void => {
    if (!editor.state.selection.empty) return;
    const anchor = textLinkAnchor(event.target);
    if (anchor === null) return;
    const nextTarget = linkTargetAtPosition(
      editor,
      anchorPosition(editor, anchor),
      { trigger: "caret", contextElement: anchor, anchorDocPosition: null },
    );
    if (nextTarget === null) return;
    const current = targetRef.current;
    if (
      current !== null &&
      current.range.from === nextTarget.range.from &&
      current.range.to === nextTarget.range.to
    ) {
      return;
    }
    open(nextTarget);
  });

  const handleFocusOut = useEffectEvent((event: FocusEvent): void => {
    const view = readEditorOverlayAnchor(editor, (view) => view);
    if (targetRef.current === null || view === null) return;
    const next = event.relatedTarget;
    if (next instanceof Node && cardRef.current?.contains(next)) return;
    const nextAnchor = textLinkAnchor(next);
    if (nextAnchor !== null && view.dom.contains(nextAnchor)) return;
    if (editable && editor.state.selection.empty) {
      const nextTarget = linkTargetAtPosition(
        editor,
        editor.state.selection.from,
        { trigger: "caret", contextElement: null, anchorDocPosition: null },
      );
      if (nextTarget !== null) {
        open(nextTarget);
        return;
      }
    }
    close();
  });

  const syncCollapsedSelection = useEffectEvent(
    (current: LinkTarget | null): void => {
      if (
        current?.mode === "create" ||
        (current?.mode === "edit" && current.trigger === "hover")
      ) {
        return;
      }
      const position = editor.state.selection.from;
      if (current !== null && rangeContainsPosition(current.range, position)) {
        // The caret moved to a different visual fragment of the SAME
        // wrapped link (still inside current.range): keep the open target
        // (don't reset href/text/dirty-edit state via `open`), but refresh
        // where it anchors so the card follows the caret across the wrap
        // instead of staying pinned to the position it first opened at.
        if (position !== current.anchorDocPosition) {
          setLiveTarget(refreshCaretAnchor(editor, current, position));
        }
        return;
      }
      const expectedPosition = expectedCaretPositionRef.current;
      if (expectedPosition !== null && position === expectedPosition) {
        expectedCaretPositionRef.current = null;
        return;
      }
      expectedCaretPositionRef.current = null;
      const nextTarget = linkTargetAtPosition(editor, position, {
        trigger: "caret",
        contextElement: null,
        anchorDocPosition: null,
      });
      if (nextTarget === null) {
        if (current !== null) close();
        return;
      }
      if (
        current !== null &&
        current.range.from === nextTarget.range.from &&
        current.range.to === nextTarget.range.to
      ) {
        return;
      }
      open(nextTarget);
    },
  );

  const syncSelection = useEffectEvent(
    ({ transaction }: { readonly transaction: Transaction | null }): void => {
      cancelShow();
      const { selection } = editor.state;
      const current = targetRef.current;
      if (
        current !== null &&
        cardRef.current?.contains(document.activeElement) === true
      ) {
        return;
      }
      if (!selection.empty) {
        expectedCaretPositionRef.current = null;
        if (current?.mode === "edit") close();
        return;
      }
      if (
        current?.mode === "create" ||
        (current?.mode === "edit" && current.trigger === "hover")
      ) {
        return;
      }
      if (transaction?.docChanged === true) {
        if (
          current !== null &&
          targetExcludesPosition(current, selection.from)
        ) {
          close();
        }
        return;
      }
      syncCollapsedSelection(current);
    },
  );

  const syncTransaction = useEffectEvent(
    ({
      transaction,
      appendedTransactions,
    }: {
      readonly transaction: Transaction;
      readonly appendedTransactions?: readonly Transaction[];
    }): void => {
      cancelShow();
      if (transaction.docChanged) expectedCaretPositionRef.current = null;
      const current = targetRef.current;
      if (current === null) return;
      const refreshed = refreshMappedTarget(editor, current, transaction, {
        key: anchorKey,
        appended: appendedTransactions ?? [],
      });
      if (refreshed === null) {
        close();
        return;
      }
      setLiveTarget(refreshed);
      if (!hrefDirtyRef.current) setHref(refreshed.href);
      if (!textDirtyRef.current) setDisplayText(refreshed.text);
    },
  );

  const dismissAndFocusEditor = useCallback((): void => {
    close();
    const view = readEditorOverlayAnchor(editor, (view) => view);
    if (view === null) return;
    expectCaretPosition(view.state.selection.from);
    view.focus();
  }, [close, editor, expectCaretPosition]);

  const handleCardKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    const current = targetRef.current;
    if (
      current?.mode === "edit" &&
      current.editing &&
      revertTriggerRef.current !== null
    ) {
      revertDraft();
      return;
    }
    dismissAndFocusEditor();
  });

  useLayoutEffect(
    () =>
      observeEditorOverlay(editor, (attachment) => {
        const syncLinkInteractionAttributes = (): void => {
          attachment.read((view) => {
            view.dom
              .querySelectorAll<HTMLAnchorElement>("a[data-link-href]")
              .forEach((anchor) => {
                const rawHref = anchor.dataset.linkHref ?? "";
                const normalizedHref = rawHref.trim();
                if (editable) {
                  anchor.removeAttribute("href");
                  anchor.removeAttribute("tabindex");
                  return;
                }
                anchor.tabIndex = 0;
                if (normalizedHref.startsWith("#")) {
                  anchor.setAttribute("href", normalizedHref);
                } else {
                  anchor.removeAttribute("href");
                }
              });
          });
        };
        syncLinkInteractionAttributes();
        return editor.isEditable === editable
          ? () => {}
          : attachment.on("transaction", syncLinkInteractionAttributes);
      }),
    [editable, editor],
  );

  useEffect(() => {
    let initialize = true;
    return observeEditorOverlay(editor, (attachment) => {
      const unsubscribe = [
        attachment.listen("pointerover", handlePointerOver, undefined),
        attachment.listen("pointerout", handlePointerOut, undefined),
        attachment.listen("mousedown", handleMouseDown, true),
        attachment.listen("click", handleClick, undefined),
        attachment.listen("auxclick", handleAuxClick, undefined),
        attachment.listen("keydown", handleKeyDown, true),
        attachment.listen("focusin", handleFocusIn, undefined),
        attachment.listen("focusout", handleFocusOut, undefined),
        attachment.listen(
          ARTIFACT_LINK_CREATE_EVENT,
          openFromSelection,
          undefined,
        ),
        attachment.on("selectionUpdate", syncSelection),
        attachment.on("transaction", syncTransaction),
      ];
      const initialSyncTimer = initialize
        ? window.setTimeout(() => {
            attachment.read(() => syncSelection({ transaction: null }));
          }, 0)
        : null;
      initialize = false;
      return () => {
        for (const stop of unsubscribe) stop();
        if (initialSyncTimer !== null) window.clearTimeout(initialSyncTimer);
        close();
      };
    });
  }, [close, editor]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    const attachment = editorOverlayAttachment(editor);
    if (target === null || card === null || attachment === null) return;
    let active = true;
    const middleware =
      scrollContainer === null
        ? [offset(8), flip(), shift({ padding: 8 })]
        : [
            offset(8),
            flip({ boundary: scrollContainer, padding: 8 }),
            shift({ boundary: scrollContainer, padding: 8 }),
            hide({ boundary: scrollContainer, padding: 8 }),
          ];
    const reposition = (): void => {
      if (
        !active ||
        attachment.read(() => targetRef.current === target) !== true
      )
        return;
      void computePosition(target.anchor, card, {
        strategy: "fixed",
        placement: "top-start",
        middleware,
      })
        .then(({ x, y, middlewareData }) => {
          if (
            !active ||
            attachment.read(() => targetRef.current === target) !== true
          )
            return;
          card.style.visibility = middlewareData.hide?.referenceHidden
            ? "hidden"
            : "visible";
          card.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        })
        .catch(() => undefined);
    };
    reposition();
    const stopAutoUpdate = autoUpdate(target.anchor, card, reposition);
    return () => {
      active = false;
      stopAutoUpdate();
    };
    // `paneContainer` dep: the portal remounts the card into the live node once
    // the host ref settles, so rebind `autoUpdate` to it, not the first node.
  }, [editor, scrollContainer, target, paneContainer]);

  useEffect(() => {
    const card = cardRef.current;
    if (target === null || card === null) return;
    const handleCardPointerEnter = (): void => {
      pointerOverHoverSurfaceRef.current = true;
      cancelHide();
    };
    const handleCardPointerLeave = (event: PointerEvent): void => {
      const related = event.relatedTarget;
      if (related instanceof Node && textLinkAnchor(related) !== null) {
        pointerOverHoverSurfaceRef.current = true;
      } else {
        pointerOverHoverSurfaceRef.current = false;
      }
      scheduleHoverHide();
    };
    card.addEventListener("pointerenter", handleCardPointerEnter);
    card.addEventListener("pointerleave", handleCardPointerLeave);
    card.addEventListener("keydown", handleCardKeyDown);
    return () => {
      card.removeEventListener("pointerenter", handleCardPointerEnter);
      card.removeEventListener("pointerleave", handleCardPointerLeave);
      card.removeEventListener("keydown", handleCardKeyDown);
    };
    // `paneContainer` dep for the same reason as the positioning effect above:
    // this reads `cardRef.current` under identical conditions, so without it
    // the hover-hide and keyboard handlers stay bound to the pre-remount node
    // while the card the user sees has none.
  }, [cancelHide, scheduleHoverHide, target, paneContainer]);

  useLayoutEffect(() => {
    if (
      readEditorOverlayAnchor(editor, (view) => view) !== null &&
      (target?.mode === "create" || focusEditUrlRef.current)
    ) {
      focusEditUrlRef.current = false;
      urlInputRef.current?.focus();
    }
  }, [editor, target]);

  const commit = useCallback((): void => {
    const current = targetRef.current;
    const view = readEditorOverlayAnchor(editor, (view) => view);
    if (current === null || !editable || view === null) return;
    // Read-state edit targets must not commit: Escape revert restores
    // `editing: false` while the unmounting form can still emit blur with
    // stale draft values from the pre-revert render.
    if (current.mode === "edit" && !current.editing) return;
    const nextHref = href.trim();
    const nextText =
      displayText.trim().length === 0 && nextHref.length > 0
        ? nextHref
        : displayText;
    const text = nextText.length > 0 ? nextText : current.text;
    if (nextHref === current.href && text === current.text) {
      dismissAndFocusEditor();
      return;
    }
    setLiveTarget(null);
    onOpenChange(false);
    const transaction = editor.state.tr;
    const linkType = editor.schema.marks.link;
    const nextAttrs = { ...current.attrs, href: nextHref };
    const { from, to } = current.range;
    if (text !== current.text)
      replaceLinkLabel(transaction, current.range, text);
    const end = text === current.text ? to : from + text.length;
    if (nextHref.length === 0) {
      transaction.removeMark(from, end, linkType);
    } else {
      transaction.addMark(from, end, linkType.create(nextAttrs));
    }
    transaction.setSelection(TextSelection.create(transaction.doc, end));
    view.dispatch(transaction);
    expectCaretPosition(end);
    if (!view.isDestroyed) view.focus();
  }, [
    dismissAndFocusEditor,
    displayText,
    editable,
    editor,
    expectCaretPosition,
    href,
    onOpenChange,
    setLiveTarget,
  ]);

  useLayoutEffect(() => {
    commitRef.current = commit;
  }, [commit]);

  const remove = useCallback((): void => {
    const current = targetRef.current;
    const view = readEditorOverlayAnchor(editor, (view) => view);
    if (current === null || !editable || view === null) return;
    setLiveTarget(null);
    onOpenChange(false);
    if (current.mode === "edit") {
      view.dispatch(
        editor.state.tr.removeMark(
          current.range.from,
          current.range.to,
          editor.schema.marks.link,
        ),
      );
    }
    if (!view.isDestroyed) view.focus();
  }, [editable, editor, onOpenChange, setLiveTarget]);

  if (target === null || typeof document === "undefined") return null;
  const classifiedDraftHref = classifyHref(href);
  const unusualScheme =
    href.trim().length > 0 && classifiedDraftHref.kind === "ignore";
  const compact = target.mode === "edit" && (!editable || !target.editing);
  const surfaceLabel = compact ? "Link preview" : "Edit link";

  const handleSurfaceBlur = (event: ReactFocusEvent<HTMLFormElement>): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    // A pane backgrounding forcibly blurs this field to relinquish keyboard
    // ownership; that is not a user-approved commit. Keep the draft mounted (the
    // typed URL/title survive) and let the card reappear on refocus.
    if (isPresentationLossBlur()) return;
    commit();
  };

  const handlePreviewBlur = (event: ReactFocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    // Presentation-loss blur (pane backgrounded) must not close the card; it
    // hides with the pane and returns on refocus.
    if (isPresentationLossBlur()) return;
    close();
  };

  return (
    <EditorOverlayPortal
      editor={editor}
      container={paneContainer ?? document.body}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-label={surfaceLabel}
        data-slot="artifact-link-popover"
        className={cn(
          HOVER_PREVIEW_SURFACE_CLASS,
          // Editor floating surfaces stay below modal overlay/content at z-50.
          "fixed top-0 left-0 z-40",
          compact
            ? "flex max-w-[min(88vw,24rem)] items-center gap-0.5 rounded-lg border-border/55 px-1.5 py-1 shadow-md"
            : "flex w-[min(92vw,20rem)] flex-col gap-2.5 rounded-lg border-border/60 p-2.5 shadow-md",
        )}
        onBlur={compact ? handlePreviewBlur : undefined}
      >
        {compact ? (
          <LinkPreview
            classifiedHref={classifiedDraftHref}
            copied={copied}
            editable={editable}
            href={href}
            onCopy={() => {
              if (readEditorOverlayAnchor(editor, (view) => view) !== null)
                copy(href.trim());
            }}
            onEdit={() => {
              if (readEditorOverlayAnchor(editor, (view) => view) !== null)
                beginEditing();
            }}
            onOpen={() => {
              if (readEditorOverlayAnchor(editor, (view) => view) !== null)
                routeHref(href, PLAIN_ACTIVATION);
            }}
          />
        ) : (
          <form
            aria-label={surfaceLabel}
            onBlur={handleSurfaceBlur}
            onSubmit={(event) => {
              event.preventDefault();
              commit();
            }}
            className="flex flex-col gap-2.5"
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={urlFieldId}
                className="text-ui-xs font-medium text-muted-foreground"
              >
                Page or URL
              </label>
              <Input
                ref={urlInputRef}
                id={urlFieldId}
                aria-label="Link URL"
                value={href}
                onChange={(event) => {
                  hrefDirtyRef.current = true;
                  setHref(event.target.value);
                }}
              />
            </div>
            {unusualScheme ? (
              <p role="status" className="text-ui-xs text-warning-foreground">
                This scheme can be saved, but Traycer will not open it.
              </p>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={displayFieldId}
                className="text-ui-xs font-medium text-muted-foreground"
              >
                Link title
              </label>
              <Input
                id={displayFieldId}
                aria-label="Link display text"
                value={displayText}
                onChange={(event) => {
                  textDirtyRef.current = true;
                  setDisplayText(event.target.value);
                }}
              />
            </div>
            {target.mode === "edit" ? (
              <div className="mt-0.5 border-t border-border/60 pt-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="muted-destructive"
                  className="-ml-1.5"
                  onClick={remove}
                >
                  <Link2Off aria-hidden="true" />
                  Remove link
                </Button>
              </div>
            ) : null}
          </form>
        )}
      </div>
    </EditorOverlayPortal>
  );
}

/** The modifier half of a keyboard activation - no button, no mouse. */
function modifiersOf(event: KeyboardEvent): Omit<LinkClickEvent, "button"> {
  return {
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
}
