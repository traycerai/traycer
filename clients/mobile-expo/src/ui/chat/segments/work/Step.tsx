import { memo } from "react";
import type { ActivityGroupDetailSegment } from "@/components/chat/chat-activity-groups";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { McpApp } from "./app/McpApp";
import { BackgroundEvents } from "./Events";
import { FileStep } from "./FileChange";
import { GeneratedImage } from "./Images";
import { SentMessage } from "./Messages";
import { sameSegment } from "./same";
import { RestartedShell, StartedShell } from "./Shell";
import { SkillLine } from "./Skills";
import { ApprovalStep, CommandStep, ToolStep } from "./Steps";
import { SubagentStep } from "./Subagent";
import { ThinkingStep } from "./Thinking";

/** One step inside an open run. */
export const Step = memo(function Step({
  segment,
}: {
  segment: ActivityGroupDetailSegment;
}) {
  switch (segment.kind) {
    case "reasoning":
      return <ThinkingStep segment={segment} />;
    case "command":
      return <CommandStep segment={segment} />;
    case "file_change":
      return <FileStep segment={segment} />;
    case "approval":
      return <ApprovalStep segment={segment} />;
    case "subagent":
      return <SubagentStep segment={segment} />;
    case "autonomous_resume":
      return <BackgroundEvents segment={segment} background={null} />;
    case "tool":
      return <ToolCall segment={segment} alone={false} />;
  }
}, sameSegment);

/** A tool call, by what it did. `alone` is a call outside any run. */
export function ToolCall({
  segment,
  alone,
}: {
  segment: ToolSegment;
  alone: boolean;
}) {
  if (alone && segment.toolName === "image_generation")
    return <GeneratedImage segment={segment} />;
  if (segment.agentMessageSend !== null)
    return <SentMessage segment={segment} send={segment.agentMessageSend} />;
  if (segment.skillChange !== undefined)
    return <SkillLine id={segment.id} change={segment.skillChange} />;
  const shell = segment.managedCommand;
  if (shell !== null)
    return shell.event === "restarted" ? (
      <RestartedShell segment={segment} restart={shell} />
    ) : (
      <StartedShell segment={segment} start={shell} />
    );
  if (segment.mcpApp !== null)
    return <McpApp segment={segment} app={segment.mcpApp} />;
  return <ToolStep segment={segment} />;
}
