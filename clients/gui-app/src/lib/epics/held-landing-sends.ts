/**
 * A landing Send whose `epic.create` has no answer: settled once, at its
 * deadline, as 1.5.x does ("Keep 1.5.x: give up after 90 s").
 *
 * The record of a held send lives with its initial-chat handoff, which the
 * desktop keeps in main (`undelivered-sends.json`), so every window and a
 * relaunch see the same one. The deadline is the handoff's `createdAt` plus
 * {@link HELD_LANDING_SEND_DEADLINE_MS}, so a reload or a sign-in never
 * restarts it. At the deadline the create in flight is cancelled, and the
 * host is asked whether the epic exists. If it does, the send is delivered:
 * its draft goes from every window. If it does not, or the host cannot say,
 * the send is failed for good and its draft is the person's again. Nothing
 * here sends the create a second time.
 *
 * One window settles a send, under a Web Lock named for its epic. The window
 * that pressed Send holds it while its own create is in flight; the lock
 * passes on when that window lets go, closes or crashes.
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

/**
 * The window that pressed Send holds the send while its own create is in
 * flight: its lock, so no other window settles the send meanwhile, and the
 * deadline that cancels the create. The release lets them go.
 */
export function holdLandingSend(epicId: string, sentAt: number): () => void {
  const controller = new AbortController();
  deadlines.set(epicId, controller);
  const timer = setTimeout(
    () => {
      controller.abort();
    },
    Math.max(0, sentAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now()),
  );
  let release = (): void => undefined;
  const locks = webLocks();
  if (locks !== null) {
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    void locks
      .request(landingSendLockName(epicId), () => held)
      .catch(() => {
        // An unavailable lock service leaves the deadline to each window.
      });
  }
  return () => {
    clearTimeout(timer);
    if (deadlines.get(epicId) === controller) deadlines.delete(epicId);
    release();
  };
}

/**
 * Let one Send of a landing draft through, across windows: under the
 * draft's lock, read the handoffs back from where they are kept, and run
 * `send` only when no Send of this draft is held. `send` registers its hold
 * before it returns, so the next window to take the lock finds it, though
 * that window has not heard of it yet. Answers whether `send` ran.
 */
export async function admitLandingDraftSend(
  draftId: string,
  send: () => void,
): Promise<boolean> {
  let admitted = false;
  await withLock(
    landingDraftLockName(draftId),
    new AbortController().signal,
    async () => {
      await useInitialChatHandoffStore.persist.rehydrate();
      const state = useInitialChatHandoffStore.getState();
      if (selectHeldLandingSendForDraft(state, draftId) !== null) return;
      admitted = true;
      send();
    },
  );
  return admitted;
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
 * called: each one of the signed-in account at its deadline, and a landed
 * send's draft in this window.
 */
export function startHeldLandingSends(deps: HeldLandingSendsDeps): () => void {
  const settling = new Map<string, AbortController>();
  const settled = new Set<string>();
  let stopped = false;

  const reconcile = (): void => {
    if (stopped) return;
    const userId = signedInUserId();
    const handoffs = useInitialChatHandoffStore.getState().handoffs;
    for (const [key, controller] of settling) {
      const handoff = Object.hasOwn(handoffs, key) ? handoffs[key] : null;
      if (
        handoff === null ||
        heldLandingCreate(handoff) === null ||
        handoff.userId !== userId
      ) {
        controller.abort();
      }
    }
    for (const handoff of Object.values(handoffs)) {
      const held = heldLandingCreate(handoff);
      if (held === null) {
        const landing = handoff.landing;
        const identity = handoffIdentity(handoff);
        if (
          landing !== undefined &&
          landing.landedAt !== null &&
          !settled.has(identity)
        ) {
          settled.add(identity);
          settleLandedDraft(handoff, landing);
        }
        continue;
      }
      // Another account's send waits for that account: its look at the
      // host is that account's to make.
      if (userId === null || handoff.userId !== userId) continue;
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
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(
          done,
          Math.max(
            0,
            handoff.createdAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now(),
          ),
        );
        if (signal.aborted) done();
        else signal.addEventListener("abort", done, { once: true });
      });
      if (signal.aborted) return;
      await withLock(landingSendLockName(epicId), signal, async () => {
        // The window ahead in the queue may have settled it.
        await useInitialChatHandoffStore.persist.rehydrate();
        const current = currentHandoff(key);
        if (
          current === null ||
          heldLandingCreate(current) === null ||
          current.userId !== signedInUserId()
        ) {
          return;
        }
        await settleHeldLandingSend(current, deps, signal);
      });
    })()
      .catch(() => {
        // Aborted while waiting: the record or the account changed, and the
        // reconcile that follows decides afresh.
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
  const stopHandoffs = useInitialChatHandoffStore.subscribe(schedule);
  const stopAuth = useAuthStore.subscribe(schedule);
  reconcile();
  return () => {
    stopped = true;
    stopHandoffs();
    stopAuth();
    for (const controller of settling.values()) controller.abort();
    settling.clear();
  };
}

/**
 * The look at the deadline: an epic the host has is delivered; anything
 * else fails the send for good.
 */
async function settleHeldLandingSend(
  handoff: InitialChatHandoff,
  deps: HeldLandingSendsDeps,
  signal: AbortSignal,
): Promise<void> {
  const hostId = handoff.hostId;
  const client = hostId === null ? null : deps.clientFor(hostId);
  const reading =
    client === null
      ? "unknown"
      : await probeEpicExistence(client, handoff.epicId);
  if (signal.aborted) return;
  if (hostId !== null && reading === "exists") {
    landHeldLandingSend(handoff, hostId);
    return;
  }
  failHeldLandingSend(handoff);
}

function landHeldLandingSend(
  handoff: InitialChatHandoff,
  hostId: string,
): void {
  markEpicCreatedThisSession(handoff.epicId, hostId);
  openedHere.add(handoffIdentity(handoff));
  useInitialChatHandoffStore
    .getState()
    .markLanded(scopeOf(handoff), Date.now());
}

/** Landed sends this window found: it opens their epic if no tab can. */
const openedHere = new Set<string>();

/**
 * The send is over: nothing delivers it later, and its text is a draft to
 * send again, in its own draft where that is still there.
 */
function failHeldLandingSend(handoff: InitialChatHandoff): void {
  const draftId = handoff.landing?.draftId ?? null;
  unmarkEpicCreatedThisSession(handoff.epicId);
  useEpicCanvasStore.getState().clearEpicTitlePending(handoff.epicId);
  if (handoff.chatId !== null) {
    useEpicCanvasStore.getState().clearChatTitlePending(handoff.chatId);
  }
  useInitialChatHandoffStore
    .getState()
    .markFailed(scopeOf(handoff), CREATE_FAILED);
  const drafts = useLandingDraftStore.getState();
  if (!drafts.drafts.some(({ id }) => id === draftId)) {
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

function currentHandoff(key: string): InitialChatHandoff | null {
  const handoffs = useInitialChatHandoffStore.getState().handoffs;
  return Object.hasOwn(handoffs, key) ? handoffs[key] : null;
}

function signedInUserId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

function webLocks(): LockManager | null {
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  return navigatorWithLocks.locks ?? null;
}

/** Run `task` under `name`'s lock, or directly where there are no locks. */
async function withLock(
  name: string,
  signal: AbortSignal,
  task: () => Promise<void>,
): Promise<void> {
  const locks = webLocks();
  if (locks === null) {
    await task();
    return;
  }
  await locks.request(name, { signal }, task);
}
