import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { contentHasInput } from "@/lib/composer/composer-content";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { appLogger, describeLogError } from "@/lib/logger";
import { useLandingDraftRetirements } from "@/lib/persist/landing-sends-port";
import { draftOwnerLifetimeCurrent } from "@/lib/persist/draft-owner";
import { onWindowGoing } from "@/lib/windows/window-going";
import {
  emptyLandingDraftWorkspaceSnapshot,
  flushLandingDraftProjection,
  isOpenLandingDraft,
  landingDraftIsSaved,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  noteTypedCopy,
  readTypedOpenings,
  useOpeningSendStore,
  type TypedCopy,
  type TypedOpening,
} from "@/stores/sandboxes/opening-send-store";

/** As long as a draft's own composer waits before it writes. */
const COPY_DEBOUNCE_MS = 300;

/** The copy draft currently being written or removed by this module. */
let activeCopyId: string | null = null;

/**
 * Keeps what is typed for a next message in a closed draft as well, so that a
 * reload, a closed app or a sign-out leaves it in Drafts. The copy goes once
 * its text is in the chat or with its message.
 */
export function followTypedCopies(): () => void {
  let timer: number | null = null;
  const noteUserOwned = (): void => {
    for (const opening of readTypedOpenings()) {
      const { copy } = opening;
      if (
        copy !== null &&
        copy.userOwned !== true &&
        copy.draftId !== activeCopyId &&
        ownCopyId(copy) === null
      ) {
        noteTypedCopy(opening, { ...copy, saved: false, userOwned: true });
      }
    }
  };
  const save = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    for (const opening of readTypedOpenings()) {
      if (opening.typed !== null && contentHasInput(opening.typed)) {
        if (opening.copy?.typed !== opening.typed) saveTypedCopy(opening);
      } else if (opening.copy !== null) {
        dropTypedCopy(opening);
        noteTypedCopy(opening, null);
      }
    }
  };
  const saveSoon = (): void => {
    if (!readTypedOpenings().some(copyIsBehind)) return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(save, COPY_DEBOUNCE_MS);
  };
  noteUserOwned();
  saveSoon();
  const stops = [
    useOpeningSendStore.subscribe(saveSoon),
    useLandingDraftStore.subscribe(noteUserOwned),
    // Main can answer differently about a draft it did not allow yet.
    useLandingDraftRetirements.subscribe(saveSoon),
    onWindowGoing(save),
  ];
  return () => {
    stops.forEach((stop) => stop());
    save();
  };
}

function copyIsBehind({ typed, copy }: TypedOpening): boolean {
  return typed !== null && contentHasInput(typed)
    ? copy?.typed !== typed
    : copy !== null;
}

/**
 * Brings the copy up to date. `false` while main cannot say whether its draft
 * may be made. One the person opened, changed or deleted is theirs: what is
 * typed after that gets a new one.
 */
export function saveTypedCopy(opening: TypedOpening): boolean {
  const { typed, copy, drafts } = opening;
  if (typed === null || (copy?.typed === typed && ownCopyId(copy) !== null))
    return true;
  if (!draftOwnerLifetimeCurrent(drafts)) return false;
  const first = {
    draftId: pendingSandboxRecoveryDraftId(`${opening.copyKey}:typed`),
    typed,
    saved: false,
  };
  // From the send, so that no second look makes a second draft.
  const id = ownCopyId(copy ?? first) ?? freeCopyId(first.draftId);
  let saved = true;
  activeCopyId = id;
  try {
    writeCopy(id, typed, opening);
    saved = landingDraftIsSaved(id);
  } catch (error: unknown) {
    // Storage refused the row, which stays in memory: the next change of a
    // draft writes it again.
    saved = false;
    appLogger.warn("[opening-send] typed text is not saved yet", {
      error: describeLogError(error),
    });
  } finally {
    activeCopyId = null;
  }
  if (!useLandingDraftStore.getState().drafts.some((draft) => draft.id === id))
    return false;
  const written: TypedCopy = { draftId: id, typed, saved: false };
  noteTypedCopy(opening, written);
  // Inline pasted images are stripped on persist, so keep the close warning.
  if (saved && stripBase64ImageNodes(typed) === typed)
    void flushLandingDraftProjection().then(
      () => {
        const now = readTypedOpenings().find(
          ({ copyKey }) => copyKey === opening.copyKey,
        );
        if (now?.copy === written && ownCopyId(written) !== null)
          noteTypedCopy(now, { ...written, saved: true });
      },
      () => undefined,
    );
  return true;
}

function writeCopy(
  id: string,
  typed: JsonContent,
  { settings, accountFollowsDefault }: TypedOpening,
): void {
  const store = useLandingDraftStore.getState();
  if (store.drafts.some((draft) => draft.id === id)) {
    store.setDraftContent(id, typed, null);
    return;
  }
  store.installLandingDraft({
    id,
    content: typed,
    selection: null,
    lastTouchedAt: Date.now(),
    settings,
    accountFollowsDefault,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability: "in-memory",
  });
}

/** Its text has reached another place: the chat, or the draft of its message. */
export function dropTypedCopy({ copy }: Pick<TypedOpening, "copy">): void {
  const id = ownCopyId(copy);
  if (id === null) return;
  activeCopyId = id;
  try {
    useLandingDraftStore.getState().deleteDraft(id);
  } catch (error: unknown) {
    appLogger.warn("[opening-send] could not remove typed-text draft", {
      error: describeLogError(error),
    });
  } finally {
    activeCopyId = null;
  }
}

function ownCopyId(copy: TypedCopy | null): string | null {
  if (copy === null || copy.userOwned === true) return null;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === copy.draftId);
  return draft !== undefined &&
    !isOpenLandingDraft(draft) &&
    (jsonValuesEqual(draft.content, copy.typed) ||
      jsonValuesEqual(draft.content, stripBase64ImageNodes(copy.typed)))
    ? draft.id
    : null;
}

function freeCopyId(first: string): string {
  return landingDraftIsRetired(first) ||
    useLandingDraftStore.getState().drafts.some((draft) => draft.id === first)
    ? uuidv4()
    : first;
}
