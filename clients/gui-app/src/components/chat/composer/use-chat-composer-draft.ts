import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import { splitLeadingSideChatCommand } from "@/lib/chats/side-chat-command";
import { annotationHasCrop } from "@/lib/composer/annotation-image-atoms";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  COMPOSER_HOST_REFRESH_EPOCH,
  EMPTY_COMPOSER_DRAFT,
  type DraftState,
  EMPTY_COMPOSER_SELECTION,
  readComposerDraftSnapshot,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  draftOwnerLifetimeCurrent,
  readDraftOwnerLifetimeSnapshot,
  subscribeDraftOwnerLifetime,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { useAppliedClearCount } from "@/lib/persist/use-applied-clear-count";
import { appliedClearCount } from "@/lib/persist/preference-storage";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  bindComposerDraftHost,
  unbindComposerDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  containsFileAttachments,
  containsPendingFileAttachment,
} from "@/lib/composer/file-attachments";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { containsImageAtoms } from "@/lib/composer/image-atoms";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";

import {
  subscribeComposerMentions,
  takeComposerMention,
} from "@/lib/composer/composer-mention-request";

import type { ComposerPromptEditorHandle } from "./composer-prompt-editor";

interface UseChatComposerDraftArgs {
  /** The chat in its task: the draft's key, so it never meets another task's. */
  readonly address: ChatDraftAddress;
  readonly hostId: string;
  /**
   * Whether the box shows the chat's stored draft. A box that takes text only
   * neither reads nor applies it: its text is this window's alone. A box that
   * starts to follow it then shows it, as nothing of it was applied before.
   */
  readonly followsStoredDraft: boolean;
  readonly awaitingRestoredChat?: boolean;
  readonly hasPendingEdit?: (() => boolean) | undefined;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  /** Bumped by the owner when `ComposerPromptEditor` fires `onEditorReady`. */
  readonly editorReadyTick: number;
  /**
   * Whether this box shows and can be written in now, so it takes a chip
   * another chat left for it (`composer-mention-request.ts`). Absent: it
   * takes none.
   */
  readonly takesMention?: boolean;
  /**
   * Display snapshots recorded on this chat's draft row so the drafts list
   * can name it once this composer is gone (the titles come from the
   * open-epic projector, which only exists while the epic is open). `null`
   * before the projector has answered - and, on the mobile standalone chat
   * view, for the whole lifetime of the mount, since this composer renders
   * there with no `<EpicSessionProvider>` to read. The store treats a `null`
   * as "not answered" and keeps whatever label it already has, so neither
   * case blanks a row the drafts list can name.
   */
  readonly chatTitle: string | null;
  readonly epicTitle: string | null;
}

