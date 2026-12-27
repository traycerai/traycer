import { Extension, isNodeEmpty } from "@tiptap/core";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  DOMParser as ProseMirrorDOMParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { COMPOSER_PASTE_META } from "@/lib/composer/composer-authored-edit";
import { readComposerContentFromClipboardData } from "@/lib/composer/composer-clipboard";
import { normalizeComposerContent } from "@/lib/composer/composer-content-normalizer";
import { sanitizeMarkdownHtml } from "@/lib/composer/markdown-paste";
import { normalizeSliceSoftBreaks } from "@/lib/composer/normalize-soft-breaks";
import {
  mentionAttachmentFromAttrs,
  parseLeadingSlashCommand,
  slashCommandParagraph,
  slashCommandPlainTextFromAttrs,
  stringValue,
  type SlashCommandCatalog,
} from "@/lib/composer/tiptap-json-content";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import {
  FILE_ATTACHMENT_NODE_TYPE,
  fileAttachmentIdentity,
} from "@/lib/composer/file-attachments";
import { showTooManyFilesToast } from "@/lib/composer/file-attachment-upload";
import { hasClaimableFileTransfer } from "@/lib/files/file-transfer-paths";

import {
  isLeadingRange,
  leadingTokenInDocument,
} from "./slash-command-extension";
import type { ComposerPickerStore } from "../../picker/composer-picker-store";
import { chatMentionableInBox } from "../../picker/task-bot-mention-entries";

const BOLD_MARK = { type: "bold" };

/**
 * An inline-base64 image found in a landing paste. Handed to the landing ingest
 * for synchronous validation; accepted ones stay in the inserted document as
 * pending nodes (b64) and their background hash+store job converts them in place.
 */
export interface PastedComposerImage {
  readonly fileName: string;
  readonly mimeType: string;
  readonly b64content: string;
}

/**
 * The landing ingest's verdict for one pasted image, parallel to the input
 * array: `accepted` carries the fresh uuid to stamp on the in-document node (its
 * background job is already running, keyed by that id); `rejected` means the node
 * is dropped from the inserted content.
 */
export type PastedComposerImageOutcome =
  | { readonly kind: "accepted"; readonly id: string }
  | { readonly kind: "rejected" };

export interface ChatPasteHandlerDeps {
  readonly pickerStore: ComposerPickerStore;
  /** Keep text/plain as written in a bot message, including Markdown escapes. */
  readonly preserveMessagePaste: boolean;
  /** Boxes without a slash provider keep copied slash chips as literal text. */
  readonly preserveSlashAsText: boolean;
  readonly getHasPastedImageBytes: () => ((hash: string) => boolean) | null;
  /**
   * Landing-only: validate a paste's inline-base64 images synchronously (decode,
   * MIME/5MB, budget), mint fresh ids for accepted ones, and START their
   * background hash+`LandingImageWrite.put`+rewrite-by-id jobs. Returns a verdict per image so
   * the handler can insert the FULL content in document order — accepted images
   * kept in place as pending b64 nodes (fresh id), rejected ones dropped.
   * `null` on chat / new-conversation, where base64 nodes are inserted verbatim.
   * Read through a getter because the paste plugin is built once.
   */
  readonly getIngestPastedComposerImages: () =>
    | ((
        images: ReadonlyArray<PastedComposerImage>,
      ) => ReadonlyArray<PastedComposerImageOutcome>)
    | null;
}

