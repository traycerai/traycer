import {
  chatRecoveryDraftId,
  parseMirroredDraftRow,
  type ChatDraftTakeProjection,
} from "@traycer-clients/shared/landing-send-operations";
import { jsonContentRecordV100 } from "@traycer/protocol/common/registry";
import { parseBrowserAnnotationRecords } from "@/lib/browser-view/annotation/browser-annotation-record";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import { buildUnrecordedPromptHandoff } from "@/lib/drafts/unrecorded-prompt-handoff";
import {
  readInitialChatAtDeadline,
  waitForLandingSendDeadline,
  type HeldLandingSendsDeps,
  type HeldLandingSendClient,
} from "@/lib/epics/held-landing-sends";
import {
  observeDesktopChatDraftSends,
  observeDesktopQueueEditDrafts,
  readDesktopChatDraftTakes,
  returnDesktopDraftTake,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import { flushLandingDraftProjection } from "@/stores/home/landing-draft-store";
import { queueEditHostContentFingerprint } from "@/stores/chats/queue-edit-custody";

type HeldChatDraftTakesDeps = Pick<
  HeldLandingSendsDeps,
  "clientFor" | "subscribeClientChanges" | "windowStartedAt"
>;

function signedInAccount(): string | null {
  const auth = useAuthStore.getState();
  return auth.status === "signed-in" ? (auth.profile?.userId ?? null) : null;
}

/** Resume just the takes main read off disk and materialize durable hand-backs. */
export function startHeldChatDraftTakes(
  deps: HeldChatDraftTakesDeps,
): () => void {
  const driver = new AbortController();
  const startedAt = deps.windowStartedAt ?? Date.now();
  const requested = new Set<string>();
  const inFlight = new Set<string>();
  let scheduled = false;

  const reconcile = (): void => {
    scheduled = false;
    if (driver.signal.aborted) return;
    const accountId = signedInAccount();
    if (accountId === null) return;
    const takes = readDesktopChatDraftTakes(accountId);
    if (takes === null) return;
    const remaining = new Set(takes.map(takeKey));
    for (const id of requested) if (!remaining.has(id)) requested.delete(id);
    for (const take of takes) {
      const key = takeKey(take);
      if (inFlight.has(key)) continue;
      const current = (): boolean =>
        !driver.signal.aborted &&
        signedInAccount() === accountId &&
        readDesktopChatDraftTakes(accountId)?.some(
          (entry) => takeKey(entry) === key && entry.returned === take.returned,
        ) === true;
      if (
        !take.returned &&
        (requested.has(key) || (!take.resumed && !take.initialCreate))
      )
        continue;
      inFlight.add(key);
      if (!take.returned) requested.add(key);
      const run = async (): Promise<void> => {
        if (take.initialCreate && !take.returned) {
          const handoff = initialHandoffFor(take);
          // An older or replaced handoff cannot prove the original time.
          await waitForLandingSendDeadline(
            handoff?.createdAt ?? startedAt,
            driver.signal,
          );
        }
        if (!current()) return;
        const task = async (): Promise<void> => {
          if (!current()) return;
          if (take.returned) {
            await saveDisplacedTake(take, current);
            return;
          }
          const client = deps.clientFor(take.scope.hostId);
          if (client !== null) await askHost(take, client, deps, current);
        };
        const browser: { readonly locks?: LockManager } = navigator;
        const locks = browser.locks;
        if (locks === undefined) await task();
        else
          await locks.request(
            `traycer:chat-draft-take:${key}`,
            {
              ifAvailable: true,
            },
            (lock) => (lock === null ? undefined : task()),
          );
      };
      const work = run();
      void work
        .catch(() => undefined)
        .finally(() => {
          inFlight.delete(key);
          if (!driver.signal.aborted && !take.returned && !requested.has(key))
            schedule();
          if (
            !take.returned &&
            signedInAccount() === accountId &&
            readDesktopChatDraftTakes(accountId)?.some(
              (entry) => takeKey(entry) === key && entry.returned,
            ) === true
          )
            schedule();
        });
    }
  };

  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(reconcile);
  };
  const reachable = (): void => {
    requested.clear();
    schedule();
  };
  const stopView = useLandingSendStamps.subscribe((state, previous) => {
    if (
      state.view?.coverage !== previous.view?.coverage ||
      state.view?.displacedDraftRevision !==
        previous.view?.displacedDraftRevision
    )
      schedule();
  });
  const stopAuth = useAuthStore.subscribe((state, previous) => {
    if (
      state.status !== previous.status ||
      state.profile?.userId !== previous.profile?.userId
    )
      reachable();
  });
  const stopClients = deps.subscribeClientChanges?.(reachable);
  const stopHandoffs = useInitialChatHandoffStore.subscribe(schedule);
  schedule();
  return () => {
    driver.abort();
    stopView();
    stopAuth();
    stopClients?.();
    stopHandoffs();
  };
}