export function useChatComposerDraft(args: UseChatComposerDraftArgs) {
  const { awaitingRestoredChat, followsStoredDraft, hasPendingEdit, hostId } =
    args;
  // The row this box reads: none while it does not follow the stored draft.
  const storedAddress = followsStoredDraft ? args.address : undefined;
  const setSelectionInStore = useComposerDraftStore(
    (state) => state.setSelection,
  );
  const [initialDraft] = useState(() =>
    readComposerDraftSnapshot(storedAddress),
  );
  const initialSelection = initialDraft.selection;
  // Invariant, for every editor that follows the applied clear: key on the
  // count of clears this window applied, never on the clear revision. The
  // revision also moves when the preferences first open, which is not a
  // clear; a clear's notice before they open moves the count.
  const heardClear = useAppliedClearCount();
  const [mountedClear] = useState(heardClear);
  // A clear heard since mount removed the draft this composer started from.
  const initialContent =
    heardClear === mountedClear
      ? initialDraft.content
      : EMPTY_COMPOSER_DRAFT.content;

  const draftResetEpoch = useComposerDraftStore((state) =>
    storedAddress === undefined
      ? -1
      : (selectComposerDraft(state.drafts, storedAddress)?.resetEpoch ?? -1),
  );
  // What the composer reads of the document is booleans, so a keystroke
  // re-renders it only when one of them flips: the editor already shows the
  // text, and the attachment strip reads the document itself.
  const draftHasText = useDraftContentFact(storedAddress, hasText);
  const draftAsksAside = useDraftContentFact(storedAddress, asksAside);
  const draftWordsAsideQuestion = useDraftContentFact(
    storedAddress,
    wordsAsideQuestion,
  );
  const draftHasImageAtoms = useDraftContentFact(storedAddress, hasImageAtoms);
  const draftHasFiles = useDraftContentFact(storedAddress, hasFiles);
  const draftHasPendingFile = useDraftContentFact(
    storedAddress,
    hasPendingFile,
  );
  const draftAnnotationCount = useComposerDraftStore((state) =>
    storedAddress === undefined
      ? 0
      : (selectComposerDraft(state.drafts, storedAddress)?.browserAnnotations
          .length ?? 0),
  );
  const draftHasImages = draftHasImageAtoms || draftAnnotationCount > 0;
  const draftHasCrops = useComposerDraftStore(
    (state) =>
      storedAddress !== undefined &&
      selectComposerDraft(state.drafts, storedAddress)?.browserAnnotations.some(
        annotationHasCrop,
      ) === true,
  );
  const ownerLifetime = useSyncExternalStore(
    subscribeDraftOwnerLifetime,
    readDraftOwnerLifetimeSnapshot,
    readDraftOwnerLifetimeSnapshot,
  );

  const handleDocumentChange = useCallback(
    (content: JsonContent, selection: { from: number; to: number }) => {
      if (
        awaitingRestoredChat === true ||
        !draftOwnerLifetimeCurrent(ownerLifetime)
      )
        return;
      useComposerDraftStore
        .getState()
        .setSnapshot(args.address, content, selection);
    },
    [args.address, awaitingRestoredChat, ownerLifetime],
  );

  // A caret moved by a document change is saved with that change, which
  // `handleDocumentChange` receives next: saving it here first would write
  // the row once more, with the old document under the new caret.
  const handleSelectionChange = useCallback(
    (selection: { from: number; to: number }, documentChanged: boolean) => {
      if (
        documentChanged ||
        awaitingRestoredChat === true ||
        !draftOwnerLifetimeCurrent(ownerLifetime)
      )
        return;
      setSelectionInStore(args.address, selection, args.hostId);
    },
    [
      args.address,
      args.hostId,
      awaitingRestoredChat,
      ownerLifetime,
      setSelectionInStore,
    ],
  );

  // `resetEpoch` bumps (queue-edit restore, failed-send restore, a quote
  // appended from elsewhere, a host's newer draft) can land while no live
  // editor is behind the handle: Tiptap destroys the editor it built when the
  // composer's effects did not run in time (Suspense hid it) and builds the
  // next when they do, and the handle's methods no-op in between, so applying
  // "into" it would silently swallow the reset. `isReady()` blocks that, and
  // `editorReadyTick` (the owner's re-render signal for `onEditorReady`)
  // re-runs the effect for the pending-epoch catch-up once the editor truly
  // exists. `appliedResetEpochRef` keeps the apply idempotent per epoch; it
  // stamps the LIVE epoch read alongside the content so a bump that lands
  // between render and effect flush is not re-applied (which would re-fire
  // `focus("end")`). `syncContent` (not `setContent`) pushes the store's
  // already-recorded content into the editor WITHOUT re-emitting
  // `onDocumentChange` - the store bumped `revision` itself when it recorded
  // this replacement, so an echoed document-change here would double-count the
  // one edit.
  //
  // A clear in any window empties this composer at once, with no undo back
  // to what it held, so its next keystroke writes nothing the clear removed.
  // A replacement made since the clear is the draft's first content, and the
  // reset epochs start again with that draft.
  const appliedClearRef = useRef(mountedClear);
  const appliedResetEpochRef = useRef(draftResetEpoch);
  // The account whose draft the box last showed. Another account's row
  // replaces the box whatever its reset epoch: two accounts' rows for one
  // chat can carry the same epoch.
  const appliedOwnerRef = useRef(ownerLifetime);
  // Whether the editor has shown the stored draft: a box that took text only
  // has not, until the bridge's first run once it follows the draft, whether
  // or not there is a row to apply then. Nothing typed after that run is the
  // draft being shown.
  const showsStoredDraftRef = useRef(followsStoredDraft);
  const { editorRef, address } = args;
  const applyPendingDraft = useCallback(() => {
    const editor = followsStoredDraft ? readyEditor(editorRef) : null;
    if (editor === null) return;
    const shown = showsStoredDraftRef.current;
    showsStoredDraftRef.current = true;
    const draft = selectComposerDraft(
      useComposerDraftStore.getState().drafts,
      address,
    );
    const clears = appliedClearCount();
    const cleared = clears !== appliedClearRef.current;
    const owner = readDraftOwnerLifetimeSnapshot();
    const ownerChanged = !sameDraftOwner(owner, appliedOwnerRef.current);
    const resetEpoch = draft?.resetEpoch ?? -1;
    // An edit not yet in its account's row holds the box until it lands,
    // after an account change as before one.
    const locallyEdited = hasPendingEdit?.() === true;
    if (
      !cleared &&
      (locallyEdited ||
        (!ownerChanged && resetEpoch === appliedResetEpochRef.current))
    )
      return;
    appliedClearRef.current = clears;
    appliedResetEpochRef.current = resetEpoch;
    appliedOwnerRef.current = owner;
    showDraft(editor, draft, cleared || ownerChanged, shown);
  }, [editorRef, address, followsStoredDraft, hasPendingEdit]);
  useEffect(() => {
    applyPendingDraft();
  }, [
    applyPendingDraft,
    args.editorReadyTick,
    draftResetEpoch,
    heardClear,
    ownerLifetime,
  ]);
  useTakeComposerMention({
    address,
    editorRef,
    editorReadyTick: args.editorReadyTick,
    takesMention: args.takesMention === true,
  });

  useEffect(() => {
    if (awaitingRestoredChat === true) return;
    bindComposerDraftHost(address, hostId);
    return () => {
      unbindComposerDraftHost(address, hostId);
    };
  }, [address, awaitingRestoredChat, hostId]);

  // Kept out of the bind effect above for two reasons: a title arriving late
  // would tear down and re-register the host binding, and the setter is a
  // no-op until this chat HAS a row - which happens on the first keystroke,
  // not on mount. `draftId` is the signal for exactly that moment, so the
  // labels land on the row the list will show.
  const setComposerDraftTitles = useComposerDraftStore(
    (state) => state.setComposerDraftTitles,
  );
  const draftId = useComposerDraftStore(
    (state) => selectComposerDraft(state.drafts, args.address)?.draftId ?? null,
  );
  useEffect(() => {
    if (draftId === null || awaitingRestoredChat === true) return;
    setComposerDraftTitles(args.address, args.chatTitle, args.epicTitle);
  }, [
    args.address,
    args.chatTitle,
    args.epicTitle,
    awaitingRestoredChat,
    draftId,
    setComposerDraftTitles,
  ]);

  return {
    heardClear,
    initialContent,
    initialSelection,
    draftHasText,
    draftAsksAside,
    draftAsksAsideQuestion:
      draftWordsAsideQuestion || (draftAsksAside && draftHasCrops),
    draftHasImages,
    draftHasFiles,
    draftHasPendingFile,
    handleDocumentChange,
    handleSelectionChange,
    applyPendingDraft,
  };
}