export function createChatPasteHandler(deps: ChatPasteHandlerDeps) {
  return Extension.create({
    name: "chatPasteHandler",

    addProseMirrorPlugins() {
      const { editor } = this;
      // The composer-content (JSON) clipboard flavor is a whole standalone
      // copied-message doc, so both the no-strip and strip cases rebuild
      // through `pasteComposerContent`'s closed 0/0 slice - there's no open
      // slice to preserve for this flavor. The HTML clipboard flavor uses
      // `pasteSliceWithValidatedImages` below instead, which strips directly
      // against the parsed `Slice`'s `Fragment` so an inline paste's open
      // boundaries survive a strip.
      const validateAndPasteComposerContent = (
        view: EditorView,
        content: JsonContent,
        removedAttachment: boolean,
      ): boolean => {
        const hashes = hashOnlyImageHashes(content);
        const hasPastedImageBytes = deps.getHasPastedImageBytes();
        if (hashes.length === 0 || hasPastedImageBytes === null) {
          return pasteComposerContent(view, content, removedAttachment);
        }
        const availableHashes = new Set(
          hashes.filter((hash) => hasPastedImageBytes(hash)),
        );
        if (availableHashes.size === hashes.length) {
          return pasteComposerContent(view, content, removedAttachment);
        }
        const filtered = filterUnavailablePastedImages(
          content,
          availableHashes,
        );
        const pasted = pasteComposerContent(view, filtered.content, true);
        if (filtered.removedCount > 0) {
          showUnavailablePastedImageToast(filtered.removedCount);
        }
        return pasted;
      };
      const pasteWithValidatedImages = (
        view: EditorView,
        content: JsonContent,
      ): boolean => {
        const ingest = deps.getIngestPastedComposerImages();
        // Landing only: keep the base64 image nodes IN the content (in document
        // order) and insert everything synchronously. The ingest validates each
        // image, mints its fresh id, and starts its background hash+store job; we
        // stamp those ids / drop rejected images, then insert. Each accepted node
        // renders its b64 immediately and flips to a hash in place when its job
        // resolves. Chat passes a null ingest and inserts base64 nodes verbatim.
        let workingContent = content;
        let rejectedImage = false;
        if (ingest !== null) {
          const images = collectPastedB64Images(content);
          if (images.length > 0) {
            const outcomes = ingest(images);
            rejectedImage = outcomes.some(
              (outcome) => outcome.kind === "rejected",
            );
            workingContent = applyPastedB64ImageOutcomes(
              workingContent,
              outcomes,
            );
          }
        }
        if (deps.preserveSlashAsText) {
          const plain = plainSlashContent(workingContent);
          if (plain === null) return false;
          workingContent = plain;
        }
        const capped = capPastedFileAttachments(view.state, workingContent);
        showTooManyFilesToast(capped.refusedNames);
        return validateAndPasteComposerContent(
          view,
          capped.content,
          rejectedImage || capped.refusedNames.length > 0,
        );
      };
      const pasteSliceWithValidatedImages = (
        view: EditorView,
        slice: Slice,
        hadImage: boolean,
      ): boolean => {
        const dispatchSlice = (sliceToDispatch: Slice): boolean => {
          const removedAttachment =
            hadImage || sliceToDispatch.content.size < slice.content.size;
          if (isEmptyPaste(sliceToDispatch, removedAttachment)) return true;
          const tr = view.state.tr.replaceSelection(sliceToDispatch);
          view.dispatch(tr.setMeta(COMPOSER_PASTE_META, true).scrollIntoView());
          return true;
        };
        // Landing only: native editor HTML (a plain Cmd+C of an image atom) also
        // serializes `data-b64content`. Run those base64 images through the SAME
        // in-place ingest as the structured path — keep them in the slice (fresh
        // id / drop rejected) and start their background jobs — so raw HTML can't
        // persist inline base64 that skips MIME/5MB/budget/pending/reconcile.
        const ingest = deps.getIngestPastedComposerImages();
        let workingSlice = slice;
        if (ingest !== null) {
          const images = collectPastedB64ImagesFromFragment(slice.content);
          if (images.length > 0) {
            const outcomes = ingest(images);
            workingSlice = new Slice(
              applyPastedB64ImageOutcomesToFragment(
                workingSlice.content,
                outcomes,
              ),
              slice.openStart,
              slice.openEnd,
            );
          }
        }
        if (deps.preserveSlashAsText) {
          workingSlice = new Slice(
            plainSlashFragment(workingSlice.content, view.state.schema),
            workingSlice.openStart,
            workingSlice.openEnd,
          );
        }
        const cappedFragment = capPastedFileAttachmentFragment(
          view.state,
          workingSlice.content,
        );
        showTooManyFilesToast(cappedFragment.refusedNames);
        workingSlice = new Slice(
          cappedFragment.fragment,
          workingSlice.openStart,
          workingSlice.openEnd,
        );
        const hashes = hashOnlyImageFragmentHashes(workingSlice.content);
        const hasPastedImageBytes = deps.getHasPastedImageBytes();
        if (hashes.length === 0 || hasPastedImageBytes === null) {
          return dispatchSlice(workingSlice);
        }
        const availableHashes = new Set(
          hashes.filter((hash) => hasPastedImageBytes(hash)),
        );
        if (availableHashes.size === hashes.length) {
          return dispatchSlice(workingSlice);
        }
        const filtered = filterUnavailablePastedImageSlice(
          workingSlice,
          availableHashes,
        );
        const pasted = dispatchSlice(filtered.slice);
        if (filtered.removedCount > 0) {
          showUnavailablePastedImageToast(filtered.removedCount);
        }
        return pasted;
      };
      return [
        new Plugin({
          props: {
            handlePaste(view, event, parsed) {
              const clipboardData = event.clipboardData;
              if (clipboardData === null) return false;

              // File-like clipboards (real `File`s, or a URI-only flavor that
              // actually parses to a `file://` path) are owned exclusively by
              // the React-level paste handler (`useComposerPasteEvents`),
              // which resolves them to real paths asynchronously. Claiming
              // the event here (returning `true` with no dispatch) stops
              // ProseMirror's own fallback text/html/markdown branches below
              // from also inserting the clipboard's textual representation -
              // a `text/uri-list` paste commonly carries a `text/plain`
              // sibling (e.g. VS Code), and without this early return that
              // sibling would insert as plain text alongside the async
              // path-span insertion. `hasClaimableFileTransfer` (unlike a
              // type-name-only check) parses the URI content first, so an
              // ordinary `https://` link paste - which also carries a
              // `text/uri-list` type - is correctly left unclaimed and falls
              // through to normal text/markdown paste below.
              if (hasClaimableFileTransfer(clipboardData)) return true;

              // Inside a code block, every textual flavor degrades to the
              // clipboard's literal plain text — the in-code paste behavior
              // ProseMirror itself would apply if this handler didn't claim
              // the event. The branches below parse the paste into block
              // nodes (markdown/HTML), and `replaceSelection` can fit only
              // the first line's text inside the code block; the remaining
              // blocks get hoisted out below it.
              if (view.state.selection.$from.parent.type.spec.code === true) {
                const codeText = clipboardData.getData("text/plain");
                if (codeText.length === 0)
                  return isEmptyPaste(
                    parsed,
                    /<img\b/i.test(clipboardData.getData("text/html")),
                  );
                const tr = view.state.tr.insertText(
                  codeText.replace(/\r\n?/g, "\n"),
                );
                view.dispatch(
                  tr.setMeta(COMPOSER_PASTE_META, true).scrollIntoView(),
                );
                return true;
              }

              const composerContent =
                readComposerContentFromClipboardData(clipboardData);
              if (composerContent !== null) {
                return pasteWithValidatedImages(view, composerContent);
              }

              const html = clipboardData.getData("text/html");
              if (html.length > 0) {
                const sanitized = sanitizeMarkdownHtml(html);
                if (sanitized === null) return false;

                const parser = ProseMirrorDOMParser.fromSchema(
                  view.state.schema,
                );
                const slice = normalizeSliceSoftBreaks(
                  parser.parseSlice(sanitized, {
                    preserveWhitespace: false,
                  }),
                  view.state.schema,
                );
                return pasteSliceWithValidatedImages(
                  view,
                  slice,
                  sanitized.querySelector("img") !== null,
                );
              }

              const text = clipboardData.getData("text/plain");
              if (text.length === 0) return false;
              if (deps.preserveMessagePaste) {
                view.dispatch(
                  view.state.tr
                    .insertText(text.replace(/\r\n?/g, "\n"))
                    .setMeta(COMPOSER_PASTE_META, true)
                    .scrollIntoView(),
                );
                return true;
              }

              // A `/command …` pasted at the start of the composer (e.g. a copied
              // next-step prompt) becomes a slashCommand chip, mirroring the
              // submit-time normalization and the live suggestion popover. This
              // runs before the markdown branch so the command name and its
              // literal arguments are preserved verbatim.
              const slashSlice = leadingSlashCommandSlice(
                view.state,
                text,
                deps.pickerStore.getState().knownSlashCommands,
              );
              if (slashSlice !== null) {
                const tr = view.state.tr.replaceSelection(slashSlice);
                view.dispatch(
                  tr.setMeta(COMPOSER_PASTE_META, true).scrollIntoView(),
                );
                return true;
              }
              const existingSlashPaste = existingLeadingSlashCommandPaste(
                view.state,
                text,
                deps.pickerStore.getState().knownSlashCommands,
              );
              if (existingSlashPaste !== null) {
                const tr = view.state.tr.insertText(
                  existingSlashPaste.text,
                  existingSlashPaste.pos,
                );
                view.dispatch(
                  tr.setMeta(COMPOSER_PASTE_META, true).scrollIntoView(),
                );
                return true;
              }

              if (editor.markdown === undefined) return false;
              const slice = composerMarkdownContentSlice(
                view.state.schema,
                editor.markdown.parse(text),
              );
              if (slice === null) return false;
              // Blank lines intentionally replace selected text even when Markdown produces no nodes.
              if (slice.content.size === 0 && text.trim().length > 0)
                return true;
              const tr = view.state.tr.replaceSelection(
                normalizeSliceSoftBreaks(slice, view.state.schema),
              );
              view.dispatch(
                tr.setMeta(COMPOSER_PASTE_META, true).scrollIntoView(),
              );
              return true;
            },
            // Mirrors the `handlePaste` file-ownership guard above: a
            // file-like drop (real `File`s, or a URI entry that parses to a
            // `file://` path) is owned by the React-level drop handler.
            // Without this, ProseMirror's own default drop handling - which
            // runs whenever no plugin claims the drop - would insert whatever
            // text/html representation the drag also carries before React's
            // async path resolution lands.
            handleDrop(_view, event) {
              const dataTransfer = event.dataTransfer;
              if (dataTransfer === null) return false;
              return hasClaimableFileTransfer(dataTransfer);
            },
          },
        }),
        new Plugin({
          appendTransaction: (transactions, _oldState, newState) =>
            transactions.some(pastedOrDropped)
              ? ownChatMentionsAsText(
                  newState,
                  deps.pickerStore.getState().ownChatId,
                )
              : null,
        }),
      ];
    },
  });
}

