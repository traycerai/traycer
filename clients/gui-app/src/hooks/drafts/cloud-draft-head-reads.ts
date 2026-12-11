import { focusedChatTile } from "@/lib/composer/focused-chat-tile";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";

export const MAX_CLOUD_DRAFT_HEAD_READS = 8;

interface HeadRead {
  readonly identity: CloudChatIdentity;
  readonly signal: AbortSignal;
  readonly run: () => Promise<void>;
}

// The directory can be mounted on several hosts in one window. Apply one
// bound through both the read and its draft apply, including retries.
const pending = new Set<HeadRead>();
let running = 0;
let scheduled = false;
let releaseFirstInput: (() => void) | null = null;

/** Give the first restored-editor input a turn before bulk inventory. */
export function preferFirstRestoredDraftInput(): () => void {
  releaseFirstInput?.();
  const release = (): void => {
    if (releaseFirstInput !== release) return;
    releaseFirstInput = null;
    clearTimeout(deadline);
    document.removeEventListener("beforeinput", release, true);
    scheduleHeadReads();
  };
  // Inventory also serves people who open a task to read it.
  const deadline = setTimeout(release, 500);
  releaseFirstInput = release;
  document.addEventListener("beforeinput", release, {
    capture: true,
    once: true,
  });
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
    const focused = focusedChatTile();
    for (const read of pending) {
      if (running >= MAX_CLOUD_DRAFT_HEAD_READS) break;
      if (read.signal.aborted) {
        pending.delete(read);
      } else if (
        focused?.epicId === read.identity.taskId &&
        focused.chatId === read.identity.chatId
      ) {
        startHeadRead(read);
      }
    }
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

function drainBackgroundHeadReads(): void {
  scheduled = false;
  if (releaseFirstInput !== null) return;
  for (const read of pending) {
    if (running >= MAX_CLOUD_DRAFT_HEAD_READS) break;
    if (read.signal.aborted) pending.delete(read);
    else startHeadRead(read);
  }
}

function startHeadRead(read: HeadRead): void {
  pending.delete(read);
  running += 1;
  const release = (): void => {
    running -= 1;
    scheduleHeadReads();
  };
  void read.run().then(release, release);
}
