import type { ReactNode } from "react";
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
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { TaskAgentRow, TaskBotSummary } from "./task-bots-model";
import { openAgentChat } from "./task-panel-open";
import { PanelEmpty, PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { botStateLine } from "./task-thread-state";
import { useInFrontOnCanvas, useOpenTaskBotAgents } from "./use-task-bots";

/** How far one level of an agent's own agents is set in. */
const DEPTH_INDENT_PX = 12;

/**
 * The task's agents, each group under the bot it works for: every agent chat
 * that is not archived, running or finished. Read-only for a person, so the
 * tab offers no way to make one; bots make them.
 */
export function TaskPanelAgentsTab(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const groups = useOpenTaskBotAgents(props.epicId, props.bots).filter(
    (group) => group.agents.length > 0,
  );
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const now = useSampledNow();
  return (
    <div className="flex flex-col" data-testid="task-panel-agents">
      {groups.length === 0 ? (
        <PanelEmpty text={null} action={null} />
      ) : (
        groups.map(({ bot, agents }) => (
          <div key={bot.id} className="flex flex-col">
            <PanelGroupHeading
              label={displayTitle(bot.title, "bot")}
              count={agents.length}
              add={null}
              end={null}
            />
            {agents.map((agent) => (
              <AgentRow
                key={agent.chat.id}
                epicId={props.epicId}
                tabId={props.tabId}
                sessionHostId={props.sessionHostId}
                agent={agent}
                line={botStateLine(agent.state, agent.chat, { byChatId }, now)}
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
  readonly tabId: string;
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
          openAgentChat(props.tabId, props.sessionHostId, chat);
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
