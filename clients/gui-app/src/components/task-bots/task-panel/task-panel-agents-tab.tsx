import { use, type ReactNode } from "react";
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
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { cloudChatLastActiveAt } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { CloudAgentRow } from "./cloud-task-agents";
import type { TaskAgentRow, TaskBotSummary } from "./task-bots-model";
import { openAgentChat } from "./task-panel-open";
import { PanelEmpty, PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { TeammateLine } from "./task-panel-teammate-rows";
import { botStateLine, panelTimeLabel } from "./task-thread-state";
import {
  useOpenCloudTaskChat,
  useTeammateChatLine,
} from "./use-open-cloud-task-chat";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useTaskCloudAgents } from "./use-task-cloud-agents";
import {
  useInFrontOnCanvas,
  useOpenTaskAgentsOutsideBots,
  useOpenTaskBotAgents,
  useOpenTaskChatRows,
} from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

/** How far one level of an agent's own agents is set in. */
const DEPTH_INDENT_PX = 12;

/** What the tab says while the task has no agent, in the Threads tab's place. */
const NO_AGENTS_TEXT = "No agents yet. Bots start agents when they need help.";

/** The last group's heading, for agents under no listed bot. */
const OTHER_AGENTS_LABEL = "Agents";

/** One group of the tab: its heading, the task's own agents, and cloud-listed ones. */
interface AgentGroup {
  readonly key: string;
  readonly label: string;
  readonly agents: ReadonlyArray<TaskAgentRow>;
  readonly cloudAgents: ReadonlyArray<CloudAgentRow>;
}

/**
 * The task's agents, each group under the bot it works for: every agent chat
 * that is not archived, running or finished, the ones only the cloud lists
 * included. The person's bots come first, then a teammate's, then one last
 * group for agents under no listed bot. Read-only for a person, so the tab
 * offers no way to make one; bots make them.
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
  const region = usePanelNodeReveal<HTMLDivElement>(groups);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const open = useOpenCloudTaskChat(epicId);
  const now = useSampledNow();
  return (
    <div ref={region} className="flex flex-col" data-testid="task-panel-agents">
      {groups.length === 0 ? (
        <PanelEmpty text={NO_AGENTS_TEXT} action={null} />
      ) : (
        groups.map((group) => (
          <div key={group.key} className="flex flex-col">
            <PanelGroupHeading
              label={group.label}
              count={group.agents.length + group.cloudAgents.length}
              add={null}
              end={null}
            />
            {group.agents.map((agent) => (
              <AgentRow
                key={agent.chat.id}
                epicId={epicId}
                sessionHostId={props.sessionHostId}
                agent={agent}
                line={botStateLine(agent.state, agent.chat, { byChatId }, now)}
              />
            ))}
            {group.cloudAgents.map((agent) => (
              <CloudAgentRowView
                key={agent.key}
                epicId={epicId}
                agent={agent}
                time={panelTimeLabel(cloudChatLastActiveAt(agent.chat), now)}
                onOpen={(name) => {
                  open(agent.chat, name, "side");
                }}
              />
            ))}
          </div>
        ))
      )}
    </div>
  );
}

function AgentRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly agent: TaskAgentRow;
  /** Its state line, as a bot's row says it. */
  readonly line: string;
}): ReactNode {
  const { agent } = props;
  const { chat } = agent;
  const title = displayTitle(chat.title, "agent");
  const powers = useChatPowers(chat.id, chat.hostId);
  const inFront = useInFrontOnCanvas([chat.id]);
  const indent = { paddingInlineStart: `${agent.depth * DEPTH_INDENT_PX}px` };
  // Set aside: it does not open, and Report is all it offers, as a thread's
  // row in the Threads tab.
  if (powers === "set-aside") {
    return (
      <div
        style={indent}
        data-testid="task-panel-agent-row"
        data-chat-id={chat.id}
        data-chat-powers={powers}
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
    );
  }
  const readOnly = powers !== "full";
  return (
    <div style={indent} data-chat-id={agent.chat.id} data-chat-powers={powers}>
      <PanelRow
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
    </div>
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
  readonly time: string;
  readonly onOpen: (name: string) => void;
}): ReactNode {
  const { agent } = props;
  const title = displayTitle(agent.chat.title ?? "", "agent");
  const inFront = useInFrontOnCanvas([agent.chat.identity.chatId]);
  return (
    <div
      style={{ paddingInlineStart: `${agent.depth * DEPTH_INDENT_PX}px` }}
      data-chat-id={agent.chat.identity.chatId}
    >
      <PanelRow
        drag={null}
        testId="task-panel-cloud-agent-row"
        nodeId={null}
        lead={null}
        title={title}
        bold={false}
        subtitle={
          agent.theirs ? (
            <TheirAgentLine epicId={props.epicId} agent={agent} />
          ) : null
        }
        right={<span>{props.time}</span>}
        active={inFront}
        onClick={() => {
          props.onOpen(title);
        }}
      />
    </div>
  );
}

/** The teammate's mark on their agent's row. */
function TheirAgentLine(props: {
  readonly epicId: string;
  readonly agent: CloudAgentRow;
}): ReactNode {
  return (
    <TeammateLine line={useTeammateChatLine(props.epicId, props.agent.chat)} />
  );
}