/**
 * The files the document will still hold around the paste. A paste REPLACES
 * the selection, so a file inside it is gone once the paste lands and must not
 * count against the files the paste brings in.
 */
function fileIdentitiesAroundPaste(state: EditorState): Set<string> {
  const doc = state.selection.empty
    ? state.doc
    : state.tr.deleteSelection().doc;
  const identities = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name !== FILE_ATTACHMENT_NODE_TYPE) return true;
    identities.add(fileIdentityOfAttrs(node.attrs));
    return false;
  });
  return identities;
}

function fileIdentityOfAttrs(
  attrs: Record<string, unknown> | undefined,
): string {
  return fileAttachmentIdentity({
    hash: stringValue(attrs?.hash) ?? "",
    fileName: stringValue(attrs?.fileName) ?? "",
  });
}

function admitPastedFile(
  identities: Set<string>,
  attrs: Record<string, unknown> | undefined,
): boolean {
  const identity = fileIdentityOfAttrs(attrs);
  if (identities.has(identity)) return true;
  if (identities.size >= MAX_FILE_ATTACHMENTS_PER_MESSAGE) return false;
  identities.add(identity);
  return true;
}

/**
 * The per-message file cap, applied to a rich paste: every pasted file whose
 * `(hash, fileName)` is NEW is admitted only while the document holds fewer
 * than the most a message may carry. A file the document already holds adds
 * no line to the agent's list and always goes in. The left-out ones are named
 * so the person hears what the paste dropped.
 */
