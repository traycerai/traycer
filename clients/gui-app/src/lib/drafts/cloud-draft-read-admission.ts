/**
 * Shared admission for cloud-draft head reads and the later image transfers.
 *
 * One queue for every mount. A slot is held only while the admitted call is
 * in flight, never across a retry wait. Work that is no longer current is
 * dropped without starting. A foreground read (the draft a person is opening,
 * or an image they are waiting on) starts before queued background work.
 */

export const CLOUD_DRAFT_READ_ADMISSION_LIMIT = 4;

export interface CloudDraftTurnInput {
  /** The draft head eligible for landing focus. Image flights use live waiters. */
  readonly chatId: string | null;
  /** Row identity. Head displacement cancels other queued heads of this row. */
  readonly identityKey: string;
  /** Null for an image transfer, which is not tied to one head digest. */
  readonly headSha256: string | null;
  /** Current composer focus or image waiters, read when choosing the next job. */
  readonly isFocused: (() => boolean) | undefined;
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

interface AdmissionJob extends CloudDraftTurnInput {
  readonly resolve: (outcome: CloudDraftTurnOutcome) => void;
}

const queue: AdmissionJob[] = [];
let inFlight = 0;
let scope = new AbortController();
let pumping = false;
let readActiveDraftId: () => string | null = () => null;

/** The open draft, read when a slot is taken. The coordinator installs the store read. */
export function setCloudDraftActiveDraftReader(
  read: () => string | null,
): void {
  readActiveDraftId = read;
}

export function cloudDraftReadScopeSignal(): AbortSignal {
  return scope.signal;
}

function jobWouldBeForeground(
  input: CloudDraftTurnInput,
  activeDraftId: string | null,
): boolean {
  return (
    (input.chatId !== null && activeDraftId === input.chatId) ||
    (input.isFocused?.() ?? false)
  );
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
    const activeDraftId = readActiveDraftId();
    if (
      !jobWouldBeForeground(input, activeDraftId) ||
      queue.some((job) => jobWouldBeForeground(job, activeDraftId))
    ) {
      return null;
    }
  }
  return holdSlot();
}

export function waitCloudDraftTurn(
  input: CloudDraftTurnInput,
): Promise<CloudDraftTurnOutcome> {
  return new Promise((resolve) => {
    queue.push({ ...input, resolve });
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
  const ended = scope;
  scope = new AbortController();
  inFlight = 0;
  const queued = queue.splice(0);
  for (const job of queued) job.resolve({ status: "cancelled" });
  ended.abort();
}

export function resetCloudDraftReadAdmissionForTests(): void {
  endCloudDraftReadScope();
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
      job.resolve(holdSlot());
    }
  } finally {
    pumping = false;
  }
}

function takeNext(): AdmissionJob | undefined {
  if (queue.length === 0) return undefined;
  const activeDraftId = readActiveDraftId();
  const foregroundAt = queue.findIndex((job) =>
    jobWouldBeForeground(job, activeDraftId),
  );
  const index = foregroundAt === -1 ? 0 : foregroundAt;
  const [job] = queue.splice(index, 1);
  return job;
}

function holdSlot(): CloudDraftTurn {
  inFlight += 1;
  const signal = scope.signal;
  let released = false;
  return {
    status: "go",
    release: () => {
      if (released) return;
      released = true;
      if (signal.aborted) return;
      inFlight -= 1;
      pump();
    },
  };
}
