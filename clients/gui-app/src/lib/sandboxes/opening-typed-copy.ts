import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { contentHasInput } from "@/lib/composer/composer-content";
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

/**
 * Keeps what is typed for a next message in a closed draft as well, so that a
 * reload, a closed app or a sign-out leaves it in Drafts. The copy goes once
 * its text is in the chat or with its message.
 */
export function followTypedCopies(): () => void {
  let timer: number | null = null;
  const save = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    for (const opening of readTypedOpenings()) {
      if (opening.typed !== null && contentHasInput(opening.typed))
        saveTypedCopy(opening);
      else if (opening.copy !== null) {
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
  saveSoon();
  const stops = [
    useOpeningSendStore.subscribe(saveSoon),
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
  if (typed === null || copy?.typed === typed) return true;
  if (!draftOwnerLifetimeCurrent(drafts)) return false;
  const first = {
    draftId: pendingSandboxRecoveryDraftId(`${opening.copyKey}:typed`),
    typed,
    saved: false,
  };
  // From the send, so that no second look makes a second draft.
  const id = ownCopyId(copy ?? first) ?? freeCopyId(first.draftId);
  let saved = true;
  try {
    writeCopy(id, typed, opening);
  } catch (error: unknown) {
    // Storage refused the row, which stays in memory: the next change of a
    // draft writes it again.
    saved = false;
    appLogger.warn("[opening-send] typed text is not saved yet", {
      error: describeLogError(error),
    });
  }
  if (!useLandingDraftStore.getState().drafts.some((draft) => draft.id === id))
    return false;
  const written = { draftId: id, typed, saved: false };
  noteTypedCopy(opening, written);
  if (saved)
    void flushLandingDraftProjection().then(
      () => {
        const now = readTypedOpenings().find(
          ({ copyKey }) => copyKey === opening.copyKey,
        );
        if (now?.copy === written)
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
  if (id !== null) useLandingDraftStore.getState().deleteDraft(id);
}

function ownCopyId(copy: TypedCopy | null): string | null {
  if (copy === null) return null;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === copy.draftId);
  return draft !== undefined &&
    !isOpenLandingDraft(draft) &&
    jsonValuesEqual(draft.content, copy.typed)
    ? draft.id
    : null;
}

function freeCopyId(first: string): string {
  return landingDraftIsRetired(first) ||
    useLandingDraftStore.getState().drafts.some((draft) => draft.id === first)
    ? uuidv4()
    : first;
}
