import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useChatComposerDraftAuthority } from "@/hooks/drafts/use-chat-composer-draft-authority";
import type { ComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  COMPOSER_HOST_REFRESH_EPOCH,
  admittedComposerDraftId,
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraftFork,
  type DraftState,
  EMPTY_COMPOSER_SELECTION,
  readComposerDraftSnapshot,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  awaitComposerAccess,
  heldComposerDraft,
  holdComposerDraft,
  holdComposerSelection,
  openHeldComposerDraft,
  storeHeldComposerDraft,
  useHeldComposerFact,
  useHeldComposerReplacements,
  type HeldComposerDraft,
} from "@/stores/composer/held-composer-draft";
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
import { containsImageAtoms } from "@/lib/composer/image-atoms";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";

import {
  subscribeComposerMentions,
  takeComposerMention,
} from "@/lib/composer/composer-mention-request";

import type { ComposerPromptEditorHandle } from "./composer-prompt-editor";
import {
  readDisplayedComposerDraftId,
  recordDisplayedComposerDraftId,
} from "./composer-displayed-draft";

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
  /**
   * The chat's host still asks whether the reader may open it: the box's text
   * is held on this device, and is the chat's draft once that host says yes.
   */
  readonly awaitsAccess?: boolean;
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
  const { awaitingRestoredChat, awaitsAccess, followsStoredDraft, hostId } =
    args;
  // The row this box reads: none while it does not follow the stored draft.
  const storedAddress = followsStoredDraft ? args.address : undefined;
  const setSelectionInStore = useComposerDraftStore(
    (state) => state.setSelection,
  );
  const [initialDraft] = useState(() =>
    readComposerDraftSnapshot(storedAddress),
  );
  const [initialHeld] = useState(() =>
    storedAddress === undefined ? null : openHeldComposerDraft(storedAddress),
  );
  const initialText = initialHeld ?? initialDraft;
  const initialSelection = initialText.selection;
  // Invariant, for every editor that follows the applied clear: key on the
  // count of clears this window applied, never on the clear revision. The
  // revision also moves when the preferences first open, which is not a
  // clear; a clear's notice before they open moves the count.
  const heardClear = useAppliedClearCount();
  const [mountedClear] = useState(heardClear);
  // A clear heard since mount removed the draft this composer started from.
  const initialContent =
    heardClear === mountedClear
      ? initialText.content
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
  const ownerLifetime = useSyncExternalStore(
    subscribeDraftOwnerLifetime,
    readDraftOwnerLifetimeSnapshot,
    readDraftOwnerLifetimeSnapshot,
  );

  // The chat's draft as the box last showed it, which an edit starts from.
  const shownContentRef = useRef(initialDraft.content);
  const { noteEdit } = useChatComposerDraftAuthority({
    address: args.address,
    tabHostId: hostId,
  });
  const handleDocumentChange = useCallback(
    (content: JsonContent, selection: { from: number; to: number }) => {
      if (!draftOwnerLifetimeCurrent(ownerLifetime)) return;
      if (awaitsAccess === true) {
        holdComposerDraft(
          args.address,
          { content, selection },
          shownContentRef.current,
        );
        return;
      }
      if (awaitingRestoredChat === true) return;
      const incarnation =
        readyEditor(args.editorRef)?.getEditorIncarnation() ?? null;
      const fork = noteEdit();
      if (fork && storedAddress && incarnation) {
        if (!draftOwnerLifetimeCurrent(ownerLifetime)) return;
        followEditedFork(fork, incarnation, {
          address: storedAddress,
          editorRef: args.editorRef,
        });
      }
      const priorId =
        selectComposerDraft(
          useComposerDraftStore.getState().drafts,
          args.address,
        )?.draftId ?? null;
      useComposerDraftStore
        .getState()
        .setSnapshot(args.address, content, selection);
      if (priorId === null) {
        if (readDisplayedComposerDraftId(incarnation) === null) {
          const mintedId =
            selectComposerDraft(
              useComposerDraftStore.getState().drafts,
              args.address,
            )?.draftId ?? null;
          recordDisplayedComposerDraftId(incarnation, mintedId);
        }
      }
    },
    [
      args.address,
      args.editorRef,
      noteEdit,
      storedAddress,
      awaitingRestoredChat,
      awaitsAccess,
      ownerLifetime,
    ],
  );

  // A caret moved by a document change is saved with that change, which
  // `handleDocumentChange` receives next: saving it here first would write
  // the row once more, with the old document under the new caret.
  const handleSelectionChange = useCallback(
    (selection: { from: number; to: number }, documentChanged: boolean) => {
      if (documentChanged || !draftOwnerLifetimeCurrent(ownerLifetime)) return;
      if (awaitsAccess === true) {
        holdComposerSelection(args.address, selection);
        return;
      }
      if (awaitingRestoredChat === true) return;
      setSelectionInStore(args.address, selection, args.hostId);
    },
    [
      args.address,
      args.hostId,
      awaitingRestoredChat,
      awaitsAccess,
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
  const appliedResetEpochRef = useRef<number | null>(draftResetEpoch);
  // The account whose draft the box last showed. Another account's row
  // replaces the box whatever its reset epoch: two accounts' rows for one
  // chat can carry the same epoch.
  const appliedOwnerRef = useRef(ownerLifetime);
  // Whether the editor has shown the stored draft: a box that took text only
  // has not, until the bridge's first run once it follows the draft, whether
  // or not there is a row to apply then. Nothing typed after that run is the
  // draft being shown.
  const showsStoredDraftRef = useRef(followsStoredDraft);
  // What a new editor shows until a draft is put into it.
  const startDraftIdRef = useRef(initialDraft.draftId);
  const heldReplacements = useHeldComposerReplacements(storedAddress);
  const appliedHeldRef = useRef(initialHeld?.replacements ?? 0);
  const { editorRef, address } = args;
  const applyPendingDraft = useCallback(() => {
    if (!followsStoredDraft) return true;
    const editor = readyEditor(editorRef);
    if (editor === null) return false;
    const incarnation = editor.getEditorIncarnation();
    if (readDisplayedComposerDraftId(incarnation) === undefined) {
      recordDisplayedComposerDraftId(incarnation, startDraftIdRef.current);
    }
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
    // Text held for the chat is the box's own: the draft is under it until the
    // chat opens, whatever becomes of that draft meanwhile.
    const held = shown
      ? heldComposerDraft(address)
      : openHeldComposerDraft(address);
    if (held !== null) {
      const applied = appliedHeldRef.current;
      appliedHeldRef.current = held.replacements;
      appliedOwnerRef.current = owner;
      showHeld(editor, held, applied, shown && !ownerChanged);
      return true;
    }
    const resetEpoch = draft?.resetEpoch ?? -1;
    const startsAnew = cleared || ownerChanged;
    // Another window may have sent the preview without changing our draft.
    if (
      !startsAnew &&
      appliedHeldRef.current === 0 &&
      resetEpoch === appliedResetEpochRef.current
    )
      return true;
    appliedHeldRef.current = 0;
    appliedClearRef.current = clears;
    appliedResetEpochRef.current = resetEpoch;
    appliedOwnerRef.current = owner;
    const { draftId, content } = draft ?? EMPTY_COMPOSER_DRAFT;
    recordDisplayedComposerDraftId(incarnation, startsAnew ? null : draftId);
    shownContentRef.current = content;
    showDraft(editor, draft, startsAnew, shown);
    return true;
  }, [editorRef, address, followsStoredDraft]);
  useEffect(() => {
    applyPendingDraft();
  }, [
    applyPendingDraft,
    args.editorReadyTick,
    awaitsAccess,
    draftResetEpoch,
    heardClear,
    heldReplacements,
    ownerLifetime,
  ]);
  useTakeComposerMention({
    address,
    editorRef,
    editorReadyTick: args.editorReadyTick,
    takesMention: args.takesMention === true,
  });

  useLayoutEffect(
    () => (awaitsAccess === true ? awaitComposerAccess(address) : undefined),
    [address, awaitsAccess],
  );
  // Before the person's next edit, which goes into the draft itself. The draft
  // is bound first, or its edit would have no computer to go to.
  useLayoutEffect(() => {
    if (awaitingRestoredChat === true || awaitsAccess === true) return;
    if (!followsStoredDraft) return;
    const held = openHeldComposerDraft(address);
    if (held === null) return;
    bindComposerDraftHost(address, hostId);
    const stored = storeHeldComposerDraft(address, hostId);
    if (!stored || held.replacements !== appliedHeldRef.current) {
      appliedResetEpochRef.current = null;
      return;
    }
    // The text in the box is the draft now, maybe under an id of its own.
    appliedHeldRef.current = 0;
    const { draftId } = readComposerDraftSnapshot(address);
    startDraftIdRef.current = draftId;
    recordDisplayedComposerDraftId(
      readyEditor(editorRef)?.getEditorIncarnation() ?? null,
      draftId,
    );
  }, [
    address,
    awaitingRestoredChat,
    awaitsAccess,
    editorRef,
    followsStoredDraft,
    hostId,
    ownerLifetime,
  ]);
  useEffect(() => {
    if (awaitingRestoredChat === true || awaitsAccess === true) return;
    bindComposerDraftHost(address, hostId);
    return () => {
      unbindComposerDraftHost(address, hostId);
    };
  }, [address, awaitingRestoredChat, awaitsAccess, hostId]);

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
  // A take leases the next id in main. The first keystroke can move onto
  // that id without a document reset. Keep the caret and undo history intact.
  useLayoutEffect(() => {
    if (!draftId || !storedAddress || awaitsAccess || awaitingRestoredChat)
      return;
    const editor = readyEditor(editorRef);
    if (!editor) return;
    const incarnation = editor.getEditorIncarnation();
    const displayed = readDisplayedComposerDraftId(incarnation);
    if (!displayed || displayed === draftId) return;
    const admitted = admittedComposerDraftId(
      readComposerDraftSnapshot(storedAddress),
      displayed,
      hostId,
      editor.getJSON(),
    );
    if (admitted) recordDisplayedComposerDraftId(incarnation, admitted);
  }, [
    draftId,
    storedAddress,
    awaitsAccess,
    awaitingRestoredChat,
    editorRef,
    hostId,
  ]);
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
const hasImageAtoms = factPerDocument(containsImageAtoms);
const hasFiles = factPerDocument(containsFileAttachments);
const hasPendingFile = factPerDocument(containsPendingFileAttachment);

/**
 * `fact` of the text held for the chat at `address`, else of the document saved
 * there, the empty document when none.
 */
function useDraftContentFact(
  address: ChatDraftAddress | undefined,
  fact: (content: JsonContent) => boolean,
): boolean {
  const held = useHeldComposerFact(address, fact);
  const saved = useComposerDraftStore((state) =>
    fact(
      (address === undefined
        ? undefined
        : selectComposerDraft(state.drafts, address)?.content) ??
        EMPTY_COMPOSER_DRAFT.content,
    ),
  );
  return held ?? saved;
}

// Submit can run before the next render. Only the editor that forked the
// displayed draft can follow its new id without applying a new document.
function followEditedFork(
  fork: ComposerDraftFork,
  incarnation: ComposerEditorIncarnation,
  input: Pick<UseChatComposerDraftArgs, "address" | "editorRef">,
): void {
  const { address, editorRef } = input;
  if (
    readyEditor(editorRef)?.getEditorIncarnation() !== incarnation ||
    readDisplayedComposerDraftId(incarnation) !== fork.previousId ||
    heldComposerDraft(address) !== null
  )
    return;
  const row = selectComposerDraft(
    useComposerDraftStore.getState().drafts,
    address,
  );
  if (
    row?.draftId === fork.draftId &&
    row.supersedes === fork.previousId &&
    row.ownerHostId === null &&
    row.origin === null
  ) {
    recordDisplayedComposerDraftId(incarnation, fork.draftId);
  }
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
 * Puts text held for the chat in the editor, unless it is the box's own:
 * `applied` is the change to it from outside that the box has shown.
 */
function showHeld(
  editor: ComposerPromptEditorHandle,
  held: HeldComposerDraft,
  applied: number,
  shown: boolean,
): void {
  if (!shown) editor.resetContent(held.content, held.selection);
  else if (held.replacements !== applied)
    editor.syncContent(held.content, held.selection);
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
  const { address, editorRef, editorReadyTick } = args;
  const presence = useSurfacePresence(args.takesMention);
  useEffect(() => {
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
    return presence.during(() => {
      take();
      return subscribeComposerMentions(address, take);
    });
  }, [address, editorReadyTick, editorRef, presence]);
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
