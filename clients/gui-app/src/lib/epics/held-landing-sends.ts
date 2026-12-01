/**
 * A landing Send whose `epic.create` has no answer: settled once, at its
 * deadline, as 1.5.x does ("Keep 1.5.x: give up after 90 s").
 *
 * The record of a held send lives with its initial-chat handoff, which the
 * desktop keeps in main (`undelivered-sends.json`), so every window and a
 * relaunch see the same one. The deadline is the handoff's `createdAt` plus
 * {@link HELD_LANDING_SEND_DEADLINE_MS}, so a reload or a sign-in never
 * restarts it. At the deadline the create in flight is cancelled. If the
 * account that sent it is signed in, the host is asked whether the epic
 * exists; if it does, the send is delivered and its draft goes from every
 * window. Otherwise, or under any other account, or none, the send is failed
 * for good and its draft is the person's again. Nothing here sends the
 * create a second time.
 *
 * One window settles a send, under a Web Lock named for its epic. The window
 * that pressed Send holds it while its own create is in flight, until the
 * deadline at the latest; the lock passes on when that window lets go,
 * closes or crashes. A settlement is decided on main's own copy of the send,
 * read again once the host answered, and its effects follow only once main
 * took it: a Clear or another window may have settled the send meanwhile.
 */
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { probeEpicExistence } from "@/lib/epics/epic-existence-poll";
import {
  markEpicCreatedThisSession,
  unmarkEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  heldLandingCreate,
  landingDraftFingerprint,
  readLiveInitialChatHandoffs,
  selectHeldLandingSendForDraft,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
  type InitialChatHandoffScope,
  type LandingCreateHold,
} from "@/stores/epics/initial-chat-handoff-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

/** From Send to the look that settles a held send. */
export const HELD_LANDING_SEND_DEADLINE_MS = 90_000;

/** Between reads of main that it could not answer. */
const UNREAD_RETRY_MS = 5_000;

/** What settling a held send needs of its host: a look at the epic. */
export interface HeldLandingSendClient {
  readonly request: HostRequester<HostRpcRegistry>["request"];
}

export interface HeldLandingSendsDeps {
  /** The host's client, or `null` while this window has none for it. */
  readonly clientFor: (hostId: string) => HeldLandingSendClient | null;
}

const CREATE_FAILED = "Couldn't create the epic.";

function landingSendLockName(epicId: string): string {
  return `traycer:landing-send:${epicId}`;
}

function landingDraftLockName(draftId: string): string {
  return `traycer:landing-draft:${draftId}`;
}

/** This window's creates in flight, each cancelled at its send's deadline. */
const deadlines = new Map<string, AbortController>();

/** The signal that cancels this window's create of `epicId` at its deadline. */
export function landingSendDeadlineSignal(
  epicId: string,
): AbortSignal | undefined {
  return deadlines.get(epicId)?.signal;
}

/** The pressing window's hold on its send. */
export interface LandingSendHold {
  /** Lets the hold go early; the deadline lets it go at the latest. */
  readonly release: () => void;
  /**
   * Aborted at the deadline. The create is cancelled then, and from then on
   * the send is the deadline's to settle, not this window's.
   */
  readonly deadline: AbortSignal;
}

/**
 * The window that pressed Send holds the send while its own create is in
 * flight: its lock, so no other window settles the send meanwhile, and the
 * deadline that cancels the create and lets the lock go.
 */
export function holdLandingSend(
  epicId: string,
  sentAt: number,
): LandingSendHold {
  const controller = new AbortController();
  deadlines.set(epicId, controller);
  let unlock = (): void => undefined;
  const locks = webLocks();
  if (locks !== null) {
    const held = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    void locks
      .request(landingSendLockName(epicId), () => held)
      .catch(() => {
        // An unavailable lock service leaves the deadline to each window.
      });
  }
  const timer = setTimeout(
    () => {
      controller.abort();
      unlock();
    },
    Math.max(0, sentAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now()),
  );
  return {
    release: () => {
      clearTimeout(timer);
      if (deadlines.get(epicId) === controller) deadlines.delete(epicId);
      unlock();
    },
    deadline: controller.signal,
  };
}

/**
 * Whether a Send of a landing draft may go: `held` while another Send of it
 * is held, `unchecked` when that could not be read.
 */
export type LandingDraftAdmission = "admitted" | "held" | "unchecked";

/**
 * Let one Send of a landing draft through, across windows: under the
 * draft's lock, read the handoffs from main, and run `send` only when no
 * Send of this draft is held there. `send` registers its hold before it
 * returns, so the next window to take the lock finds it, though that window
 * has not heard of it yet. A Send whose check could not be read is not let
 * through.
 */
