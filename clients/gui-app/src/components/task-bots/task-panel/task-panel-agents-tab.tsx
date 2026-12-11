import { use, useId, useLayoutEffect, type ReactNode } from "react";
import { Lock } from "lucide-react";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import {
  CHAT_POWERS_ROW_LINE,
  SET_ASIDE_REPORT_CONTEXT,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { cloudChatLastActiveAt } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import { useSidebarNodeRevealRequest } from "@/stores/epics/sidebar-node-reveal-store";
import {
  useTaskAgentsView,
  useTaskPanelStore,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { CloudAgentRow } from "./cloud-task-agents";
import {
  agentsViewRevealing,
  layoutAgentsTab,
  pickAgentsBot,
  toggleAgentsGroup,
  type AgentGroup,
  type ShownAgentGroup,
} from "./task-agents-view";
import type { TaskAgentRow, TaskBotSummary } from "./task-bots-model";
import { AgentsFilterBar } from "./task-panel-agents-filter";
import { PanelFoldingGroupHeading } from "./task-panel-fold-heading";
import { openAgentChat } from "./task-panel-open";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { PanelEmpty, PanelRow } from "./task-panel-parts";
import {
  NotUpdatedLine,
  TeammateChatLine,
  TeammateNotUpdatedLine,
} from "./task-panel-teammate-rows";
import { botStateLine, panelTimeLabel } from "./task-thread-state";
import { useOpenCloudTaskChat } from "./use-open-cloud-task-chat";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useTaskCloudAgents } from "./use-task-cloud-agents";
import {
  useInFrontOnCanvas,
  useOpenTaskAgentsOutsideBots,
  useOpenTaskBotAgents,
  useOpenTaskChatRows,
} from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

/** What the tab says while the task has no agent, in the Threads tab's place. */
const NO_AGENTS_TEXT = "No agents yet. Bots start agents when they need help.";

/** What the tab says when "Working" leaves nothing to show. */
const NO_WORKING_AGENTS_TEXT = "No agents are working.";

/** The last group's heading, for agents under no listed bot. */
const OTHER_AGENTS_LABEL = "Agents";

/**
 * The task's agents, each group under the bot it works for: every agent chat
 * that is not archived, running or finished, the ones only the cloud lists
 * included. The person's bots come first, then a teammate's, then one last
 * group for agents under no listed bot. Read-only for a person, so the tab
 * offers no way to make one; bots make them.
 *
 * A menu on top narrows the list to one bot's group and a switch to the
 * working agents; a group's heading folds it. The choice is the view tab's,
 * in memory (`useTaskAgentsView`). A reveal of an agent the view hides
 * widens the view until it shows the agent.
 */
export function TaskPanelAgentsTab(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const { epicId } = props;
  const local = useOpenTaskBotAgents(epicId, props.bots);
  const outside = useOpenTaskAgentsOutsideBots(epicId, local);
  const chats = useOpenTaskChatRows();
  const teammateBots = use(TeammateTaskBotsContext);
  const cloud = useTaskCloudAgents({
    epicId,
    groups: local,
    chats,
    teammateBots,
  });
  const groups: AgentGroup[] = [
    ...local.map(({ bot, agents }) => ({
      key: bot.id,
      label: displayTitle(bot.title, "bot"),
      agents,
      cloudAgents: cloud.byLocalBot.get(bot.id) ?? [],
    })),
    ...teammateBots.map((bot) => ({
      key: bot.key,
      label: displayTitle(bot.chat.title ?? "", "bot"),
      agents: [],
      cloudAgents: cloud.byTeammateBot.get(bot.key) ?? [],
    })),
    {
      key: "other-agents",
      label: OTHER_AGENTS_LABEL,
      agents: outside,
      cloudAgents: cloud.others,
    },
  ].filter((group) => group.agents.length + group.cloudAgents.length > 0);
  const view = useTaskAgentsView(props.tabId);
  const setAgentsView = useTaskPanelStore((state) => state.setAgentsView);
  const layout = layoutAgentsTab(groups, view);
  // A reveal of an agent this view hides (another bot picked, "Working" on,
  // or its group folded) widens the view; the reveal below then finds its row.
  const revealRequest = useSidebarNodeRevealRequest(props.tabId);
  const revealNodeId = revealRequest?.nodeId ?? null;
  const revealing =
    revealNodeId === null
      ? null
      : agentsViewRevealing(groups, view, revealNodeId);
  useLayoutEffect(() => {
    if (revealing !== null) setAgentsView(props.tabId, revealing);
  }, [props.tabId, revealing, setAgentsView]);
  const region = usePanelNodeReveal<HTMLDivElement>(layout.groups);
  const listId = useId();
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const open = useOpenCloudTaskChat(epicId);
  const now = useSampledNow();
  if (groups.length === 0) {
    return (
      <div
        ref={region}
        className="flex flex-col"
        data-testid="task-panel-agents"
      >
        <PanelEmpty text={NO_AGENTS_TEXT} action={null} />
      </div>
    );
  }
  return (
    <div ref={region} className="flex flex-col" data-testid="task-panel-agents">
      <AgentsFilterBar
        options={layout.options}
        bot={layout.bot}
        working={view.working}
        controls={listId}
        onPickBot={(bot) => {
          setAgentsView(props.tabId, pickAgentsBot(view, bot));
        }}
        onWorkingChange={(working) => {
          setAgentsView(props.tabId, { ...view, working });
        }}
      />
      <div id={listId} className="flex flex-col">
        {layout.groups.length === 0 ? (
          <PanelEmpty text={NO_WORKING_AGENTS_TEXT} action={null} />
        ) : (
          layout.groups.map((group) => (
            <AgentGroupView
              key={group.key}
              group={group}
              onToggle={() => {
                setAgentsView(props.tabId, toggleAgentsGroup(view, group.key));
              }}
            >
              {group.agents.map(({ row: agent, depth }) => (
                <AgentRow
                  key={agent.chat.id}
                  epicId={epicId}
                  sessionHostId={props.sessionHostId}
                  agent={agent}
                  depth={depth}
                  line={botStateLine(
                    agent.state,
                    agent.chat,
                    { byChatId },
                    now,
                  )}
                />
              ))}
              {group.cloudAgents.map(({ row: agent, depth }) => (
                <CloudAgentRowView
                  key={agent.key}
                  epicId={epicId}
                  agent={agent}
                  depth={depth}
                  time={panelTimeLabel(cloudChatLastActiveAt(agent.chat), now)}
                  onOpen={(name) => {
                    open(agent.chat, name, "side");
                  }}
                />
              ))}
            </AgentGroupView>
          ))
        )}
      </div>
    </div>
  );
}

/** A group: its folding heading, and its rows while it is open. */
function AgentGroupView(props: {
  readonly group: ShownAgentGroup;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const rowsId = useId();
  return (
    <div className="flex flex-col" data-testid="task-panel-agents-group">
      <PanelFoldingGroupHeading
        label={props.group.label}
        count={props.group.count}
        open={props.group.open}
        controls={rowsId}
        onToggle={props.onToggle}
      />
      {props.group.open ? (
        <div id={rowsId} className="flex flex-col">
          {props.children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A row set in under the agents above it: one guide line per level, each
 * under the text of the agent it hangs from, so the nesting reads at a
 * glance.
 */
function NestedRow(props: {
  readonly depth: number;
  readonly chatId: string;
  readonly powers: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="flex min-w-0"
      data-chat-id={props.chatId}
      data-chat-powers={props.powers}
      data-depth={props.depth}
    >
      {Array.from({ length: props.depth }, (_, level) => (
        <span
          key={level}
          aria-hidden
          data-testid="task-panel-agent-guide"
          className="relative w-3 shrink-0 self-stretch before:absolute before:inset-y-0 before:start-2 before:w-px before:bg-border"
        />
      ))}
      <div className="flex min-w-0 flex-1 flex-col">{props.children}</div>
    </div>
  );
}

function AgentRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly agent: TaskAgentRow;
  /** The level it is drawn at (`drawnRows`). */
  readonly depth: number;
  /** Its state line, as a bot's row says it. */
  readonly line: string;
}): ReactNode {
  const { agent } = props;
  const { chat } = agent;
  const title = displayTitle(chat.title, "agent");
  const powers = useChatRowPowers(chat.id, chat.hostId);
  const inFront = useInFrontOnCanvas([chat.id]);
  // Set aside: it does not open, and Report is all it offers, as a thread's
  // row in the Threads tab.
  if (powers === "set-aside") {
    return (
      <NestedRow depth={props.depth} chatId={chat.id} powers={powers}>
        <div
          data-testid="task-panel-agent-row"
          className="flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5"
        >
          <span className="mt-0.5 flex shrink-0 text-muted-foreground">
            <Lock className="size-3.5" aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="min-w-0 truncate text-ui-sm text-foreground">
              {title}
            </span>
            <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
              {CHAT_POWERS_ROW_LINE[powers]}
            </span>
          </span>
          <ReportIssueAction
            context={SET_ASIDE_REPORT_CONTEXT}
            presentation="icon"
            variant="muted"
            className={undefined}
          />
        </div>
      </NestedRow>
    );
  }
  const readOnly = powers !== "full";
  return (
    <NestedRow depth={props.depth} chatId={chat.id} powers={powers}>
      <PanelRow
        subtitleLines="two"
        drag={null}
        testId="task-panel-agent-row"
        nodeId={chat.id}
        lead={readOnly ? <Lock className="size-3.5" aria-hidden /> : null}
        title={title}
        bold={false}
        // Why it is read-only while the task's chats are updated, else its
        // state, in the words a bot's row uses.
        subtitle={readOnly ? CHAT_POWERS_ROW_LINE[powers] : props.line}
        right={<AgentStateMark state={agent.state} />}
        active={inFront}
        onClick={() => {
          openAgentChat(props.epicId, props.sessionHostId, chat);
        }}
      />
    </NestedRow>
  );
}

/** A bot row's own mark for the agent's state; nothing while it rests. */
function AgentStateMark(props: {
  readonly state: TaskAgentRow["state"];
}): ReactNode {
  switch (props.state.kind) {
    case "needs-you":
      return <NeedsYouDot />;
    case "working":
      return <WorkingDots />;
    case "failed":
      return <FailedIcon />;
    case "idle":
      return null;
  }
}

/**
 * An agent only the cloud lists: another of the person's computers', or a
 * teammate's, marked as theirs with the words the Bots tab marks a teammate's
 * bot with. It opens as the side list opens it, read-only where it is.
 */
function CloudAgentRowView(props: {
  readonly epicId: string;
  readonly agent: CloudAgentRow;
  /** The level it is drawn at (`drawnRows`). */
  readonly depth: number;
  readonly time: string;
  readonly onOpen: (name: string) => void;
}): ReactNode {
  const { agent } = props;
  const title = displayTitle(agent.chat.title ?? "", "agent");
  const inFront = useInFrontOnCanvas([agent.chat.identity.chatId]);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <NestedRow
      depth={props.depth}
      chatId={agent.chat.identity.chatId}
      powers={undefined}
    >
      <PanelRow
        subtitleLines={agent.unlabelled && inDrawer ? "all" : "two"}
        drag={null}
        testId="task-panel-cloud-agent-row"
        nodeId={null}
        lead={null}
        title={title}
        bold={false}
        subtitle={
          <CloudAgentLine
            epicId={props.epicId}
            agent={agent}
            inDrawer={inDrawer}
          />
        }
        right={<span>{props.time}</span>}
        active={inFront}
        onClick={() => {
          props.onOpen(title);
        }}
      />
    </NestedRow>
  );
}

/**
 * A cloud agent's mark: a teammate's as theirs, and one its own computer has
 * not labelled yet as not updated; none for another of the person's own
 * computers' labelled agent.
 */
function CloudAgentLine(props: {
  readonly epicId: string;
  readonly agent: CloudAgentRow;
  readonly inDrawer: boolean;
}): ReactNode {
  const { agent } = props;
  if (agent.theirs && agent.unlabelled) {
    return (
      <TeammateNotUpdatedLine
        epicId={props.epicId}
        chat={agent.chat}
        inDrawer={props.inDrawer}
      />
    );
  }
  if (agent.theirs) {
    return <TeammateChatLine epicId={props.epicId} chat={agent.chat} />;
  }
  if (agent.unlabelled) {
    return <NotUpdatedLine notice={null} inDrawer={props.inDrawer} />;
  }
  return null;
}
