import { memo } from "react";
import type { ChatActivityTimelineItem } from "@/components/chat/chat-activity-groups";
import type { ItemProps } from "../types";
import { BackgroundEvents } from "./Events";
import { BrowserSession } from "./BrowserSession";
import { Changes } from "./Changes";
import { Compaction } from "./Compaction";
import { FileStep } from "./FileChange";
import { ActivityGroup } from "./Group";
import { Plan, Todos } from "./Planning";
import { SandboxGroup } from "./Sandbox";
import { WorkerSkills } from "./Skills";
import { ToolCall } from "./Step";
import { ApprovalStep, CommandStep } from "./Steps";
import { SubagentStep } from "./Subagent";
import { ThinkingStep } from "./Thinking";

export { AgentMessage } from "./Messages";
export { TurnFooter, WorkingRow } from "./Turn";

/** What the agent did, as rows of an activity log. */
export const WorkItem = memo(function WorkItem({
  item,
  turn,
}: ItemProps<ChatActivityTimelineItem>) {
  switch (item.kind) {
    case "activity_group":
      return <ActivityGroup group={item.group} />;
    case "promoted_subagent":
      return <SubagentStep segment={item.segment} />;
    case "sandbox_group":
      return <SandboxGroup segments={item.segments} />;
    case "worker_skills":
      return <WorkerSkills id={item.id} segments={item.segments} />;
    case "segment":
      break;
  }
  const { segment } = item;
  switch (segment.kind) {
    case "tool":
      return <ToolCall segment={segment} alone />;
    case "command":
      return <CommandStep segment={segment} />;
    case "reasoning":
      return <ThinkingStep segment={segment} />;
    case "subagent":
      return <SubagentStep segment={segment} />;
    case "approval":
      return <ApprovalStep segment={segment} />;
    case "file_change":
      return <FileStep segment={segment} />;
    case "file_change_group":
      return <Changes segment={segment} />;
    case "todo":
      return <Todos segment={segment} />;
    case "plan":
      return <Plan segment={segment} />;
    case "compaction":
      return <Compaction segment={segment} />;
    case "autonomous_resume":
      return (
        <BackgroundEvents segment={segment} background={turn.background} />
      );
    case "text":
      return segment.browserSession === undefined ? null : (
        <BrowserSession session={segment.browserSession} />
      );
    default:
      return null;
  }
});
