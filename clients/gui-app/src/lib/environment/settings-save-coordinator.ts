// No host commits a setting: the app that made the edit applies its own hold.
// Nothing here logs, reports or throws what it remembers.
import {
  isCloudFailure,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  applyHeldChange,
  readHeldChangesForMatch,
  settingValueDigest,
  type HeldChangeForMatch,
} from "@traycer-clients/shared/environment/environment-review";
import type {
  EnvironmentProposal,
  EnvironmentProposalsResponse,
  SettingsProposalReceipt,
} from "@traycer/protocol/host/environment/settings-proposals";
import type {
  SettingsItemEdit,
  SettingsSaveMapping,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import { settingsSaveMemoryKey } from "@/lib/persist";
import {
  SETTINGS_SAVE_MEMORY_TTL_MS,
  settingsSaveMemoryRecord,
  useSettingsSaveMemoryStore,
  type SettingsSaveMemoryRecord,
} from "@/stores/settings/settings-save-memory-store";

const NOTHING_TO_REMEMBER: { readonly kind: "nothing_to_remember" } = {
  kind: "nothing_to_remember",
};
const ACCOUNT_CHANGED: { readonly kind: "account_changed" } = {
  kind: "account_changed",
};

/**
 * An apply authn refused for a reason other than {@link passingFailure} is
 * tried once more at the same hold revision, then left.
 */
const TRIES_PER_HOLD_REVISION = 2;

/**
 * An apply authn could not take just now spends no try: a short outage would
 * otherwise use both within the first follow-ups, and the hold would wait out
 * its TTL unapplied. That is no answer at all, a redirect (the desktop's
 * opaque status 0 among them), a 5xx, 408, 429, or a 401 a sign-in mends.
 */
function passingFailure(status: number | null): boolean {
  if (status === null) return true;
  const answer = { status, body: null };
  return (
    isCloudFailure(answer) || status === 401 || status === 408 || status === 429
  );
}

/** Another window may still have the save out; its answer comes within this time. */
const UNLISTED_GRACE_MS = 60_000;

// The host answers a save before it proposes it, and nothing tells the app when
// the proposal is made, so a host with a remembered save is read again: soon at
// first, then no more often than the longest wait, until the memory forgets the
// save (applied, decided, refused or past its TTL).
const FOLLOW_UP_FIRST_MS = 2_000;
const FOLLOW_UP_LONGEST_MS = 5 * 60_000;
const FOLLOW_UP_LONGEST_STEP = Math.ceil(
  Math.log2(FOLLOW_UP_LONGEST_MS / FOLLOW_UP_FIRST_MS),
);

/** The `schedule` port on the window's own timers. */
export function scheduleFollowUp(run: () => void, delayMs: number): () => void {
  const timer = window.setTimeout(run, delayMs);
  return () => window.clearTimeout(timer);
}

export interface SettingsSaveContext {
  /** Read before the preparation's first await. */
  readonly accountId: string;
  readonly environmentId: string;
  readonly hostId: string;
  readonly sharingGeneration: number;
  readonly expectedLiveRevision: number | null;
}

/** A save from an editor that could not read the configuration from the service. */
export interface SettingsSaveUnreadContext {
  /** Read before the preparation's first await. */
  readonly accountId: string;
  readonly environmentId: string;
  readonly hostId: string;
  /** The revision of the copy the computer held when the editor opened; null when it held none. */
  readonly shownRevision: number | null;
}

export interface SettingsSaveCoordinatorPorts {
  readonly accountId: () => string | null;
  readonly cloud: () => EnvironmentCloud | null;
  /** Never opens or dials a connection: a remote host only through a borrowed ready session. */
  readonly readProposals: (
    hostId: string,
  ) => Promise<EnvironmentProposalsResponse | null>;
  readonly now: () => number;
  /** Runs `run` once after `delayMs`; the returned function cancels it. */
  readonly schedule: (run: () => void, delayMs: number) => () => void;
}

export interface SettingsSaveTicket {
  readonly id: string;
}

export type SettingsSaveBeginning =
  | { readonly kind: "remembered"; readonly ticket: SettingsSaveTicket }
  | { readonly kind: "nothing_to_remember" }
  | { readonly kind: "account_changed" };

export type SettingsSaveUnreadBeginning =
  | {
      readonly kind: "remembered_when_answered";
      /** The id the save is sent under. */
      readonly proposalId: string;
      /** Once the computer answers: its receipt for this save, read then and never later, may remember it. */
      readonly answered: () => Promise<void>;
    }
  | { readonly kind: "nothing_to_remember" }
  | { readonly kind: "account_changed" };

export interface SettingsSaveCoordinator {
  /** A preparation that reads a different answer after any await is for an account no longer here. */
  readonly account: () => string | null;
  /** `applied` is called once, only if this window's apply of the save's own hold writes it. */
  readonly begin: (
    mapping: SettingsSaveMapping,
    context: SettingsSaveContext,
    applied: () => void,
  ) => Promise<SettingsSaveBeginning>;
  /**
   * As `begin`, for an editor whose reads of the service failed when it
   * opened: nothing is remembered until the computer answers.
   */
  readonly beginUnread: (
    mapping: SettingsSaveMapping,
    context: SettingsSaveUnreadContext,
    applied: () => void,
  ) => Promise<SettingsSaveUnreadBeginning>;
  /** A proposed save's host is reconciled through `environment.proposals`; no save answer carries it. */
  readonly settle: (
    ticket: SettingsSaveTicket,
    hostAnswered: boolean,
  ) => Promise<void>;
  /** One at a time per host; a call while one runs waits for it. */
  readonly reconcile: (hostId: string) => Promise<void>;
  /** Cancels every follow-up read, including one a run still out would arm; a later call arms them again. */
  readonly stop: () => void;
}

function receiptMatches(
  record: SettingsSaveMemoryRecord,
  receipt: SettingsProposalReceipt,
): boolean {
  return (
    receipt.environmentId === record.environmentId &&
    receipt.hostId === record.hostId &&
    receipt.sharingGeneration === record.sharingGeneration &&
    receipt.kind === record.kind &&
    receipt.key === record.key &&
    receipt.os === record.os &&
    receipt.operation === record.operation
  );
}

/** Only the hold proposed under the id its own save was sent under, which no later proposal reuses. */
function holdMatches(
  record: SettingsSaveMemoryRecord,
  hold: HeldChangeForMatch,
): boolean {
  return (
    hold.proposalIds.includes(record.editId) &&
    hold.hostId === record.hostId &&
    hold.sharingGeneration === record.sharingGeneration &&
    hold.kind === record.kind &&
    hold.key === record.key &&
    hold.os === record.os &&
    hold.op === record.operation &&
    hold.valueDigest === record.valueDigest
  );
}

/**
 * The receipt of the save sent under `proposalId` gives its base: the copy the
 * computer saved over, no newer than the copy the editor was shown.
 */
function receiptBase(
  listed: EnvironmentProposal,
  edit: SettingsItemEdit,
  context: SettingsSaveUnreadContext,
): EnvironmentProposal | null {
  const receipt = listed.proposal;
  const delivered = listed.deliveredRevision;
  const shown = context.shownRevision;
  const sameItem =
    receipt.state !== "refused" &&
    receipt.environmentId === context.environmentId &&
    receipt.hostId === context.hostId &&
    receipt.kind === edit.kind &&
    receipt.key === edit.key &&
    receipt.operation === edit.operation &&
    // The edit leaves a per-OS item's OS to its receipt.
    (edit.os === null) === (receipt.os === null);
  const shownOrOlder =
    delivered === null || (shown !== null && delivered <= shown);
  return sameItem && shownOrOlder ? listed : null;
}

/** A save sent before anything was remembered for it. */
interface UnreadSave {
  readonly edit: SettingsItemEdit;
  readonly valueDigest: string | null;
  readonly context: SettingsSaveUnreadContext;
  readonly proposalId: string;
  readonly begun: number;
  readonly applied: () => void;
}

function isCurrent(id: string): boolean {
  return Object.hasOwn(useSettingsSaveMemoryStore.getState().records, id);
}

function inFlight(id: string): boolean {
  return Object.hasOwn(useSettingsSaveMemoryStore.getState().inFlight, id);
}

interface RememberedSave {
  readonly id: string;
  readonly record: SettingsSaveMemoryRecord;
}

/**
 * One run's applies: its sign-in, whether it may still act, and what a
 * remembered save with no matching hold becomes.
 */
interface HeldRun {
  readonly cloud: EnvironmentCloud;
  readonly mayAct: () => boolean;
  readonly unheld: "stays" | "decided";
}

function byEnvironment(
  mine: ReadonlyArray<readonly [string, SettingsSaveMemoryRecord]>,
): ReadonlyMap<string, readonly RememberedSave[]> {
  const saves = new Map<string, RememberedSave[]>();
  for (const [id, record] of mine) {
    const list = saves.get(record.environmentId) ?? [];
    list.push({ id, record });
    saves.set(record.environmentId, list);
  }
  return saves;
}

function sortByReceipt(
  mine: ReadonlyArray<readonly [string, SettingsSaveMemoryRecord]>,
  proposals: EnvironmentProposalsResponse,
  now: number,
  outAtRead: ReadonlySet<string>,
): {
  readonly forget: readonly RememberedSave[];
  readonly proposed: ReadonlyMap<string, readonly RememberedSave[]>;
} {
  const forget: RememberedSave[] = [];
  const proposed = new Map<string, RememberedSave[]>();
  for (const [id, record] of mine) {
    const receipt = proposals.proposals.find((row) =>
      receiptMatches(record, row.proposal),
    )?.proposal;
    if (receipt === undefined) {
      // A save still out, here or in another window, may not have reached
      // the host's list yet; one out when the read began may have been
      // answered after the host listed its proposals.
      if (!outAtRead.has(id) && now - record.writtenAt > UNLISTED_GRACE_MS) {
        forget.push({ id, record });
      }
    } else if (receipt.state === "refused") {
      forget.push({ id, record });
    } else if (receipt.state === "proposed") {
      const list = proposed.get(record.environmentId) ?? [];
      list.push({ id, record });
      proposed.set(record.environmentId, list);
    }
  }
  return { forget, proposed };
}

export function createSettingsSaveCoordinator(
  ports: SettingsSaveCoordinatorPorts,
): SettingsSaveCoordinator {
  const running = new Map<string, Promise<void>>();
  const appliedListeners = new Map<string, () => void>();
  const store = () => useSettingsSaveMemoryStore.getState();

  const forget = (id: string): void => {
    store().forget(id);
    appliedListeners.delete(id);
  };

  const dropUnremembered = (): void => {
    for (const id of appliedListeners.keys()) {
      if (!isCurrent(id)) appliedListeners.delete(id);
    }
  };

  const expired = (record: SettingsSaveMemoryRecord): boolean =>
    ports.now() - record.writtenAt > SETTINGS_SAVE_MEMORY_TTL_MS;

  const forgetExpired = (): void => {
    for (const [id, record] of Object.entries(store().records)) {
      if (expired(record)) forget(id);
    }
  };

  const applyHold = async (
    cloud: EnvironmentCloud,
    id: string,
    record: SettingsSaveMemoryRecord,
    holds: readonly HeldChangeForMatch[],
  ): Promise<"applied" | "stays" | "decided" | "unheld"> => {
    const hold = holds.find((candidate) => holdMatches(record, candidate));
    if (hold === undefined) return "unheld";
    if (
      record.unanswered?.revision === hold.revision &&
      record.unanswered.tries >= TRIES_PER_HOLD_REVISION
    ) {
      return "stays";
    }
    const answered: { status: number | null } = { status: null };
    const watched: EnvironmentCloud = {
      ...cloud,
      transport: async (request) => {
        const answer = await cloud.transport(request);
        answered.status = answer.status;
        return answer;
      },
    };
    try {
      const { outcome } = await applyHeldChange(watched, record.environmentId, {
        heldId: hold.heldId,
        revision: hold.revision,
        expectedLiveRevision: record.expectedLiveRevision,
      });
      // A conflict, gone or forbidden decides this hold for this save too.
      return outcome === "applied" ? "applied" : "decided";
    } catch {
      if (!passingFailure(answered.status)) {
        store().noteUnanswered(id, hold.revision);
      }
      return "stays";
    }
  };

  /** The signed-in account, while the memory installed is that account's. */
  const memoryAccount = (): string | null => {
    const signedIn = ports.accountId();
    return signedIn !== null &&
      useSettingsSaveMemoryStore.persist.getOptions().name ===
        settingsSaveMemoryKey(signedIn)
      ? signedIn
      : null;
  };

  const reconcileOnce = async (
    hostId: string,
    current: () => boolean,
  ): Promise<void> => {
    // Until the memory is the signed-in account's, its records are another
    // account's, and they wait for that account.
    const account = memoryAccount();
    if (account === null) return;
    // Once the run's sign-in ends, the run stops even where the account is the
    // same; a follow-up also stops once `stop()` has run since it was armed.
    const cloud = ports.cloud();
    const mayAct = (): boolean =>
      current() &&
      memoryAccount() === account &&
      (cloud === null || cloud.onOriginSignIn());
    forgetExpired();
    dropUnremembered();
    const mine = Object.entries(store().records).filter(
      ([, record]) => record.hostId === hostId,
    );
    if (mine.length === 0) return;

    const outAtRead = new Set(mine.map(([id]) => id).filter(inFlight));
    let proposals: EnvironmentProposalsResponse | null;
    try {
      proposals = await ports.readProposals(hostId);
    } catch {
      proposals = null;
    }
    if (!mayAct()) return;
    // The computer cannot be read from here: a save is matched against authn's
    // holds alone, and one not held yet waits for a later read.
    if (proposals === null) {
      if (cloud === null) return;
      const run: HeldRun = { cloud, mayAct, unheld: "stays" };
      for (const [environmentId, saves] of byEnvironment(mine)) {
        if (!(await applyHeld(run, environmentId, saves))) return;
      }
      return;
    }

    // A later save of the same item may have replaced a record since the reads; then
    // neither its apply nor its forgetting is this run's.
    const sorted = sortByReceipt(mine, proposals, ports.now(), outAtRead);
    for (const { id } of sorted.forget) {
      forget(id);
    }
    if (sorted.proposed.size === 0 || cloud === null) return;

    // Proposed and not held: applied by another window, or decided.
    const run: HeldRun = { cloud, mayAct, unheld: "decided" };
    for (const [environmentId, saves] of sorted.proposed) {
      if (!(await applyHeld(run, environmentId, saves))) return;
    }
  };

  const applyHeld = async (
    { cloud, mayAct, unheld }: HeldRun,
    environmentId: string,
    saves: readonly RememberedSave[],
  ): Promise<boolean> => {
    let holds: readonly HeldChangeForMatch[];
    try {
      holds = await readHeldChangesForMatch(cloud, environmentId);
    } catch {
      return true;
    }
    for (const { id } of saves) {
      if (!mayAct()) return false;
      // Read after the waits: another coordinator may have spent a try since.
      const record = settingsSaveMemoryRecord(store().records, id);
      if (record === null) continue;
      // The reads may have outlasted the save's TTL.
      if (expired(record)) {
        forget(id);
        continue;
      }
      const answered = await applyHold(cloud, id, record, holds);
      const result = answered === "unheld" ? unheld : answered;
      if (!mayAct()) return false;
      if (result === "applied") appliedListeners.get(id)?.();
      if (result !== "stays") forget(id);
    }
    return true;
  };

  const followUps = new Map<
    string,
    { readonly dueAt: number; readonly cancel: () => void }
  >();
  let generation = 0;
  /** A save begun before a stop arms nothing when it settles after it. */
  const begunIn = new Map<string, number>();

  const awaitsHold = (hostId: string): boolean =>
    Object.values(store().records).some((record) => record.hostId === hostId);

  // A later arm never pushes out a sooner one: a new save's short wait stands
  // against an older run's long one, whichever of them arms last.
  const armFollowUp = (hostId: string, step: number, armedIn: number): void => {
    // Another account's records wait for that account: its sign-in reconciles them.
    if (generation !== armedIn || memoryAccount() === null) return;
    const armed = followUps.get(hostId);
    if (!awaitsHold(hostId)) {
      armed?.cancel();
      followUps.delete(hostId);
      return;
    }
    const delay = Math.min(
      FOLLOW_UP_FIRST_MS * 2 ** step,
      FOLLOW_UP_LONGEST_MS,
    );
    const dueAt = ports.now() + delay;
    if (armed !== undefined && armed.dueAt <= dueAt) return;
    armed?.cancel();
    const cancel = ports.schedule(() => {
      followUps.delete(hostId);
      void run(
        hostId,
        Math.min(step + 1, FOLLOW_UP_LONGEST_STEP),
        armedIn,
        true,
      );
    }, delay);
    followUps.set(hostId, { dueAt, cancel });
  };

  const run = (
    hostId: string,
    nextStep: number,
    armedIn: number,
    followUp: boolean,
  ): Promise<void> => {
    const previous = running.get(hostId) ?? Promise.resolve();
    // A failed run reaches no error report: what it remembers stays private,
    // and the records it did not settle wait for the next run. A follow-up
    // that waited here past a stop, or reaches one while it runs, acts on nothing.
    const current = followUp ? () => generation === armedIn : () => true;
    const next = previous
      .then(() => (current() ? reconcileOnce(hostId, current) : undefined))
      .catch(() => undefined)
      .then(() => armFollowUp(hostId, nextStep, armedIn));
    running.set(hostId, next);
    void next.finally(() => {
      if (running.get(hostId) === next) running.delete(hostId);
    });
    return next;
  };

  const reconcile = (hostId: string): Promise<void> =>
    run(hostId, 0, generation, false);

  const stop = (): void => {
    generation += 1;
    for (const { cancel } of followUps.values()) cancel();
    followUps.clear();
  };

  const begin = async (
    mapping: SettingsSaveMapping,
    context: SettingsSaveContext,
    applied: () => void,
  ): Promise<SettingsSaveBeginning> => {
    if (memoryAccount() !== context.accountId) return ACCOUNT_CHANGED;
    if (mapping.kind !== "proposal") return NOTHING_TO_REMEMBER;
    // A stop during the digest's await retires this save's follow-ups too.
    const begun = generation;
    const { edit } = mapping;
    const valueDigest =
      edit.operation === "put" ? await settingValueDigest(edit.value) : null;
    // The memory may be another account's by now: an edit is remembered only
    // in the memory of the account it was made for.
    if (memoryAccount() !== context.accountId) return ACCOUNT_CHANGED;
    const id = store().remember({
      editId: crypto.randomUUID(),
      environmentId: context.environmentId,
      hostId: context.hostId,
      sharingGeneration: context.sharingGeneration,
      kind: edit.kind,
      key: edit.key,
      os: edit.os,
      operation: edit.operation,
      valueDigest,
      expectedLiveRevision: context.expectedLiveRevision,
      writtenAt: ports.now(),
      unanswered: null,
    });
    store().markSent(id);
    dropUnremembered();
    appliedListeners.set(id, applied);
    begunIn.set(id, begun);
    return { kind: "remembered", ticket: { id } };
  };

  const rememberFromReceipt = async (sent: UnreadSave): Promise<void> => {
    const { edit, context } = sent;
    if (memoryAccount() !== context.accountId) return;
    let proposals: EnvironmentProposalsResponse | null;
    try {
      proposals = await ports.readProposals(context.hostId);
    } catch {
      return;
    }
    if (proposals === null || memoryAccount() !== context.accountId) return;
    const listed = proposals.proposals.find(
      (row) => row.proposal.proposalId === sent.proposalId,
    );
    const base =
      listed === undefined ? null : receiptBase(listed, edit, context);
    if (base === null) return;
    // Every base field from this one receipt: none from the service.
    const id = store().remember({
      editId: sent.proposalId,
      environmentId: context.environmentId,
      hostId: context.hostId,
      sharingGeneration: base.proposal.sharingGeneration,
      kind: edit.kind,
      key: edit.key,
      os: base.proposal.os,
      operation: edit.operation,
      valueDigest: sent.valueDigest,
      expectedLiveRevision: base.deliveredRevision,
      writtenAt: ports.now(),
      unanswered: null,
    });
    dropUnremembered();
    appliedListeners.set(id, sent.applied);
    await run(context.hostId, 0, sent.begun, false);
  };

  const beginUnread = async (
    mapping: SettingsSaveMapping,
    context: SettingsSaveUnreadContext,
    applied: () => void,
  ): Promise<SettingsSaveUnreadBeginning> => {
    if (memoryAccount() !== context.accountId) return ACCOUNT_CHANGED;
    if (mapping.kind !== "proposal") return NOTHING_TO_REMEMBER;
    const begun = generation;
    const { edit } = mapping;
    const valueDigest =
      edit.operation === "put" ? await settingValueDigest(edit.value) : null;
    if (memoryAccount() !== context.accountId) return ACCOUNT_CHANGED;
    const sent: UnreadSave = {
      edit,
      valueDigest,
      context,
      proposalId: crypto.randomUUID(),
      begun,
      applied,
    };
    return {
      kind: "remembered_when_answered",
      proposalId: sent.proposalId,
      answered: () => rememberFromReceipt(sent),
    };
  };

  const settle = async (
    ticket: SettingsSaveTicket,
    hostAnswered: boolean,
  ): Promise<void> => {
    store().markAnswered(ticket.id);
    const armedIn = begunIn.get(ticket.id) ?? null;
    begunIn.delete(ticket.id);
    const record = settingsSaveMemoryRecord(store().records, ticket.id);
    if (record === null || armedIn === null) return;
    // An unanswered save may still reach the host, so it is read for later
    // rather than now.
    if (!hostAnswered) {
      armFollowUp(record.hostId, 0, armedIn);
      return;
    }
    await run(record.hostId, 0, armedIn, false);
  };

  return {
    account: memoryAccount,
    begin,
    beginUnread,
    settle,
    reconcile,
    stop,
  };
}