function capPastedFileAttachments(
  state: EditorState,
  content: JsonContent,
): { readonly content: JsonContent; readonly refusedNames: string[] } {
  const identities = fileIdentitiesAroundPaste(state);
  const refusedNames: string[] = [];
  const visit = (node: JsonContent): JsonContent | null => {
    if (node.type === FILE_ATTACHMENT_NODE_TYPE) {
      if (admitPastedFile(identities, node.attrs)) return node;
      refusedNames.push(stringValue(node.attrs?.fileName) ?? "file");
      return null;
    }
    if (node.content === undefined) return node;
    return {
      ...node,
      content: node.content.flatMap((child) => {
        const next = visit(child);
        return next === null ? [] : [next];
      }),
    };
  };
  return { content: visit(content) ?? content, refusedNames };
}

/** {@link capPastedFileAttachments} over an HTML paste's parsed fragment. */
function capPastedFileAttachmentFragment(
  state: EditorState,
  fragment: Fragment,
): { readonly fragment: Fragment; readonly refusedNames: string[] } {
  const identities = fileIdentitiesAroundPaste(state);
  const refusedNames: string[] = [];
  const visit = (current: Fragment): Fragment => {
    const kept: ProseMirrorNode[] = [];
    current.forEach((node) => {
      if (node.type.name === FILE_ATTACHMENT_NODE_TYPE) {
        if (admitPastedFile(identities, node.attrs)) kept.push(node);
        else refusedNames.push(stringValue(node.attrs.fileName) ?? "file");
        return;
      }
      kept.push(node.isLeaf ? node : node.copy(visit(node.content)));
    });
    return Fragment.fromArray(kept);
  };
  return { fragment: visit(fragment), refusedNames };
}

/** Whether a transaction put pasted or dropped content in the document. */
function pastedOrDropped(tr: Transaction): boolean {
  if (!tr.docChanged) return false;
  if (tr.getMeta(COMPOSER_PASTE_META) === true) return true;
  const uiEvent: unknown = tr.getMeta("uiEvent");
  return uiEvent === "paste" || uiEvent === "drop";
}

/**
 * Every mention of the box's own chat, which the @-menu and a drop never
 * offer it (`chatMentionableInBox`), replaced by its name as plain text, so
 * a paste or a drop of a copied chip cannot bring one in by any route. The
 * name carries no `@`, which would reopen the mention menu on it. `null`
 * when there is none.
 */
