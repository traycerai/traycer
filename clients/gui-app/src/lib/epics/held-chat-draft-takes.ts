import {
  chatRecoveryDraftId,
  HELD_LANDING_SEND_DEADLINE_MS,
  parseMirroredDraftRow,
  type ChatDraftTakeProjection,
} from "@traycer-clients/shared/landing-send-operations";
import { jsonContentRecordV100 } from "@traycer/protocol/common/registry";
import { parseBrowserAnnotationRecords } from "@/lib/browser-view/annotation/browser-annotation-record";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import { buildUnrecordedPromptHandoff } from "@/lib/drafts/unrecorded-prompt-handoff";
import {
  deadlineReadinessUntil,
  decideAtDeadline,
  waitForDeadlineReadiness,
  waitForLandingSendDeadline,
  waitForLandingSendRetry,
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
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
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

function localDraftAccount(): string | null {
  const auth = useAuthStore.getState();
  return admitsLocalPlane(auth.status) ? (auth.profile?.userId ?? null) : null;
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
    const accountId = localDraftAccount();
    if (accountId === null) return;
    const takes = readDesktopChatDraftTakes(accountId);
    if (takes === null) return;
    const remaining = new Set(takes.map(takeKey));
    for (const id of requested) if (!remaining.has(id)) requested.delete(id);
    for (const take of takes) {
      const key = takeKey(take);
      if (inFlight.has(key)) continue;
      const current = (): boolean => {
        if (driver.signal.aborted || localDraftAccount() !== accountId)
          return false;
        const served = readDesktopChatDraftTakes(accountId);
        if (served === null) {
          requested.delete(key);
          return false;
        }
        return served.some(
          (entry) => takeKey(entry) === key && entry.returned === take.returned,
        );
      };
      if (
        !take.returned &&
        (requested.has(key) || (!take.resumed && !take.initialCreate))
      )
        continue;
      inFlight.add(key);
      if (!take.returned) requested.add(key);
      const run = async (): Promise<void> => {
        // An older or replaced handoff cannot prove the original time.
        const openingSentAt =
          take.initialCreate && !take.queueEdit && !take.returned
            ? (initialHandoffFor(take)?.createdAt ?? startedAt)
            : null;
        const readyBy =
          openingSentAt === null
            ? null
            : deadlineReadinessUntil(
                openingSentAt + HELD_LANDING_SEND_DEADLINE_MS,
                startedAt,
              );
        if (openingSentAt !== null)
          await waitForLandingSendDeadline(openingSentAt, driver.signal);
        const task = async (): Promise<number | undefined> => {
          if (!current()) return;
          if (take.returned) {
            await saveDisplacedTake(take, current);
            return;
          }
          if (readyBy !== null) {
            const decision = await decideAtDeadline(
              { ...take.scope, lookupBudget: "transport" },
              deps,
              readyBy,
            );
            if (!current()) return;
            if (decision === "awaiting-readiness") return readyBy;
            if (decision === "landed") {
              const client = deps.clientFor(take.scope.hostId);
              if (
                client !== null &&
                !(await checkRecordedSend(take, client, current))
              )
                return;
            }
          } else {
            const client = deps.clientFor(take.scope.hostId);
            if (client !== null) await checkRecordedSend(take, client, current);
            return;
          }
          // Keep the decision under the take lock until main accepts it.
          // A sibling acquiring the lock early would ask the host again.
          for (
            let attempt = 0;
            current() && returnAbsentOpening(take);
            attempt += 1
          )
            await waitForLandingSendRetry(attempt, driver.signal);
        };
        const browser: { readonly locks?: LockManager } = navigator;
        const locks = browser.locks;
        while (current()) {
          const waitingUntil =
            locks === undefined
              ? await task()
              : await locks.request(
                  `traycer:chat-draft-take:${key}`,
                  { signal: driver.signal },
                  task,
                );
          if (waitingUntil === undefined) return;
          await waitForDeadlineReadiness(
            take.scope,
            deps,
            waitingUntil,
            driver.signal,
          );
        }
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
            localDraftAccount() === accountId &&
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

function returnAbsentOpening(take: ChatDraftTakeProjection): boolean {
  const result = returnDesktopDraftTake(take.scope, take.messageId, {
    clientActionId: take.actionId,
  });
  if (result === "unknown" || result === "held") {
    const takes = readDesktopChatDraftTakes(take.scope.accountId);
    const key = takeKey(take);
    if (
      takes === null ||
      takes.some((entry) => takeKey(entry) === key && !entry.returned)
    )
      return true;
  }
  if (localDraftAccount() !== take.scope.accountId) return false;
  const handoff = initialHandoffFor(take);
  if (handoff !== null) useInitialChatHandoffStore.getState().consume(handoff);
  return false;
}

async function checkRecordedSend(
  take: ChatDraftTakeProjection,
  client: HeldLandingSendClient,
  current: () => boolean,
): Promise<boolean> {
  const { epicId, chatId, accountId, hostId } = take.scope;
  const waitingForOpening = take.initialCreate && !take.queueEdit;
  const read = await client
    .request("epic.chatReplicaRead", { epicId, chatId })
    .catch(() => null);
  if (!current()) return false;
  if (read === null) return waitingForOpening;
  const { outcome } = read;
  if (outcome.status === "absent") return waitingForOpening;
  if (
    outcome.chat.chatId !== chatId ||
    outcome.chat.userId !== accountId ||
    (waitingForOpening && outcome.chat.hostId !== hostId)
  )
    return waitingForOpening;
  if (take.queueEdit) {
    noteRecordedQueueEdit(take, outcome.messages);
    return false;
  }
  if (
    outcome.messages.some(
      (entry) => entry.role === "user" && entry.messageId === take.messageId,
    )
  ) {
    observeDesktopChatDraftSends(take.scope, [take.messageId]);
    return false;
  }
  return waitingForOpening;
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