function takeKey(take: ChatDraftTakeProjection): string {
  const { accountId, hostId, epicId, chatId } = take.scope;
  return JSON.stringify([accountId, hostId, epicId, chatId, take.actionId]);
}

async function saveDisplacedTake(
  take: ChatDraftTakeProjection,
  current: () => boolean,
): Promise<void> {
  const lifetime = captureAccountWriteLifetime();
  const row = parseMirroredDraftRow(take.submitted);
  const content = jsonContentRecordV100.schema.safeParse(row?.content);
  if (!content.success) return;
  const target = draftImageByteTargetForHost(take.scope.hostId);
  const result = await buildUnrecordedPromptHandoff({
    recovery: {
      draftId: chatRecoveryDraftId(take.actionId),
      settings: null,
      displacedRecovery: {
        scope: take.scope,
        actionId: take.actionId,
        clearRevision: take.clearRevision,
      },
    },
    content: content.data,
    browserAnnotations: parseBrowserAnnotationRecords(row?.browserAnnotations),
    reason: "A message was not confirmed after reconnect",
    reasonIsRemovedProfile: false,
    readHashImage: (hash) => resolveDraftImageBytes(hash, target),
    stillCurrent: () =>
      current() &&
      accountWriteLifetimeCurrent(lifetime) &&
      currentDesktopClearRevision() === take.clearRevision,
    returnedSandbox: null,
    durability: "saved",
  });
  await result.readsSettled;
  if (result.draftId !== null) await flushLandingDraftProjection();
}

function initialHandoffFor(
  take: ChatDraftTakeProjection,
): InitialChatHandoff | null {
  const { accountId, hostId, epicId, chatId } = take.scope;
  const handoff = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    {
      hostId,
      epicId,
      userId: accountId,
    },
  );
  return handoff?.chatId === chatId &&
    handoff.messageId === take.messageId &&
    handoff.clientActionId === take.actionId
    ? handoff
    : null;
}

async function askHost(
  take: ChatDraftTakeProjection,
  client: HeldLandingSendClient,
  deps: HeldChatDraftTakesDeps,
  current: () => boolean,
): Promise<void> {
  const { epicId, chatId } = take.scope;
  if (take.initialCreate && !take.queueEdit) {
    const existence = await readInitialChatAtDeadline(take.scope, deps);
    if (!current() || existence === "unknown") return;
    if (existence === "absent") {
      returnDesktopDraftTake(take.scope, take.messageId, {
        clientActionId: take.actionId,
      });
      const handoff = initialHandoffFor(take);
      if (handoff !== null && !current())
        useInitialChatHandoffStore.getState().consume(handoff);
      return;
    }
  }
  // The replica can confirm exact recorded messages. A missing record may
  // mean the origin still owes publication or an edit is still queued.
  const { outcome } = await client.request("epic.chatReplicaRead", {
    epicId,
    chatId,
  });
  if (
    !current() ||
    outcome.status !== "ok" ||
    outcome.chat.chatId !== take.scope.chatId ||
    outcome.chat.userId !== take.scope.accountId
  )
    return;
  if (take.queueEdit) {
    noteRecordedQueueEdit(take, outcome.messages);
    return;
  }
  if (
    outcome.messages.some(
      (entry) => entry.role === "user" && entry.messageId === take.messageId,
    )
  )
    observeDesktopChatDraftSends(take.scope, [take.messageId]);
}

function noteRecordedQueueEdit(
  take: ChatDraftTakeProjection,
  messages: readonly Record<string, unknown>[],
): void {
  const proof = take.queueEditProof;
  if (proof === undefined) return;
  const row = messages.find(
    (entry) => entry.role === "user" && entry.messageId === proof.messageId,
  );
  const message = row?.message;
  if (
    typeof message !== "object" ||
    message === null ||
    !("content" in message)
  )
    return;
  const content = jsonContentRecordV100.schema.safeParse(message.content);
  if (
    content.success &&
    queueEditHostContentFingerprint(content.data) === proof.fingerprint
  )
    observeDesktopQueueEditDrafts(take.scope, [proof]);
}