function ownChatMentionsAsText(
  state: EditorState,
  ownChatId: string | null,
): Transaction | null {
  if (ownChatId === null) return null;
  const found: {
    readonly pos: number;
    readonly node: ProseMirrorNode;
    readonly label: string;
  }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "mention") return true;
    const mention = mentionAttachmentFromAttrs(node.attrs);
    if (
      mention !== null &&
      mention.contextType === "chat" &&
      mention.chatId !== null &&
      !chatMentionableInBox(mention.chatId, ownChatId)
    ) {
      found.push({ pos, node, label: mention.label });
    }
    return false;
  });
  if (found.length === 0) return null;
  const tr = state.tr;
  for (const { pos, node, label } of found.toReversed()) {
    const end = pos + node.nodeSize;
    if (label.length === 0) tr.delete(pos, end);
    else tr.replaceWith(pos, end, state.schema.text(label, node.marks));
  }
  return tr.setMeta(COMPOSER_PASTE_META, true);
}

function plainSlashContent(node: JsonContent): JsonContent | null {
  if (node.type === "slashCommand") {
    const text = slashCommandPlainTextFromAttrs(node.attrs);
    if (text.length === 0) return null;
    return {
      type: "text",
      text,
      ...(node.marks === undefined ? {} : { marks: node.marks }),
    };
  }
  if (node.content === undefined) return node;
  return {
    ...node,
    content: node.content.flatMap((child) => {
      const plain = plainSlashContent(child);
      return plain === null ? [] : [plain];
    }),
  };
}

function plainSlashFragment(fragment: Fragment, schema: Schema): Fragment {
  const nodes: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    if (node.type.name === "slashCommand") {
      const text = slashCommandPlainTextFromAttrs(node.attrs);
      if (text.length > 0) nodes.push(schema.text(text, node.marks));
    } else {
      nodes.push(
        node.content.size === 0
          ? node
          : node.copy(plainSlashFragment(node.content, schema)),
      );
    }
  });
  return Fragment.fromArray(nodes);
}

// ProseMirror's fallback also replaces the selection. Empty paragraphs alone
// can be intentional, unless they are all that survived a rejected attachment.
function isEmptyPaste(slice: Slice, removedAttachment: boolean): boolean {
  return (
    slice.content.size === 0 ||
    (removedAttachment &&
      slice.content.content.every((node) => isNodeEmpty(node)))
  );
}

function pasteComposerContent(
  view: EditorView,
  content: JsonContent,
  removedAttachment: boolean,
): boolean {
  const slice = composerContentSlice(view.state.schema, content);
  if (slice === null) return false;
  if (isEmptyPaste(slice, removedAttachment)) return true;
  const tr = view.state.tr.replaceSelection(
    normalizeSliceSoftBreaks(slice, view.state.schema),
  );
  view.dispatch(tr.setMeta(COMPOSER_PASTE_META, true).scrollIntoView());
  return true;
}

// Collect a landing paste's inline-base64 images in document order, as
// descriptors for the ingest to validate. The nodes are NOT removed here — they
// stay in the content and are updated in place by `applyPastedB64ImageOutcomes`
// once the ingest returns its per-image verdicts (same traversal order).
function collectPastedB64Images(content: JsonContent): PastedComposerImage[] {
  const images: PastedComposerImage[] = [];
  collectPastedB64ImagesNode(content, images);
  return images;
}

function collectPastedB64ImagesNode(
  node: JsonContent,
  images: PastedComposerImage[],
): void {
  if (node.type === "imageAttachment") {
    const b64content = stringValue(node.attrs?.b64content);
    if (b64content !== null)
      images.push(pastedComposerImage(node.attrs, b64content));
    return;
  }
  node.content?.forEach((child) => collectPastedB64ImagesNode(child, images));
}

function collectPastedB64ImagesFromFragment(
  fragment: Fragment,
): PastedComposerImage[] {
  const images: PastedComposerImage[] = [];
  const visit = (frag: Fragment): void => {
    frag.forEach((node) => {
      if (node.type.name === "imageAttachment") {
        const b64content = stringValue(node.attrs.b64content);
        if (b64content !== null) {
          images.push(pastedComposerImage(node.attrs, b64content));
        }
        return;
      }
      if (node.isLeaf) return;
      visit(node.content);
    });
  };
  visit(fragment);
  return images;
}

function pastedComposerImage(
  attrs: Record<string, unknown> | undefined,
  b64content: string,
): PastedComposerImage {
  return {
    fileName: stringValue(attrs?.fileName) ?? "image",
    mimeType: stringValue(attrs?.mimeType) ?? "image/png",
    b64content,
  };
}

