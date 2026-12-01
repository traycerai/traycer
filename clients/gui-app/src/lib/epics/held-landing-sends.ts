/**
 * A landing Send whose `epic.create` has no answer yet: delivered exactly
 * once, whenever its account is signed in here and its host answers.
 *
 * The record of a held send lives with its initial-chat handoff, which the
 * desktop keeps in main (`undelivered-sends.json`): main is what every window
 * reads it from, so each window shows the same thing, and a relaunch, a
 * renderer wipe or a sign-out finds it again. The create carries
 * `idempotencyKey = epicId`, which the host dedupes, and a window asks the
 * host whether the epic exists before sending it again. So nothing here can
 * create a second epic, and no fixed deadline is needed: a send is failed
 * only by an answer that says it cannot be created, and that failure is
 * shown.
 *
 * One window drives a send at a time, under a Web Lock named for its epic.
 * The window that pressed Send holds it while its own create is in flight;
 * the lock passes on when that window lets go, closes or crashes.
 */
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostRequestDispatchOptions,
  HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import {
  draftImageInliningNeeded,
  prepareDraftImageInlining,
} from "@/lib/drafts/draft-image-inlining";
import { epicCreateFloor } from "@/lib/epic-create-admission";
import {
  createLeftNoAnswer,
  probeEpicExistence,
} from "@/lib/epics/epic-existence-poll";
import { reportEpicCreateRefusal } from "@/lib/epics/report-epic-create-refusal";
import {
  markEpicCreatedThisSession,
  unmarkEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  heldLandingCreate,
  landingDraftFingerprint,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
  type InitialChatHandoffScope,
  type LandingCreateHold,
  type LandingCreateRequest,
} from "@/stores/epics/initial-chat-handoff-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

/** What a held send needs of its host: a look, and the create itself. */
export interface HeldLandingSendClient {
  readonly request: HostRequester<HostRpcRegistry>["request"];
  readonly requestWithOptions: (
    method: "epic.create",
    params: LandingCreateRequest,
    options: HostRequestDispatchOptions,
  ) => Promise<ResponseOfMethod<HostRpcRegistry, "epic.create">>;
}

export interface HeldLandingSendsDeps {
  /** The host's client, or `null` while this window has none for it. */
  readonly clientFor: (hostId: string) => HeldLandingSendClient | null;
}

/** Between looks at a host that has not answered, the last value repeating. */
const RETRY_BACKOFF_MS: readonly number[] = [
  1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
];

const CREATE_FAILED = "Couldn't create the epic.";

export function landingSendLockName(epicId: string): string {
  return `traycer:landing-send:${epicId}`;
}

/**
 * Take the send's lock for the window that pressed Send, before its handoff
 * is written, so another window that sees the record waits behind it. The
 * release lets the next window drive the send.
 */
export function holdLandingSendLock(epicId: string): () => void {
  const locks = webLocks();
  if (locks === null) return () => undefined;
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  void locks
    .request(landingSendLockName(epicId), () => held)
    .catch(() => {
      // An unavailable lock service leaves the send to the host's dedupe.
    });
  return () => {
    release();
  };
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
 * Drive this window's share of the held sends until the returned stop is
 * called: send each one of the signed-in account, and take a landed send's
 * draft out of this window.
 */
export function startHeldLandingSends(deps: HeldLandingSendsDeps): () => void {
  const drives = new Map<string, AbortController>();
  const settled = new Set<string>();
  let stopped = false;

  const reconcile = (): void => {
    if (stopped) return;
    const userId = signedInUserId();
    const handoffs = useInitialChatHandoffStore.getState().handoffs;
    for (const [key, controller] of drives) {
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
      if (userId === null || handoff.userId !== userId) continue;
      if (drives.has(handoff.key)) continue;
      drive(handoff.key, handoff.epicId);
    }
  };

  const drive = (key: string, epicId: string): void => {
    const controller = new AbortController();
    drives.set(key, controller);
    void withLock(landingSendLockName(epicId), controller.signal, async () => {
      // The window ahead in the queue may have settled it.
      await useInitialChatHandoffStore.persist.rehydrate();
      for (let attempt = 0; !controller.signal.aborted; attempt += 1) {
        const handoff = currentHandoff(key);
        const held = handoff === null ? null : heldLandingCreate(handoff);
        if (
          handoff === null ||
          held === null ||
          handoff.userId !== signedInUserId()
        ) {
          return;
        }
        const outcome = await deliverHeldLandingSend(
          handoff,
          held,
          deps,
          controller.signal,
        );
        if (outcome !== "no-answer") return;
        // The next look, or sooner if the record or the account changes.
        const backoff =
          RETRY_BACKOFF_MS.at(attempt) ??
          RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1];
        await new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, backoff);
          if (controller.signal.aborted) done();
          else
            controller.signal.addEventListener("abort", done, { once: true });
        });
      }
    })
      .catch(() => {
        // Aborted while waiting: the record or the account changed, and the
        // reconcile that follows decides afresh.
      })
      .finally(() => {
        if (drives.get(key) === controller) drives.delete(key);
        schedule();
      });
  };

  // After the change that woke it, never inside it: a store change is seen
  // before its write reaches main, and a drive's first act is to read main.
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
    for (const controller of drives.values()) controller.abort();
    drives.clear();
  };
}

