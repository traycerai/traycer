/**
 * Shared admission for cloud-draft head reads and the later image transfers.
 *
 * One queue for every mount. A slot is held only while the admitted call is
 * in flight, never across a retry wait. Work that is no longer current is
 * dropped without starting. A foreground read (the draft a person is opening,
 * or an image they are waiting on) starts before queued background work.
 */

export const CLOUD_DRAFT_READ_ADMISSION_LIMIT = 4;

export type CloudDraftReadPriority = "background" | "foreground";

export interface CloudDraftTurnInput {
  readonly chatId: string;
  /** Row identity. Head displacement cancels other queued heads of this row. */
  readonly identityKey: string;
  /** Null for an image transfer, which is not tied to one head digest. */
  readonly headSha256: string | null;
  /** Null for a head read. Set for an image transfer so a waiting render can jump the queue. */
  readonly hash: string | null;
  readonly priority: CloudDraftReadPriority;
  /** Asked again immediately before a slot is taken. False cancels without starting. */
  readonly isCurrent: () => boolean;
}

/**
 * A slot. The caller awaits its own read and then calls `release`.
 * Releasing inside the read's own continuation keeps that continuation on
 * the read's promise, which is the turn a mount applies the result.
 */
export interface CloudDraftTurn {
  readonly status: "go";
  readonly release: () => void;
}

export type CloudDraftTurnOutcome =
  | CloudDraftTurn
  | { readonly status: "cancelled" };

interface AdmissionJob {
  readonly chatId: string;
  readonly identityKey: string;
  readonly headSha256: string | null;
  readonly hash: string | null;
  priority: CloudDraftReadPriority;
  readonly isCurrent: () => boolean;
  readonly resolve: (outcome: CloudDraftTurnOutcome) => void;
}

const queue: AdmissionJob[] = [];
const foregroundChatIds = new Set<string>();
const foregroundHashes = new Set<string>();
let inFlight = 0;
let epoch = 0;
let pumping = false;
let readActiveDraftId: () => string | null = () => null;

/** The open draft, read when a slot is taken. The coordinator installs the store read. */
export function setCloudDraftActiveDraftReader(
  read: () => string | null,
): void {
  readActiveDraftId = read;
}

export function promoteCloudDraftRead(chatId: string): void {
  foregroundChatIds.add(chatId);
}

export function promoteCloudDraftImageRead(hash: string): void {
  foregroundHashes.add(hash);
}

export function cloudDraftWorkPriority(input: {
  readonly chatId: string;
  readonly hash: string | null;
}): CloudDraftReadPriority {
  if (jobWouldBeForeground(input)) return "foreground";
  return "background";
}

function jobWouldBeForeground(input: {
  readonly chatId: string;
  readonly hash: string | null;
  readonly priority?: CloudDraftReadPriority;
}): boolean {
  if (input.priority === "foreground") return true;
  if (input.hash !== null && foregroundHashes.has(input.hash)) return true;
  if (input.chatId !== "" && foregroundChatIds.has(input.chatId)) return true;
  const active = readActiveDraftId();
  return active !== null && active === input.chatId;
}

/**
 * Take a slot without waiting when one is free and nobody queued is ahead.
 * `null` means the caller should {@link waitCloudDraftTurn}. A synchronous
 * take lets the read start on this turn; awaiting a resolved gate does not.
 */
export function claimCloudDraftTurn(
  input: CloudDraftTurnInput,
): CloudDraftTurnOutcome | null {
  if (!input.isCurrent()) return { status: "cancelled" };
  if (pumping) return null;
  if (inFlight >= CLOUD_DRAFT_READ_ADMISSION_LIMIT) return null;
  if (queue.length > 0) {
    const queuedForeground = queue.some((job) => jobWouldBeForeground(job));
    const mine = jobWouldBeForeground(input);
    if (queuedForeground || !mine) return null;
  }
  return holdSlot();
}

export function waitCloudDraftTurn(
  input: CloudDraftTurnInput,
): Promise<CloudDraftTurnOutcome> {
  return new Promise((resolve) => {
    const job: AdmissionJob = {
      chatId: input.chatId,
      identityKey: input.identityKey,
      headSha256: input.headSha256,
      hash: input.hash,
      priority: input.priority,
      isCurrent: input.isCurrent,
      resolve,
    };
    queue.push(job);
    pump();
  });
}

/** Drop queued reads of other heads of this row. In-flight calls are left to finish. */
export function cancelQueuedCloudDraftHeads(input: {
  readonly identityKey: string;
  readonly exceptHeadSha256: string | null;
}): void {
  const kept: AdmissionJob[] = [];
  for (const job of queue) {
    const displaced =
      job.identityKey === input.identityKey &&
      job.headSha256 !== null &&
      job.headSha256 !== input.exceptHeadSha256;
    if (displaced) job.resolve({ status: "cancelled" });
    else kept.push(job);
  }
  queue.length = 0;
  queue.push(...kept);
}

/**
 * The account scope ended. Queued reads are dropped, and reads still in
 * flight stop counting against the limit: they belong to the account that
 * left, their results are refused where they are applied, and the next
 * account's reads must not wait behind a call that never answers. A slot
 * held from before this point releases nothing.
 */
export function endCloudDraftReadScope(): void {
  epoch += 1;
  inFlight = 0;
  const queued = queue.splice(0);
  for (const job of queued) job.resolve({ status: "cancelled" });
}

export function resetCloudDraftReadAdmissionForTests(): void {
  endCloudDraftReadScope();
  foregroundChatIds.clear();
  foregroundHashes.clear();
}

function pump(): void {
  if (pumping) return;
  pumping = true;
  try {
    while (inFlight < CLOUD_DRAFT_READ_ADMISSION_LIMIT) {
      const job = takeNext();
      if (job === undefined) return;
      if (!job.isCurrent()) {
        job.resolve({ status: "cancelled" });
        continue;
      }
      begin(job);
    }
  } finally {
    pumping = false;
  }
}

function takeNext(): AdmissionJob | undefined {
  if (queue.length === 0) return undefined;
  const foregroundAt = queue.findIndex((job) => jobWouldBeForeground(job));
  const index = foregroundAt === -1 ? 0 : foregroundAt;
  const [job] = queue.splice(index, 1);
  // The open-draft reader is asked on every take. These sets only cover the
  // moment a person starts waiting, before that reader sees the draft, so
  // the preference does not accumulate for the life of the window.
  if (job.chatId !== "") foregroundChatIds.delete(job.chatId);
  if (job.hash !== null) foregroundHashes.delete(job.hash);
  return job;
}

function begin(job: AdmissionJob): void {
  job.resolve(holdSlot());
}

function holdSlot(): CloudDraftTurn {
  inFlight += 1;
  const epochAtStart = epoch;
  let released = false;
  return {
    status: "go",
    release: () => {
      if (released) return;
      released = true;
      if (epochAtStart !== epoch) return;
      inFlight -= 1;
      pump();
    },
  };
}