export async function admitLandingDraftSend(
  draftId: string,
  send: () => void,
): Promise<LandingDraftAdmission> {
  let admission: LandingDraftAdmission = "unchecked";
  await withLock(
    landingDraftLockName(draftId),
    new AbortController().signal,
    async () => {
      const live = await readLiveInitialChatHandoffs();
      if (live === null) return;
      if (selectHeldLandingSendForDraft({ handoffs: live }, draftId) !== null) {
        admission = "held";
        // This window shows the Send it had not heard of.
        void useInitialChatHandoffStore.persist.rehydrate();
        return;
      }
      admission = "admitted";
      send();
    },
  );
  return admission;
}

/** Handoffs this window placed itself; its own answer opened their tab. */
const placedHere = new Set<string>();

/**
 * The window that pressed Send placed the epic from the create's own answer:
 * no window opens it a second time.
 */
export function markLandingSendPlacedHere(
  scope: InitialChatHandoffScope,
): void {
  placedHere.add(handoffIdentity(scope));
}

/**
 * Settle this window's share of the held sends until the returned stop is
 * called: each one at its deadline, whichever account sent it, and a landed
 * send's draft in this window whenever this window has it.
 */
export function startHeldLandingSends(deps: HeldLandingSendsDeps): () => void {
  const settling = new Map<string, AbortController>();
  let stopped = false;

  const reconcile = (): void => {
    if (stopped) return;
    const handoffs = useInitialChatHandoffStore.getState().handoffs;
    for (const [key, controller] of settling) {
      const handoff = Object.hasOwn(handoffs, key) ? handoffs[key] : null;
      if (handoff === null || heldLandingCreate(handoff) === null) {
        controller.abort();
      }
    }
    for (const handoff of Object.values(handoffs)) {
      if (heldLandingCreate(handoff) === null) {
        // Against the drafts this window has now, which may load after the
        // send landed.
        const landing = handoff.landing;
        if (landing !== undefined && landing.landedAt !== null) {
          settleLandedDraft(handoff, landing);
        }
        continue;
      }
      if (settling.has(handoff.key)) continue;
      settleAtDeadline(handoff);
    }
  };

  const settleAtDeadline = (handoff: InitialChatHandoff): void => {
    const { key, epicId } = handoff;
    const controller = new AbortController();
    const { signal } = controller;
    settling.set(key, controller);
    void (async () => {
      let wait = Math.max(
        0,
        handoff.createdAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now(),
      );
      for (;;) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, wait);
          if (signal.aborted) done();
          else signal.addEventListener("abort", done, { once: true });
        });
        if (signal.aborted) return;
        const outcome = await withLock(
          landingSendLockName(epicId),
          signal,
          () => settleHeldLandingSend(handoff, deps, signal),
        );
        if (outcome !== "unread") return;
        // Main could not be read: look again shortly.
        wait = UNREAD_RETRY_MS;
      }
    })()
      .catch(() => {
        // Aborted while waiting: the record changed, and the reconcile that
        // follows decides afresh.
      })
      .finally(() => {
        if (settling.get(key) === controller) settling.delete(key);
        schedule();
      });
  };

  // After the change that woke it, never inside it: a store change is seen
  // before its write reaches main, and a settle's first act is to read main.
  let scheduled = false;
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      reconcile();
    });
  };
  const stops = [
    useInitialChatHandoffStore.subscribe(schedule),
    useLandingDraftStore.subscribe(schedule),
  ];
  reconcile();
  return () => {
    stopped = true;
    for (const stop of stops) stop();
    for (const controller of settling.values()) controller.abort();
    settling.clear();
  };
}

/** `unread`: main could not be read, and nothing was decided. */
type SettleOutcome = "settled" | "not-held" | "unread";

/**
 * The deadline's settlement. Only the account that sent it may ask the host
 * about its epic; an epic the host has is delivered. Anything else, and
 * every send of an account not signed in here, fails for good. Its effects
 * follow only once main's copy shows it: a Clear or another window that
 * settled the send while the host was asked leaves nothing to apply.
 */
async function settleHeldLandingSend(
  handoff: InitialChatHandoff,
  deps: HeldLandingSendsDeps,
  signal: AbortSignal,
): Promise<SettleOutcome> {
  const before = await liveHeld(handoff);
  if (before !== "held") return before;
  const hostId = handoff.hostId;
  const ownAccount =
    handoff.userId !== null && handoff.userId === signedInUserId();
  const client = hostId === null || !ownAccount ? null : deps.clientFor(hostId);
  const reading =
    client === null
      ? "unknown"
      : await probeEpicExistence(client, handoff.epicId);
  if (signal.aborted) return "not-held";
  const store = useInitialChatHandoffStore.getState();
  const scope = scopeOf(handoff);
  if (hostId !== null && reading === "exists") {
    const landed = await accepted(
      () => store.markLanded(scope, Date.now()),
      handoff,
      isLanded,
    );
    if (!landed) return "not-held";
    markEpicCreatedThisSession(handoff.epicId, hostId);
    openedHere.add(handoffIdentity(handoff));
    return "settled";
  }
  const failed = await accepted(
    () => store.markFailed(scope, CREATE_FAILED),
    handoff,
    isFailed,
  );
  if (!failed) return "not-held";
  handBack(handoff, ownAccount);
  return "settled";
}

