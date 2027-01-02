import {
  chatRecoveryDraftId,
  HELD_LANDING_SEND_DEADLINE_MS,
  parseMirroredDraftRow,
  type ChatDraftTakeProjection,
} from "@traycer-clients/shared/landing-send-operations";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { jsonContentRecordV100 } from "@traycer/protocol/common/registry";
import { parseBrowserAnnotationRecords } from "@/lib/browser-view/annotation/browser-annotation-record";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { readComposerHostIdSnapshot } from "@/lib/composer/composer-host-snapshot";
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
  newBotCreateRefused,
  newBotMessageBack,
  noteNewBotMessagesBack,
} from "@/lib/epics/returned-new-bot-message";
import {
  observeDesktopChatDraftSends,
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
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  flushLandingDraftProjection,
  parseChatRunSettings,
  parseLandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import {
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

type HeldChatDraftTakesDeps = Pick<
  HeldLandingSendsDeps,
  "clientFor" | "subscribeClientChanges" | "windowStartedAt"
>;

function localDraftAccount(): string | null {
  const auth = useAuthStore.getState();
  return admitsLocalPlane(auth.status) ? (auth.profile?.userId ?? null) : null;
}

/** Decide interrupted openings and materialize durable hand-backs. */
export function startHeldChatDraftTakes(
  deps: HeldChatDraftTakesDeps,
): () => void {
  const driver = new AbortController();
  const startedAt = deps.windowStartedAt ?? Date.now();
  const requested = new Set<string>();
  const inFlight = new Map<
    string,
    { readonly returned: boolean; readonly wait: AbortController }
  >();
  let scheduled = false;

  const reconcile = (): void => {
    scheduled = false;
    if (driver.signal.aborted) return;
    const accountId = localDraftAccount();
    if (accountId === null) return;
    const takes = readDesktopChatDraftTakes(accountId);
    if (takes === null) return;
    noteNewBotMessagesBack();
    const remaining = new Set(takes.map(takeKey));
    for (const id of requested) if (!remaining.has(id)) requested.delete(id);
    for (const take of takes) {
      const key = takeKey(take);
      const running = inFlight.get(key);
      if (running !== undefined) {
        if (!running.returned && refusedHere(take)) running.wait.abort();
        continue;
      }
      const acceptedSandbox = acceptedSandboxOpening(take);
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
        (requested.has(key) ||
          (!take.initialCreate && !acceptedSandbox) ||
          take.queueEdit)
      )
        continue;
      const wait = new AbortController();
      const { signal } = wait;
      inFlight.set(key, { returned: take.returned, wait });
      if (!take.returned) requested.add(key);
      const run = async (): Promise<void> => {
        if (acceptedSandbox) {
          await confirmAcceptedSandboxOpening(take, deps, current, signal);
          return;
        }
        // An older or replaced handoff cannot prove the original time.
        const openingSentAt = take.returned
          ? null
          : (initialHandoffFor(take)?.createdAt ?? startedAt);
        const readyBy =
          openingSentAt === null
            ? null
            : deadlineReadinessUntil(
                openingSentAt + HELD_LANDING_SEND_DEADLINE_MS,
                startedAt,
              );
        if (openingSentAt !== null)
          await waitForLandingSendDeadline(openingSentAt, signal);
        const task = async (): Promise<number | undefined> => {
          if (!current()) return;
          if (readyBy === null) {
            await saveDisplacedTake(take, current);
            return;
          }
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
              (await confirmOpeningMessage(take, client, current))
            )
              return;
          }
          // Keep the decision under the take lock until main accepts it.
          // A sibling acquiring the lock early would ask the host again.
          for (
            let attempt = 0;
            current() && returnAbsentOpening(take);
            attempt += 1
          )
            await waitForLandingSendRetry(attempt, signal);
        };
        const browser: { readonly locks?: LockManager } = navigator;
        const locks = browser.locks;
        while (current()) {
          const waitingUntil =
            locks === undefined
              ? await task()
              : await locks.request(
                  `traycer:chat-draft-take:${key}`,
                  { signal },
                  task,
                );
          if (waitingUntil === undefined) return;
          await waitForDeadlineReadiness(
            take.scope,
            deps,
            waitingUntil,
            signal,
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
  const stopSandboxSends = usePendingSandboxSendStore.subscribe(
    (state, previous) => {
      if (
        acceptedSandboxChats(state.sends) !==
        acceptedSandboxChats(previous.sends)
      )
        schedule();
    },
  );
  schedule();
  return () => {
    driver.abort();
    for (const { wait } of inFlight.values()) wait.abort();
    stopView();
    stopAuth();
    stopClients?.();
    stopHandoffs();
    stopSandboxSends();
  };
}

function acceptedSandboxChats(
  sends: Readonly<Record<string, PendingSandboxSend>>,
): string {
  return JSON.stringify(
    Object.values(sends).flatMap((send) =>
      send.delivery === null ? [] : [send.delivery.chatId],
    ),
  );
}

/**
 * Main tracks a sandbox chat's opening as no initial create: the pending send
 * owns its return. Once that send's create was accepted, its row is delivered
 * and only the opening's delivered receipt can still be owed.
 */
function acceptedSandboxOpening(take: ChatDraftTakeProjection): boolean {
  if (take.returned || take.initialCreate || take.queueEdit) return false;
  const { accountId, hostId, epicId, chatId } = take.scope;
  return Object.values(usePendingSandboxSendStore.getState().sends).some(
    (send) =>
      send.userId === accountId &&
      send.epicId === epicId &&
      send.delivery?.hostId === hostId &&
      send.delivery.chatId === chatId,
  );
}

/**
 * A replica match proves delivery even if the receipt never reached main.
 * Retry while main still holds the take, without returning the accepted draft.
 */
async function confirmAcceptedSandboxOpening(
  take: ChatDraftTakeProjection,
  deps: HeldChatDraftTakesDeps,
  current: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  for (let attempt = 0; current(); attempt += 1) {
    const client = deps.clientFor(take.scope.hostId);
    if (
      client !== null &&
      (await confirmOpeningMessage(take, client, current)) &&
      !current()
    )
      return;
    await waitForLandingSendRetry(attempt, signal);
  }
}

/**
 * A refused create has no answer left to wait for. Only the window that heard
 * the refusal can tell it from one that got none.
 */
function refusedHere(take: ChatDraftTakeProjection): boolean {
  return take.returned && newBotCreateRefused(take.actionId);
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
  const { hostId } = take.scope;
  const target = draftImageByteTargetForHost(hostId);
  const draftId = chatRecoveryDraftId(take.actionId);
  const settings = submittedSettings(take, row);
  // A box without settings of its own showed the default account.
  const followsDefault =
    parseChatRunSettings(row?.settings) === null ||
    row?.accountFollowsDefault === true;
  const result = await buildUnrecordedPromptHandoff({
    recovery: {
      draftId,
      settings,
      // A folder is a path on the computer it was picked on.
      workspace:
        hostId === readComposerHostIdSnapshot(null)
          ? parseLandingDraftWorkspaceSnapshot(row?.workspace)
          : null,
      ...(followsDefault ? { accountFollowsDefault: true as const } : {}),
      displacedRecovery: {
        scope: take.scope,
        actionId: take.actionId,
        clearRevision: take.clearRevision,
      },
    },
    content: content.data,
    browserAnnotations: parseBrowserAnnotationRecords(row?.browserAnnotations),
    reason: refusedHere(take)
      ? "Couldn't create the bot."
      : "A message was not confirmed after reconnect",
    reasonIsRemovedProfile: false,
    readHashImage: (hash) => resolveDraftImageBytes(hash, target),
    stillCurrent: () =>
      current() &&
      accountWriteLifetimeCurrent(lifetime) &&
      currentDesktopClearRevision() === take.clearRevision,
    returnedSandbox: null,
    durability: "saved",
  });
  try {
    if (result.draftId === null) return;
    if (settings !== null)
      useComposerRunSettingsStore
        .getState()
        .setLandingDraftRunSelection(draftId, {
          settings,
          followsDefault,
        });
    await flushLandingDraftProjection();
    newBotMessageBack(take.actionId);
  } finally {
    await result.readsSettled;
  }
}

/** A draft keeps only settings the person changed; the send has them all. */
function submittedSettings(
  take: ChatDraftTakeProjection,
  row: Record<string, unknown> | null,
): ChatRunSettings | null {
  return (
    initialHandoffFor(take)?.settings ?? parseChatRunSettings(row?.settings)
  );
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
    // The chat can exist after all, so its message stays out of the New bot box.
    fromChat: true,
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

async function confirmOpeningMessage(
  take: ChatDraftTakeProjection,
  client: HeldLandingSendClient,
  current: () => boolean,
): Promise<boolean> {
  const { epicId, chatId, accountId, hostId } = take.scope;
  const read = await client
    .request("epic.chatReplicaRead", { epicId, chatId })
    .catch(() => null);
  if (!current() || read === null) return false;
  const { outcome } = read;
  if (
    outcome.status === "absent" ||
    outcome.chat.chatId !== chatId ||
    outcome.chat.userId !== accountId ||
    outcome.chat.hostId !== hostId ||
    !outcome.messages.some(
      (entry) => entry.role === "user" && entry.messageId === take.messageId,
    )
  )
    return false;
  observeDesktopChatDraftSends(take.scope, [take.messageId]);
  return true;
}