/**
 * `fact` of a document, computed once per document value. Every composer's
 * selectors run on every draft store change, any chat's included, and a
 * document they did not see change is answered from here.
 */
function factPerDocument(
  fact: (content: JsonContent) => boolean,
): (content: JsonContent) => boolean {
  const known = new WeakMap<JsonContent, boolean>();
  return (content) => {
    const cached = known.get(content);
    if (cached !== undefined) return cached;
    const answer = fact(content);
    known.set(content, answer);
    return answer;
  };
}

const hasText = factPerDocument(
  (content) =>
    extractPlainTextFromComposerJSONContent(content).trim().length > 0,
);
/** Leads with `/btw`, so a submit starts a side conversation. */
const asksAside = factPerDocument(
  (content) => splitLeadingSideChatCommand(content) !== null,
);
/** The same with something of its own to ask, which a bare `/btw` has not. */
const wordsAsideQuestion = factPerDocument((content) => {
  const aside = splitLeadingSideChatCommand(content);
  return aside !== null && contentIsSubmittable(aside.rest);
});
const hasImageAtoms = factPerDocument(containsImageAtoms);
const hasFiles = factPerDocument(containsFileAttachments);
const hasPendingFile = factPerDocument(containsPendingFileAttachment);

/** `fact` of the document saved at `address`, the empty document when none. */
function useDraftContentFact(
  address: ChatDraftAddress | undefined,
  fact: (content: JsonContent) => boolean,
): boolean {
  return useComposerDraftStore((state) =>
    fact(
      (address === undefined
        ? undefined
        : selectComposerDraft(state.drafts, address)?.content) ??
        EMPTY_COMPOSER_DRAFT.content,
    ),
  );
}

