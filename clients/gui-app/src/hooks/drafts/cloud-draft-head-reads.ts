import { focusedChatTile } from "@/lib/composer/focused-chat-tile";
import {
  readComposerDraftSnapshot,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";

export const MAX_CLOUD_DRAFT_HEAD_READS = 8;

interface HeadRead {
  readonly identity: CloudChatIdentity;
  readonly ownerHostId: string;
  readonly signal: AbortSignal;
  readonly run: (isFocused: () => boolean) => Promise<void>;
}

// The desktop eight-job limit includes waits for a shared transport turn
// and time spent applying a draft. Keeping the rest of the inventory here
// lets a newly focused draft move ahead of deferred reads. The ingest hook
// releases the transport turn before apply so image recovery can use it.
const pending = new Set<HeadRead>();
let running = 0;
let scheduled = false;
let releaseFirstInput: (() => void) | null = null;

/** Let the restored editor receive its first input before bulk inventory. */
export function preferFirstRestoredDraftInput(): () => void {
  releaseFirstInput?.();
  const onInput = (event: Event): void => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-composer-editor]") !== null
    )
      release();
  };
  const release = (): void => {
    if (releaseFirstInput !== release) return;
    releaseFirstInput = null;
    clearTimeout(deadline);
    document.removeEventListener("beforeinput", onInput, true);
    scheduleHeadReads();
  };
  const deadline = setTimeout(release, 500);
  releaseFirstInput = release;
  document.addEventListener("beforeinput", onInput, true);
  return release;
}

export function queueCloudDraftHeadRead(
  read: HeadRead,
  background: boolean,
): void {
  if (!background && running < MAX_CLOUD_DRAFT_HEAD_READS) {
    startHeadRead(read);
    return;
  }
  pending.add(read);
  scheduleHeadReads();
}

function scheduleHeadReads(): void {
  if (scheduled || running >= MAX_CLOUD_DRAFT_HEAD_READS || pending.size === 0)
    return;
  scheduled = true;
  queueMicrotask(() => {
    startFocusedHeadReads();
    if (
      pending.size === 0 ||
      running >= MAX_CLOUD_DRAFT_HEAD_READS ||
      releaseFirstInput !== null
    ) {
      scheduled = false;
      return;
    }
    // Let the selected editor and the browser's input task run ahead of
    // background inventory. The idle deadline also serves windows with no
    // editor or interaction.
    if (typeof globalThis.requestIdleCallback === "function") {
      globalThis.requestIdleCallback(drainBackgroundHeadReads, {
        timeout: 500,
      });
    } else {
      setTimeout(drainBackgroundHeadReads, 0);
    }
  });
}

function startFocusedHeadReads(): void {
  const draft = readComposerDraftSnapshot(focusedChatTile() ?? undefined);
  for (const read of pending) {
    if (running >= MAX_CLOUD_DRAFT_HEAD_READS) break;
    if (read.signal.aborted) {
      pending.delete(read);
    } else if (matchesFocus(read, draft)) {
      startHeadRead(read);
    }
  }
}

function drainBackgroundHeadReads(): void {
  scheduled = false;
  startFocusedHeadReads();
  if (releaseFirstInput !== null) return;
  for (const read of pending) {
    if (running >= MAX_CLOUD_DRAFT_HEAD_READS) break;
    if (read.signal.aborted) pending.delete(read);
    else startHeadRead(read);
  }
}

function matchesFocus(read: HeadRead, draft: DraftState): boolean {
  return (
    draft.draftId === read.identity.chatId &&
    draft.ownerHostId === read.ownerHostId
  );
}

function startHeadRead(read: HeadRead): void {
  pending.delete(read);
  running += 1;
  const release = (): void => {
    running -= 1;
    scheduleHeadReads();
  };
  const isFocused = (): boolean =>
    matchesFocus(
      read,
      readComposerDraftSnapshot(focusedChatTile() ?? undefined),
    );
  void read.run(isFocused).then(release, release);
}