// Apply the ingest's per-image verdicts to the content, walking the b64 image
// nodes in the SAME order they were collected: an accepted node keeps its b64
// payload but takes the fresh id its background job is keyed on; a rejected node
// (and any `attachmentGroup` left empty) is dropped.
function applyPastedB64ImageOutcomes(
  content: JsonContent,
  outcomes: ReadonlyArray<PastedComposerImageOutcome>,
): JsonContent {
  const cursor = { index: 0 };
  return (
    applyPastedB64ImageOutcomesNode(content, outcomes, cursor) ?? {
      type: "doc",
      content: [],
    }
  );
}

function applyPastedB64ImageOutcomesNode(
  node: JsonContent,
  outcomes: ReadonlyArray<PastedComposerImageOutcome>,
  cursor: { index: number },
): JsonContent | null {
  if (node.type === "imageAttachment") {
    if (stringValue(node.attrs?.b64content) === null) return node;
    // Outcomes are 1:1 with the b64 nodes collected in this same traversal
    // order, so `cursor.index` always lands on this node's verdict.
    const outcome = outcomes[cursor.index];
    cursor.index += 1;
    if (outcome.kind === "rejected") return null;
    return { ...node, attrs: { ...node.attrs, id: outcome.id } };
  }
  if (node.content === undefined) return node;
  const children = node.content.flatMap((child) => {
    const applied = applyPastedB64ImageOutcomesNode(child, outcomes, cursor);
    return applied === null ? [] : [applied];
  });
  if (node.type === "attachmentGroup" && children.length === 0) return null;
  return { ...node, content: children };
}

function applyPastedB64ImageOutcomesToFragment(
  fragment: Fragment,
  outcomes: ReadonlyArray<PastedComposerImageOutcome>,
): Fragment {
  const cursor = { index: 0 };
  const visit = (frag: Fragment): Fragment => {
    const children: ProseMirrorNode[] = [];
    frag.forEach((node) => {
      if (node.type.name === "imageAttachment") {
        if (stringValue(node.attrs.b64content) === null) {
          children.push(node);
          return;
        }
        const outcome = outcomes[cursor.index];
        cursor.index += 1;
        if (outcome.kind === "rejected") return;
        children.push(
          node.type.create({ ...node.attrs, id: outcome.id }, null, node.marks),
        );
        return;
      }
      if (node.isLeaf) {
        children.push(node);
        return;
      }
      const inner = visit(node.content);
      if (node.type.name === "attachmentGroup" && inner.childCount === 0)
        return;
      children.push(node.copy(inner));
    });
    return Fragment.fromArray(children);
  };
  return visit(fragment);
}

function hashOnlyImageHashes(content: JsonContent): string[] {
  const hashes = new Set<string>();
  collectHashOnlyImageHashes(content, hashes);
  return Array.from(hashes);
}

function collectHashOnlyImageHashes(
  node: JsonContent,
  hashes: Set<string>,
): void {
  if (node.type === "imageAttachment") {
    const hash = stringValue(node.attrs?.hash);
    const b64content = stringValue(node.attrs?.b64content);
    if (hash !== null && b64content === null) hashes.add(hash);
    return;
  }
  node.content?.forEach((child) => collectHashOnlyImageHashes(child, hashes));
}

interface FilteredPastedImageContent {
  readonly content: JsonContent;
  readonly removedCount: number;
}

interface FilteredPastedImageNode {
  readonly node: JsonContent | null;
  readonly removedCount: number;
}

function filterUnavailablePastedImages(
  content: JsonContent,
  availableHashes: ReadonlySet<string>,
): FilteredPastedImageContent {
  const filtered = filterUnavailablePastedImageNode(content, availableHashes);
  return {
    content: filtered.node ?? { type: "doc", content: [] },
    removedCount: filtered.removedCount,
  };
}

function filterUnavailablePastedImageNode(
  node: JsonContent,
  availableHashes: ReadonlySet<string>,
): FilteredPastedImageNode {
  if (node.type === "imageAttachment") {
    const hash = stringValue(node.attrs?.hash);
    const b64content = stringValue(node.attrs?.b64content);
    if (hash !== null && b64content === null && !availableHashes.has(hash)) {
      return { node: null, removedCount: 1 };
    }
    return { node, removedCount: 0 };
  }
  if (node.content === undefined) return { node, removedCount: 0 };
  const filteredChildren = node.content.map((child) =>
    filterUnavailablePastedImageNode(child, availableHashes),
  );
  const children = filteredChildren.flatMap((child) =>
    child.node === null ? [] : [child.node],
  );
  const removedCount = filteredChildren.reduce(
    (count, child) => count + child.removedCount,
    0,
  );
  if (node.type === "attachmentGroup" && children.length === 0) {
    return { node: null, removedCount };
  }
  return { node: { ...node, content: children }, removedCount };
}

