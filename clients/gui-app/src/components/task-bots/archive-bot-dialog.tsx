import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { BotRulesList } from "@/components/task-bots/bot-rules-list";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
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
import { countBotRules } from "@/lib/task-bots/bot-rules-copy";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  beginBotLeaving,
  endBotLeaving,
  endBotLeavingWhenShown,
} from "@/stores/task-bots/bot-leaving-store";
import type { BotGroupMember } from "@/components/task-bots/task-panel/task-bots-model";
import { useActiveBotGroup } from "@/components/task-bots/task-panel/use-task-bots";
import { useEpicArchiveChats } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicRecordMutationClient } from "@/hooks/epic/use-epic-record-mutation-client";
import { displayTitle } from "@/lib/display-title";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  getEpicAgentActivity,
  subscribeAgentActivity,
  useEpicAgentActivity,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * How long Stop & archive waits for what it stopped to go idle before it
 * archives: the host refuses to archive a chat it still reports as working.
 */
const STOPPED_IDLE_WAIT_MS = 10_000;

/** A member of the bot's group, as the dialog names it. */
interface GroupEntry extends BotGroupMember {
  readonly name: string;
  readonly isAgent: boolean;
}

type ArchiveBotResult =
  | { readonly kind: "archived" }
  | { readonly kind: "failed"; readonly reason: string };

/**
 * Archive bot's confirm: what goes with the bot (its threads, and every agent
 * started under it or one of its threads), and what of that is still working.
 * The action stops what is working, archives the agents, then the threads,
 * then the bot, each step only once the one before it succeeded, so a failure
 * leaves the bot in place and says which step failed. What the window listed as
 * removed goes last, once the bot is archived.
 */