function readyEditor(
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
): ComposerPromptEditorHandle | null {
  const editor = editorRef.current;
  return editor !== null && editor.isReady() ? editor : null;
}

/** Whether two draft-owner lifetimes are the same account's, unchanged since. */
function sameDraftOwner(
  a: DraftOwnerLifetime | null,
  b: DraftOwnerLifetime | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.owner === b.owner && a.transitionEpoch === b.transitionEpoch;
}

/**
 * Puts the stored draft in the editor. Shown for the first time (not
 * `shown`), it is not an edit the person made in this box: no undo goes back
 * to the box before it. A clear or another account's draft `replaces` what the
 * box held, so no undo goes back to that either.
 */
function showDraft(
  editor: ComposerPromptEditorHandle,
  draft: DraftState | undefined,
  replaces: boolean,
  shown: boolean,
): void {
  if (replaces || draft === undefined) {
    editor.resetContent(
      draft?.content ?? EMPTY_COMPOSER_DRAFT.content,
      draft?.selection ?? EMPTY_COMPOSER_SELECTION,
    );
  } else if (!shown) {
    editor.resetContent(draft.content, draft.selection);
  } else if (shouldSyncDraft(editor, draft)) {
    editor.syncContent(draft.content, draft.selection);
  }
}

/**
 * Whether the box has to be rewritten to show `draft`. A row never replaced
 * (`resetEpoch` 0) with the box's own document is the box's first edit saved:
 * rewriting it would drop the files of the same pick still to be added.
 */
function shouldSyncDraft(
  editor: ComposerPromptEditorHandle,
  draft: DraftState,
): boolean {
  if (replaceEqualDeep(draft.content, editor.getJSON()) !== draft.content) {
    return true;
  }
  return (
    draft.resetEpoch !== 0 &&
    (draft[COMPOSER_HOST_REFRESH_EPOCH] !== draft.resetEpoch ||
      !editor.hasFocus())
  );
}

/**
 * Takes a chip another chat left for this chat's message box
 * (`composer-mention-request.ts`) while this box shows and can be written in
 * (`takesMention`) and its editor is ready: adds it at the end of the draft
 * as the person's own edit, keeping what is there, with the caret after it,
 * and focuses the box unless the person is typing in another field. A box
 * that cannot be written in never takes it; one whose editor is not ready
 * yet takes it once it is.
 */
function useTakeComposerMention(args: {
  readonly address: ChatDraftAddress;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly editorReadyTick: number;
  readonly takesMention: boolean;
}): void {
  const { address, editorRef, editorReadyTick, takesMention } = args;
  useEffect(() => {
    if (!takesMention) return;
    const take = (): void => {
      const editor = editorRef.current;
      if (editor === null || !editor.isReady()) return;
      const mention = takeComposerMention(address);
      if (mention === null) return;
      editor.insertMentionAttachment(mention, "end");
      if (editor.hasFocus() || !typingElsewhere()) {
        editor.focusAtEnd("reveal-caret");
      }
    };
    take();
    return subscribeComposerMentions(address, take);
  }, [address, editorReadyTick, editorRef, takesMention]);
}

/** Whether the person's caret is in a field other than a message box's own. */
function typingElsewhere(): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  );
}