type DeliveryOutcome = "landed" | "failed" | "no-answer";

/**
 * Ask the host about the epic, and send the create again if it is not
 * there. Only an answer settles the send; anything short of one leaves it
 * held for the next look.
 */
async function deliverHeldLandingSend(
  handoff: InitialChatHandoff,
  held: LandingCreateHold,
  deps: HeldLandingSendsDeps,
  signal: AbortSignal,
): Promise<DeliveryOutcome> {
  const request = held.request;
  if (request === null) {
    // Pressed, but the create was never built, so it never went out.
    failHeldLandingSend(handoff);
    toast.error("Couldn't create epic.", {
      description: "Your message wasn't sent. Try again.",
    });
    return "failed";
  }
  const hostId = handoff.hostId ?? request.chat?.hostId ?? null;
  const client = hostId === null ? null : deps.clientFor(hostId);
  if (hostId === null || client === null) return "no-answer";
  const reading = await probeEpicExistence(client, handoff.epicId);
  if (signal.aborted) return "no-answer";
  if (reading === "exists") {
    landHeldLandingSend(handoff, hostId, false);
    return "landed";
  }
  // `give-up` is a host that cannot be asked; the key still dedupes there.
  if (reading === "unknown") return "no-answer";
  let response: ResponseOfMethod<HostRpcRegistry, "epic.create">;
  try {
    response = await client.requestWithOptions(
      "epic.create",
      await wireRequest(request, hostId),
      {
        idempotencyKey: handoff.epicId,
        responseTimeoutMs: null,
        requiredHostMethodVersion: epicCreateFloor({
          owner: request.owner ?? null,
          cloudAuthorized: authorizesCloudCapability(
            useAuthStore.getState().status,
          ),
        }),
        signal,
      },
    );
  } catch (error: unknown) {
    if (createLeftNoAnswer(error)) return "no-answer";
    failHeldLandingSend(handoff);
    if (error instanceof HostRpcError) {
      toastFromHostError(error, "Couldn't create epic.");
    } else {
      toast.error("Couldn't create epic.");
    }
    return "failed";
  }
  if (response.refusal !== undefined) {
    failHeldLandingSend(handoff);
    reportEpicCreateRefusal(response.refusal, hostId);
    return "failed";
  }
  landHeldLandingSend(handoff, hostId, response.initialTurnStarted === true);
  return "landed";
}

/**
 * The stored request as it goes out. Its images are kept by hash; each one
 * this device still has goes inline, which every host takes. One it no
 * longer has stays by hash, for the host to find among the bytes the first
 * send uploaded.
 */
async function wireRequest(
  request: LandingCreateRequest,
  hostId: string,
): Promise<LandingCreateRequest> {
  const chat = request.chat ?? null;
  const message = chat?.initialMessage ?? null;
  if (chat === null || message === null) return request;
  const needed = draftImageInliningNeeded(message.content, new Set());
  if (needed.length === 0) return request;
  const bytes = await new Promise<ReadonlyMap<string, string>>((resolve) => {
    void prepareDraftImageInlining({
      initialHashes: needed,
      target: draftImageByteTargetForHost(hostId),
      readRequiredHashes: () => needed,
      commit: resolve,
    }).catch(() => {
      resolve(new Map());
    });
  });
  const content: JsonContent = inlineHashOnlyImageBytes(message.content, bytes);
  const { attachmentsByHash: _attachmentsByHash, ...rest } = message;
  return {
    ...request,
    chat: {
      ...chat,
      initialMessage: {
        ...rest,
        content,
        ...(hashOnlyImageHashes(content).length > 0
          ? { attachmentsByHash: true as const }
          : {}),
      },
    },
  };
}

function landHeldLandingSend(
  handoff: InitialChatHandoff,
  hostId: string,
  initialTurnStarted: boolean,
): void {
  const store = useInitialChatHandoffStore.getState();
  const scope = scopeOf(handoff);
  // The host started the first turn from the create; the canvas does not
  // send it again.
  if (initialTurnStarted && handoff.chatId !== null) {
    store.markInitialTurnStarted(scope, handoff.chatId);
  }
  markEpicCreatedThisSession(handoff.epicId, hostId);
  openedHere.add(handoffIdentity(handoff));
  store.markLanded(scope, Date.now());
}

/** Landed sends this window delivered: it opens their epic if no tab can. */
const openedHere = new Set<string>();

function failHeldLandingSend(handoff: InitialChatHandoff): void {
  unmarkEpicCreatedThisSession(handoff.epicId);
  useEpicCanvasStore.getState().clearEpicTitlePending(handoff.epicId);
  if (handoff.chatId !== null) {
    useEpicCanvasStore.getState().clearChatTitlePending(handoff.chatId);
  }
  useInitialChatHandoffStore
    .getState()
    .markFailed(scopeOf(handoff), CREATE_FAILED);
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