export function ArchiveBotDialog(props: {
  readonly epicId: string;
  readonly bot: ChatProjection;
  readonly hostId: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onArchived: () => void;
  /** The button that opened the confirmation, which closing returns focus to. */
  readonly returnFocusTo: HTMLElement | null;
  /** Called once focus is back on `returnFocusTo` after the confirm closed. */
  readonly onFocusReturnComplete: (() => void) | undefined;
  /** Called when the confirm is presented on screen. */
  readonly onPresent: (() => void) | undefined;
}): ReactNode {
  const { epicId, bot, hostId } = props;
  const botName = displayTitle(bot.title, "bot");
  const group = useActiveBotGroup(bot.id);
  const { working } = useEpicAgentActivity(epicId);
  const threads: ReadonlyArray<GroupEntry> = group.threads.map((thread) => ({
    ...thread,
    name: displayTitle(thread.title, "thread"),
    isAgent: false,
  }));
  const agents: ReadonlyArray<GroupEntry> = group.agents.map((agent) => ({
    ...agent,
    name: displayTitle(agent.title, "agent"),
    isAgent: true,
  }));
  const self: GroupEntry = {
    id: bot.id,
    title: bot.title,
    hostId,
    name: botName,
    isAgent: false,
  };
  const busy = [self, ...threads, ...agents].filter((entry) =>
    working.has(entry.id),
  );
  const botKey = connectorBotKeyOf(epicId, bot);
  const inUse = useBotInUseQuery(botKey, true);
  const removed = inUse.data ?? [];
  const listChoice = useBotRulesListChoice();
  const prepareRemoval = useBotRulesRemoval();
  const handle = useOpenEpicHandle();
  const recordClient = useEpicRecordMutationClient();
  const archiveChats = useEpicArchiveChats();
  const hostOf = (entry: BotGroupMember): string => entry.hostId ?? hostId;
  // Stops what is working, then archives the workers, the threads and the
  // bot, each step only once the one before it succeeded.
  const archiveBotAndGroup = async (): Promise<ArchiveBotResult> => {
    const stopped = await Promise.allSettled(
      busy.map(async (entry) => {
        const client = recordClient({ hostId: hostOf(entry) });
        if (client === null) throw new Error("no client for its host");
        await client.request("agent.stop", {
          epicId,
          agentId: entry.id,
          cascade: true,
        });
      }),
    );
    const notStopped = busy.filter(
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
      [self, ...threads, ...agents].map((entry) => entry.id),
    );
    const archived = new Set<GroupEntry>();
    const archiveStep = async (
      entries: ReadonlyArray<GroupEntry>,
    ): Promise<number> => {
      if (entries.length === 0) return 0;
      const results = await archiveChats.mutateAsync({
        epicId,
        archived: true,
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
    try {
      const agentFailures = await archiveStep(agents);
      if (agentFailures > 0) {
        return failed(
          `Couldn't archive ${String(agentFailures)} of its workers.`,
          botName,
        );
      }
      const threadFailures = await archiveStep(threads);
      if (threadFailures > 0) {
        return failed(
          `Couldn't archive ${String(threadFailures)} of its threads.`,
          botName,
        );
      }
      if ((await archiveStep([self])) > 0) {
        return failed(`Couldn't archive ${botName}.`, botName);
      }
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
  // Takes what removes the rules on screen at the press.
  const archive = useMutation<ArchiveBotResult, Error, () => void>({
    mutationKey: epicMutationKeys.removeBot(),
    mutationFn: async (removeListed) => {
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
        result = await archiveBotAndGroup();
        return result;
      } finally {
        // Only an archived result archived the bot itself.
        if (result?.kind === "archived") {
          removeListed();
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
    onSuccess: (result) => {
      if (result.kind === "archived") props.onArchived();
    },
  });
  const outcome = archive.data;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onOpenChange}
      returnFocusTo={props.returnFocusTo}
      onFocusReturnComplete={props.onFocusReturnComplete}
      onPresent={props.onPresent}
      title={`Archive ${botName}?`}
      description={groupSentence(busy, threads.length + agents.length)}
      cascadeSummary={null}
      actionLabel={busy.length > 0 ? "Stop & archive" : "Archive"}
      isPending={archive.isPending}
      // No sentence: the list is a moment away, and confirming before it is
      // there would remove nothing.
      blockedReason={awaitsBotRules(inUse) ? "" : null}
      onConfirm={() => {
        listChoice.keep();
        archive.mutate(
          botKey === null
            ? () => undefined
            : prepareRemoval({ bot: botKey, botName, rules: removed }),
        );
      }}
    >
      <div className="flex flex-col gap-3 px-5 pb-5 text-ui-sm text-muted-foreground">
        {busy.length > 0 ? (
          <>
            <ul
              className="flex flex-col gap-1"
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
                  <span className="min-w-0 truncate text-foreground">
                    {entry.name}
                  </span>
                  <span className="shrink-0">working</span>
                </li>
              ))}
            </ul>
            <AlsoArchived
              threads={threads.filter((entry) => !busy.includes(entry)).length}
              agents={agents.filter((entry) => !busy.includes(entry)).length}
            />
          </>
        ) : (
          <GroupCounts threads={threads.length} agents={agents.length} />
        )}
        {removed.length > 0 ? (
          <p>{`${countBotRules(removed)} ${removed.length === 1 ? "is" : "are"} removed for good.`}</p>
        ) : null}
        {inUse.isError ? (
          <p>Couldn&apos;t check its triggers. They stay with the bot.</p>
        ) : null}
        <BotRulesList
          rules={removed}
          choice={listChoice}
          disabled={archive.isPending}
        />
        <p>
          {bringBackSentence(
            inUse.isLoading || removed.length > 0,
            threads.length + agents.length,
          )}
        </p>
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

function GroupCounts(props: {
  readonly threads: number;
  readonly agents: number;
}): ReactNode {
  if (props.threads + props.agents === 0) return null;
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5 text-foreground">
      {props.threads > 0 ? <li>{countOf(props.threads, "thread")}</li> : null}
      {props.agents > 0 ? (
        <li>{`${countOf(props.agents, "worker")} it started`}</li>
      ) : null}
    </ul>
  );
}

function AlsoArchived(props: {
  readonly threads: number;
  readonly agents: number;
}): ReactNode {
  const parts = [
    ...(props.threads > 0 ? [countOf(props.threads, "thread")] : []),
    ...(props.agents > 0 ? [countOf(props.agents, "more worker")] : []),
  ];
  if (parts.length === 0) return null;
  return <p>{`Also archived with it: ${parts.join(", ")}.`}</p>;
}

/** The dialog's first sentence: what is still working, else what goes with the bot. */
function groupSentence(
  busy: ReadonlyArray<GroupEntry>,
  members: number,
): string {
  const n = busy.length;
  if (n === 0) {
    return members > 0
      ? "Everything that belongs to it is archived with it:"
      : "It has no threads or workers.";
  }
  const verb = n === 1 ? "is" : "are";
  const subject = busy.every((entry) => entry.isAgent)
    ? `${String(n)} of its workers ${verb}`
    : `${String(n)} ${verb}`;
  return `${subject} still working. Archiving stops ${n === 1 ? "it" : "them"}.`;
}

/** How to undo the archive, and that nothing is lost by it unless rules go. */
function bringBackSentence(rulesMayGo: boolean, members: number): string {
  if (rulesMayGo) {
    return "You can bring the bot back from the Bots filter, Show archived.";
  }
  return members > 0
    ? "Nothing is deleted. You can bring it all back from the Bots filter, Show archived."
    : "Nothing is deleted. You can bring it back from the Bots filter, Show archived.";
}

function countOf(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}

function failed(what: string, botName: string): ArchiveBotResult {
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

/** Closes every open tile of these chats in this task's tabs. */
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
    state.closeCanvasTab(tabId, paneId, instanceId);
  }
}