function hashOnlyImageFragmentHashes(fragment: Fragment): string[] {
  const hashes = new Set<string>();
  collectHashOnlyImageFragmentHashes(fragment, hashes);
  return Array.from(hashes);
}

function collectHashOnlyImageFragmentHashes(
  fragment: Fragment,
  hashes: Set<string>,
): void {
  fragment.forEach((node) => {
    if (node.type.name === "imageAttachment") {
      const hash = stringValue(node.attrs.hash);
      const b64content = stringValue(node.attrs.b64content);
      if (hash !== null && b64content === null) hashes.add(hash);
      return;
    }
    if (node.isLeaf) return;
    collectHashOnlyImageFragmentHashes(node.content, hashes);
  });
}

interface FilteredPastedImageSlice {
  readonly slice: Slice;
  readonly removedCount: number;
}

interface FilteredPastedImageFragment {
  readonly fragment: Fragment;
  readonly removedCount: number;
}

// Mirrors `filterUnavailablePastedImages`, but works on the ProseMirror
// `Slice`/`Fragment` directly instead of round-tripping through JSON, so the
// original slice's `openStart`/`openEnd` survive a strip. An inline atomic
// `imageAttachment` node's removal never changes block-nesting depth, so
// reusing the original open boundaries on the filtered fragment stays valid.
function filterUnavailablePastedImageSlice(
  slice: Slice,
  availableHashes: ReadonlySet<string>,
): FilteredPastedImageSlice {
  const filtered = filterUnavailablePastedImageFragment(
    slice.content,
    availableHashes,
  );
  return {
    slice: new Slice(filtered.fragment, slice.openStart, slice.openEnd),
    removedCount: filtered.removedCount,
  };
}

function filterUnavailablePastedImageFragment(
  fragment: Fragment,
  availableHashes: ReadonlySet<string>,
): FilteredPastedImageFragment {
  const children: ProseMirrorNode[] = [];
  let removedCount = 0;
  fragment.forEach((node) => {
    if (node.type.name === "imageAttachment") {
      const hash = stringValue(node.attrs.hash);
      const b64content = stringValue(node.attrs.b64content);
      if (hash !== null && b64content === null && !availableHashes.has(hash)) {
        removedCount += 1;
        return;
      }
      children.push(node);
      return;
    }
    if (node.isLeaf) {
      children.push(node);
      return;
    }
    const filteredChild = filterUnavailablePastedImageFragment(
      node.content,
      availableHashes,
    );
    removedCount += filteredChild.removedCount;
    if (
      node.type.name === "attachmentGroup" &&
      filteredChild.fragment.childCount === 0
    ) {
      return;
    }
    children.push(node.copy(filteredChild.fragment));
  });
  return { fragment: Fragment.fromArray(children), removedCount };
}

function showUnavailablePastedImageToast(removedCount: number): void {
  const plural = removedCount === 1 ? "image" : "images";
  const verb = removedCount === 1 ? "was" : "were";
  reportableErrorToast(
    removedCount === 1
      ? "Pasted image unavailable"
      : "Some pasted images are unavailable",
    {
      description: `${removedCount} ${plural} could not be found in this composer and ${verb} removed.`,
    },
    {
      title: "Pasted image unavailable",
      message: null,
      code: null,
      source: "Composer",
    },
  );
}

function composerMarkdownContentSlice(
  schema: Schema,
  content: JsonContent,
): Slice | null {
  try {
    const node = schema.nodeFromJSON(normalizeComposerMarkdownContent(content));
    if (node.type.name !== "doc") return new Slice(Fragment.from(node), 0, 0);
    const firstChild = node.firstChild;
    if (
      node.childCount === 1 &&
      firstChild !== null &&
      firstChild.type.name === "paragraph"
    ) {
      return new Slice(firstChild.content, 0, 0);
    }
    return new Slice(node.content, 0, 0);
  } catch {
    return null;
  }
}

function normalizeComposerMarkdownContent(content: JsonContent): JsonContent {
  return normalizeComposerMarkdownNode(content);
}

