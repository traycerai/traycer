import type { ReactNode } from "react";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { toast } from "sonner";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  BotGroupLine,
  BotRulesList,
  DontAskAgain,
} from "@/components/task-bots/bot-rules-list";
import { ConfirmUnasked } from "@/components/task-bots/confirm-unasked";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { DialogDescription } from "@/components/ui/dialog";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import {
  awaitsBotRules,
  useBotInUseQuery,
  useBotRulesRemoval,
} from "@/hooks/bot-connectors/use-bot-in-use";
import { useBotRulesListChoice } from "@/hooks/bot-connectors/use-bot-rules-list-choice";
import {
  botHasBotBelow,
  NESTED_BOT_REASON,
} from "@/lib/task-bots/bot-delete-guard";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useWholeChatListConfirmation } from "@/hooks/chats/use-whole-chat-list-confirmation";
import {
  beginBotLeaving,
  endBotLeaving,
  endBotLeavingWhenShown,
} from "@/stores/task-bots/bot-leaving-store";
import type { BotGroupMember } from "@/components/task-bots/task-panel/task-bots-model";
import { useActiveBotGroup } from "@/components/task-bots/task-panel/use-task-bots";
import { useEpicArchiveChats } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicRecordMutationClient } from "@/hooks/epic/use-epic-record-mutation-client";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useHostBinding } from "@/lib/host";
import { mayCloseTiles } from "@/lib/canvas/may-close-tiles";
import { displayTitle } from "@/lib/display-title";
import {
  toastArchiveNotices,
  type ArchiveNotices,
} from "@/lib/epics/record-write-outcome-toast";
import { epicMutationKeys } from "@/lib/query-keys";
import { staysInTelegram } from "@/lib/task-bots/bot-rules-copy";
import { isSandboxEnded } from "@/lib/sandboxes/sandbox-host-away";
import {
  getEpicAgentActivity,
  subscribeAgentActivity,
  useEpicAgentActivity,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { UnaskedBotLeave } from "@/stores/task-bots/unasked-bot-leave-store";
import { useEndedSandboxesStore } from "@/stores/sandboxes/listed-sandbox-states-store";

/**
 * How long Stop & archive waits for what it stopped to go idle before it
 * archives: the host refuses to archive a chat it still reports as working.
 */
const STOPPED_IDLE_WAIT_MS = 10_000;

const UNCHECKED_TRIGGERS = "Couldn't check its triggers.";

/** A member of the bot's group, as the dialog names it. */
interface GroupEntry extends BotGroupMember {
  readonly name: string;
}

interface ArchiveBotFailure {
  readonly kind: "failed";
  readonly reason: string;
}

/** What the person had read as they confirmed. */
interface ArchivePress {
  /** Removes the rules listed then. */
  readonly removeListed: () => void;
  /** Whether nothing was known of its rules then. */
  readonly unchecked: boolean;
  /** What stays in Telegram, a line each. */
  readonly stays: readonly string[];
}

type ArchiveBotResult = { readonly kind: "archived" } | ArchiveBotFailure;

/**
 * Archive bot's confirm: what goes with the bot (its threads, and every agent
 * started under it or one of its threads), and what of that is still working.
 * The action stops what is working, archives the agents, then the threads,
 * then the bot, each step only once the one before it succeeded, so a failure
 * leaves the bot in place and says which step failed. What the window listed as
 * removed goes last, once the bot is archived. With `unasked` it draws no
 * window and confirms itself; what the window would have said of a failure, or
 * of a bot that stays in Telegram, is then a toast.
 */
export function ArchiveBotDialog(props: {
  readonly epicId: string;
  readonly bot: ChatProjection;
  readonly hostId: string;
  readonly unasked: UnaskedBotLeave | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onArchived: () => void;
  /** The button that opened the confirmation, which closing returns focus to. */
  readonly returnFocusTo: HTMLElement | null;
  /** Called once focus is back on `returnFocusTo` after the confirm closed. */
  readonly onFocusReturnComplete: (() => void) | undefined;
  /** Called when the confirm is presented on screen. */
  readonly onPresent: (() => void) | undefined;
}): ReactNode {
  const { epicId, bot, hostId, unasked } = props;
  const botName = displayTitle(bot.title, "bot");
  const group = useActiveBotGroup(bot.id);
  const { working } = useEpicAgentActivity(epicId);
  const threads: ReadonlyArray<GroupEntry> = group.threads.map((thread) => ({
    ...thread,
    name: displayTitle(thread.title, "thread"),
  }));
  const agents: ReadonlyArray<GroupEntry> = group.agents.map((agent) => ({
    ...agent,
    name: displayTitle(agent.title, "agent"),
  }));
  const self: GroupEntry = {
    id: bot.id,
    title: bot.title,
    hostId,
    name: botName,
  };
  // Reads which of the task's sandboxes are destroyed while the dialog is open.
  useTaskHostsView(epicId);
  const endedHostIds = useEndedSandboxesStore((state) => state.hostIds);
  const hostOf = (entry: BotGroupMember): string => entry.hostId ?? hostId;
  const busy = [self, ...threads, ...agents].filter(
    (entry) => working.has(entry.id) && !endedHostIds.has(hostOf(entry)),
  );
  const botKey = connectorBotKeyOf(epicId, bot);
  const inUse = useBotInUseQuery(botKey, true);
  const removed = inUse.data ?? [];
  const listChoice = useBotRulesListChoice("archive");
  const prepareRemoval = useBotRulesRemoval();
  const handle = useOpenEpicHandle();
  const { ready: inventoryReady, canConfirm } =
    useWholeChatListConfirmation(true);
  const recordClient = useEpicRecordMutationClient();
  const archiveChats = useEpicArchiveChats();
  const press = useWritePress();
  const binding = useHostBinding();
  // Stops what is working, then archives the workers, the threads and the
  // bot, each step only once the one before it succeeded.
  const archiveBotAndGroup = async (
    write: WritePress,
  ): Promise<ArchiveBotResult> => {
    // What a destroyed sandbox ran has stopped, whatever was last heard of it.
    const mayRun = (entry: GroupEntry): boolean =>
      !isSandboxEnded(hostOf(entry));
    const toStop = busy.filter(mayRun);
    const stopped = await Promise.allSettled(
      toStop.map(async (entry) => {
        const client = recordClient({ hostId: hostOf(entry) });
        if (client === null) throw new Error("no client for its host");
        await client.request("agent.stop", {
          epicId,
          agentId: entry.id,
          cascade: true,
        });
      }),
    );
    const notStopped = toStop.filter(
      (_entry, index) => stopped[index].status === "rejected",
    );
    if (notStopped.length > 0) {
      return failed(
        `Couldn't stop ${notStopped.map((entry) => entry.name).join(", ")}.`,
        botName,
      );
    }
    await whenIdle(
      epicId,
      [self, ...threads, ...agents].filter(mayRun).map((entry) => entry.id),
    );
    const archived = new Set<GroupEntry>();
    const notices: ArchiveNotices = {
      requestedOwnerHostIds: [],
      refreshFailed: false,
    };
    const archiveStep = async (
      entries: ReadonlyArray<GroupEntry>,
    ): Promise<number> => {
      if (entries.length === 0) return 0;
      // A later phase must still belong to the sign-in that confirmed the bot.
      if (writePressEnded(write)) return entries.length;
      const results = await archiveChats.mutateAsync({
        epicId,
        notices,
        chats: entries.map((entry) => ({
          chatId: entry.id,
          hostId: hostOf(entry),
          selectedRows: 1,
          coveredRows: () => 1,
        })),
      });
      let failures = 0;
      for (const [index, entry] of entries.entries()) {
        if (results[index].status === "fulfilled") archived.add(entry);
        else failures += 1;
      }
      return failures;
    };
    // The failed write has its toast, so a failed refresh is told in here.
    const stoppedAt = (what: string): ArchiveBotResult =>
      failed(
        notices.refreshFailed
          ? `${what} Couldn't refresh the status of the agents that were archived.`
          : what,
        botName,
      );
    try {
      const agentFailures = await archiveStep(agents);
      if (agentFailures > 0) {
        return stoppedAt(
          `Couldn't archive ${String(agentFailures)} of its workers.`,
        );
      }
      const threadFailures = await archiveStep(threads);
      if (threadFailures > 0) {
        return stoppedAt(
          `Couldn't archive ${String(threadFailures)} of its threads.`,
        );
      }
      if ((await archiveStep([self])) > 0) {
        return stoppedAt(`Couldn't archive ${botName}.`);
      }
      toastArchiveNotices({
        name: botName,
        gestureKey: bot.id,
        notices,
        binding,
      });
      return { kind: "archived" };
    } finally {
      closeChatTiles(
        epicId,
        [...archived].map((entry) => ({
          id: entry.id,
          hostId: hostOf(entry),
        })),
      );
    }
  };
  const notArchived = failed(`Couldn't archive ${botName}.`, botName);
  const tellFailed = ({ reason }: ArchiveBotFailure): void => {
    toast.error(reason);
    props.onOpenChange(false);
  };
  const archive = usePressCapturedMutation<
    ArchiveBotResult,
    Error,
    ArchivePress,
    WritePress
  >(press, {
    mutationKey: epicMutationKeys.removeBot(),
    retry: false,
    mutationFn: async ({ removeListed }, write) => {
      if (writePressEnded(write)) return notArchived;
      // Another bot that came to sit under this one since the confirm
      // opened would go with it: nothing is stopped or archived then.
      if (botHasBotBelow(handle.store.getState(), bot.id)) {
        return {
          kind: "failed",
          reason: `${NESTED_BOT_REASON} ${botName} stays.`,
        };
      }
      // This bot is leaving from here on, so no other delete or archive of
      // it starts meanwhile.
      if (!beginBotLeaving(epicId, bot.id, "archive")) {
        return {
          kind: "failed",
          reason: `${botName} is already being deleted or archived.`,
        };
      }
      let result: ArchiveBotResult | null = null;
      try {
        result = await archiveBotAndGroup(write);
        return result;
      } finally {
        // Only an archived result archived the bot itself.
        if (result?.kind === "archived") {
          if (!writePressEnded(write)) removeListed();
          // Still leaving until the task shows it archived, or gone.
          endBotLeavingWhenShown(epicId, bot.id, handle.store, (state) =>
            Object.hasOwn(state.chats.byId, bot.id)
              ? state.chats.byId[bot.id].archivedAt !== null
              : true,
          );
        } else {
          endBotLeaving(epicId, bot.id);
        }
      }
    },
    onSuccess: (result, { unchecked, stays }) => {
      if (result.kind === "archived") props.onArchived();
      if (unasked === null) return;
      if (result.kind === "failed") {
        tellFailed(result);
        return;
      }
      if (unchecked) toast.error(UNCHECKED_TRIGGERS);
      stays.forEach((line) => toast(line));
    },
    onError: () => {
      if (unasked !== null) tellFailed(notArchived);
    },
  });
  const confirm = (): void => {
    if (!canConfirm()) return;
    listChoice.keep();
    archive.mutate({
      removeListed:
        botKey === null
          ? () => undefined
          : prepareRemoval({ bot: botKey, botName, rules: removed }),
      unchecked: botKey !== null && inUse.data === undefined,
      stays: staysInTelegram(removed),
    });
  };
  if (unasked !== null)
    return (
      <ConfirmUnasked
        leave={unasked}
        ready={
          inventoryReady
            ? botKey === null || inUse.isSuccess || inUse.isError
            : false
        }
        onConfirm={confirm}
        onExpired={() => tellFailed(notArchived)}
      />
    );
  const outcome = archive.data;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onOpenChange}
      returnFocusTo={props.returnFocusTo}
      onFocusReturnComplete={props.onFocusReturnComplete}
      onPresent={props.onPresent}
      title={`Archive ${botName}?`}
      description={null}
      asksInLists
      cascadeSummary={null}
      actionLabel={busy.length > 0 ? "Stop & archive" : "Archive"}
      actionVariant="default"
      isPending={archive.isPending}
      // No sentence: the list is a moment away, and confirming before it is
      // there would remove nothing.
      blockedReason={!inventoryReady || awaitsBotRules(inUse) ? "" : null}
      onConfirm={confirm}
    >
      <div className="flex min-w-0 flex-col gap-2.5 px-5 pt-1.5 pb-5 text-ui-sm">
        {busy.length > 0 ? (
          <ul
            className="flex min-w-0 flex-col gap-1 text-muted-foreground"
            aria-label="Still working"
            data-testid="archive-bot-working"
          >
            {busy.map((entry) => (
              <li key={entry.id} className="flex min-w-0 items-center gap-2">
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant="typing"
                />
                <TaskChatMark
                  chat={{
                    chatId: entry.id,
                    ownerUserId: null,
                    hostId: entry.hostId,
                  }}
                  className="size-3.5"
                  mascotSize={14}
                  fallback={null}
                />
                <span className="flex min-w-0 gap-1">
                  <span className="min-w-0 truncate">{entry.name}</span>
                  <span className="shrink-0">is working</span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <BotGroupLine
          label="Archived with it"
          threads={threads.length}
          workers={agents.length}
        />
        <BotRulesList bot={botKey} rules={removed} />
        {inUse.isError ? (
          <p className="text-muted-foreground">{UNCHECKED_TRIGGERS}</p>
        ) : null}
        <DialogDescription>
          {bringBackSentence(threads.length, agents.length)}
        </DialogDescription>
        <DontAskAgain choice={listChoice} disabled={archive.isPending} />
        {outcome?.kind === "failed" ? (
          <p
            role="alert"
            className="font-medium text-destructive wrap-anywhere"
            data-testid="archive-bot-failed"
          >
            {outcome.reason}
          </p>
        ) : null}
      </div>
    </ConfirmDestructiveDialog>
  );
}

/** What an archive can be undone for, with the bot's own first. */
function bringBackSentence(threads: number, workers: number): string {
  const back = [
    "the bot",
    ...(threads > 0 ? [`its thread${threads === 1 ? "" : "s"}`] : []),
    ...(workers > 0 ? [`its worker${workers === 1 ? "" : "s"}`] : []),
  ];
  return `You can bring back ${backNames.format(back)}.`;
}

// British lists have no comma before "and".
const backNames = new Intl.ListFormat("en-GB", { type: "conjunction" });

function failed(what: string, botName: string): ArchiveBotFailure {
  return { kind: "failed", reason: `${what} ${botName} stays. Try again.` };
}

/**
 * Resolves once none of `ids` is working in the task, or after
 * {@link STOPPED_IDLE_WAIT_MS}: a stop is answered before the host's activity
 * report catches up, and an archive sent in that gap is refused as busy.
 */
function whenIdle(epicId: string, ids: ReadonlyArray<string>): Promise<void> {
  const idle = (): boolean => {
    const { working } = getEpicAgentActivity(epicId);
    return ids.every((id) => !working.has(id));
  };
  if (idle()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    const timer = window.setTimeout(() => {
      unsubscribe();
      resolve();
    }, STOPPED_IDLE_WAIT_MS);
    unsubscribe = subscribeAgentActivity(() => {
      if (!idle()) return;
      window.clearTimeout(timer);
      unsubscribe();
      resolve();
    });
  });
}

/**
 * Closes every open tile of these chats in this task's tabs, but one whose
 * half-written comment on an artifact the person keeps.
 */
function closeChatTiles(
  epicId: string,
  chats: ReadonlyArray<{ readonly id: string; readonly hostId: string }>,
): void {
  if (chats.length === 0) return;
  const state = useEpicCanvasStore.getState();
  const targets: Array<{
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
  }> = [];
  for (const [tabId, tab] of Object.entries(state.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type === "chat" &&
          chats.some(
            (chat) => chat.id === tile.id && chat.hostId === tile.hostId,
          )
        ) {
          targets.push({ tabId, paneId: pane.id, instanceId });
        }
      }
    }
  }
  for (const { tabId, paneId, instanceId } of targets) {
    if (mayCloseTiles(tabId, [instanceId]))
      state.closeCanvasTab(tabId, paneId, instanceId);
  }
}