/** Whether main's copy is still this very Send, held. */
async function liveHeld(
  handoff: InitialChatHandoff,
): Promise<"held" | "not-held" | "unread"> {
  const live = await readLiveInitialChatHandoffs();
  if (live === null) return "unread";
  const current = Object.hasOwn(live, handoff.key) ? live[handoff.key] : null;
  return current !== null &&
    sameSend(current, handoff) &&
    heldLandingCreate(current) !== null
    ? "held"
    : "not-held";
}

/** Apply `write`, and answer whether main's copy now shows it. */
async function accepted(
  write: () => unknown,
  handoff: InitialChatHandoff,
  shows: (current: InitialChatHandoff) => boolean,
): Promise<boolean> {
  try {
    write();
  } catch {
    return false;
  }
  const live = await readLiveInitialChatHandoffs();
  const current =
    live !== null && Object.hasOwn(live, handoff.key)
      ? live[handoff.key]
      : null;
  return current !== null && sameSend(current, handoff) && shows(current);
}

function isLanded(handoff: InitialChatHandoff): boolean {
  return (handoff.landing?.landedAt ?? null) !== null;
}

function isFailed(handoff: InitialChatHandoff): boolean {
  return handoff.status === "failed";
}

/** The same registration: a key can be registered again. */
function sameSend(
  left: InitialChatHandoff,
  right: InitialChatHandoff,
): boolean {
  return (
    left.clientActionId === right.clientActionId &&
    left.createdAt === right.createdAt
  );
}

/** Landed sends this window found: it opens their epic if no tab can. */
const openedHere = new Set<string>();

/**
 * The send is over: nothing delivers it later, and its draft can be sent
 * again. Where its draft has gone, its text comes back as a new one, but
 * only to the account that sent it.
 */
function handBack(handoff: InitialChatHandoff, ownAccount: boolean): void {
  const draftId = handoff.landing?.draftId ?? null;
  unmarkEpicCreatedThisSession(handoff.epicId);
  useEpicCanvasStore.getState().clearEpicTitlePending(handoff.epicId);
  if (handoff.chatId !== null) {
    useEpicCanvasStore.getState().clearChatTitlePending(handoff.chatId);
  }
  const drafts = useLandingDraftStore.getState();
  if (ownAccount && !drafts.drafts.some(({ id }) => id === draftId)) {
    const returned = drafts.createDraft(handoff.settings);
    useLandingDraftStore
      .getState()
      .setDraftContent(returned, handoff.content, null);
  }
  toast.error("Couldn't create epic.");
}

/**
 * A landed send's draft is the message just sent, so it goes from every
 * window: in place of its tab where it has one. A draft edited since it was
 * sent is the person's newer text and stays.
 */
function settleLandedDraft(
  handoff: InitialChatHandoff,
  landing: LandingCreateHold,
): void {
  const identity = handoffIdentity(handoff);
  if (placedHere.has(identity)) return;
  const opened = openedHere.delete(identity);
  const draftId = landing.draftId;
  const draft =
    draftId === null
      ? null
      : (useLandingDraftStore
          .getState()
          .drafts.find((candidate) => candidate.id === draftId) ?? null);
  const sentText =
    draft !== null &&
    landingDraftFingerprint(draft.content) === landing.draftFingerprint;
  if (draft !== null && sentText) {
    const replaced = tabCommandCoordinator.replaceDraftWithEpic({
      draftId: draft.id,
      epicId: handoff.epicId,
      epicTabId: uuidv4(),
      epicName: "",
    });
    if (replaced !== null) return;
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
  if (!opened) return;
  useEpicCanvasStore.getState().openEpicTabInBackground(handoff.epicId, "");
  toast.info("Epic created in the background.");
}

function scopeOf(handoff: InitialChatHandoff): InitialChatHandoffScope {
  return {
    hostId: handoff.hostId,
    userId: handoff.userId,
    epicId: handoff.epicId,
  };
}

/** A registration, not just its key: a key can be registered again. */
function handoffIdentity(scope: InitialChatHandoffScope): string {
  return `${scope.userId ?? ""}\0${scope.epicId}`;
}

function signedInUserId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

function webLocks(): LockManager | null {
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  return navigatorWithLocks.locks ?? null;
}

/** Run `task` under `name`'s lock, or directly where there are no locks. */
async function withLock<T>(
  name: string,
  signal: AbortSignal,
  task: () => Promise<T>,
): Promise<T> {
  const locks = webLocks();
  if (locks === null) return task();
  return locks.request(name, { signal }, task);
}