function normalizeComposerMarkdownNode(node: JsonContent): JsonContent {
  if (node.type === "heading") return headingAsBoldParagraph(node);
  if (node.type === "horizontalRule") return horizontalRuleAsTextParagraph();
  if (node.type === "blockquote") {
    return {
      type: "doc",
      content: normalizeComposerMarkdownChildren(node.content ?? []),
    };
  }
  const children = node.content;
  if (children === undefined) return node;
  return {
    ...node,
    content: normalizeComposerMarkdownChildren(children),
  };
}

function normalizeComposerMarkdownChildren(
  children: ReadonlyArray<JsonContent>,
): JsonContent[] {
  return children.flatMap((child) => {
    const normalized = normalizeComposerMarkdownNode(child);
    if (normalized.type === "doc") return normalized.content ?? [];
    return [normalized];
  });
}

function headingAsBoldParagraph(node: JsonContent): JsonContent {
  return {
    type: "paragraph",
    content: addBoldMarkToInlineContent(node.content ?? []),
  };
}

function horizontalRuleAsTextParagraph(): JsonContent {
  return {
    type: "paragraph",
    content: [{ type: "text", text: "---" }],
  };
}

function addBoldMarkToInlineContent(
  children: ReadonlyArray<JsonContent>,
): JsonContent[] {
  return children.map((child) => {
    const normalizedChild =
      child.content === undefined
        ? child
        : {
            ...child,
            content: addBoldMarkToInlineContent(child.content),
          };
    if (normalizedChild.type !== "text") return normalizedChild;
    return {
      ...normalizedChild,
      marks: marksWithBold(normalizedChild.marks ?? []),
    };
  });
}

function marksWithBold(
  marks: ReadonlyArray<{ type: string; attrs?: Record<string, unknown> }>,
): { type: string; attrs?: Record<string, unknown> }[] {
  if (marks.some((mark) => mark.type === BOLD_MARK.type)) return [...marks];
  return [...marks, BOLD_MARK];
}

function composerContentSlice(
  schema: Schema,
  content: JsonContent,
): Slice | null {
  try {
    const node = schema.nodeFromJSON(normalizeComposerContent(content));
    if (node.type.name === "doc") {
      return new Slice(node.content, 0, 0);
    }
    return new Slice(Fragment.from(node), 0, 0);
  } catch {
    return null;
  }
}

function leadingSlashCommandSlice(
  state: EditorState,
  text: string,
  knownCommands: SlashCommandCatalog | null,
): Slice | null {
  // Without a loaded catalog we cannot tell a real command from arbitrary text,
  // so leave the paste as plain text rather than risk a chip for a non-command.
  if (knownCommands === null) return null;
  if (!isLeadingSlashTarget(state)) return null;
  const parsed = parseLeadingSlashCommand(text);
  if (parsed === null) return null;
  // Match case-insensitively but build the chip from the resolved option, so a
  // pasted `/Plan` lands the same chip the popover would for `plan`.
  const command = knownCommands.get(parsed.name.toLowerCase());
  if (command === undefined) return null;
  const paragraph = slashCommandParagraph(
    command,
    text.slice(parsed.end),
    parsed.trigger,
  );
  try {
    const node = state.schema.nodeFromJSON(paragraph);
    return new Slice(node.content, 0, 0);
  } catch {
    return null;
  }
}

// True when a slashCommand inserted at the current selection would land at the
// document's leading position - the only place the leading-only schema guard
// keeps it. Reuses the suggestion plugin's `isLeadingRange` predicate so paste
// is exactly as permissive as typing, and bails when the first block already
// opens with a slashCommand chip (a second one would be stripped by the guard).
function isLeadingSlashTarget(state: EditorState): boolean {
  const { selection, doc } = state;
  if (!isLeadingRange(state, selection.from, selection.to)) return false;
  return leadingTokenInDocument(doc)?.node.type.name !== "slashCommand";
}

function existingLeadingSlashCommandPaste(
  state: EditorState,
  text: string,
  knownCommands: SlashCommandCatalog | null,
): { readonly pos: number; readonly text: string } | null {
  if (knownCommands === null) return null;
  // This path inserts after the existing chip without replacing the selection,
  // so restrict it to a collapsed caret. A range selection falls through to the
  // markdown branch, which replaces the selected content as the user expects.
  if (!state.selection.empty) return null;
  if (!isLeadingRange(state, state.selection.from, state.selection.to)) {
    return null;
  }
  const parsed = parseLeadingSlashCommand(text);
  if (parsed === null) return null;
  if (!knownCommands.has(parsed.name.toLowerCase())) return null;
  const leadingToken = leadingTokenInDocument(state.doc);
  if (leadingToken?.node.type.name !== "slashCommand") return null;
  return {
    pos: leadingToken.pos + leadingToken.node.nodeSize,
    text: text.startsWith(" ") ? text : ` ${text}`,
  };
}
