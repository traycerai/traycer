import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  buildChatActivityTimeline,
  type ChatActivityTimelineItem,
} from "@/components/chat/chat-activity-groups";
import { formatTokens } from "@/components/chat/context-usage";
import { transcriptErrorText } from "@/components/chat/segments/error-row-words";
import {
  cleanSubagentNotificationText,
  type ProgressUpdateItem,
  subagentHasChildText,
  subagentProgressItems,
} from "@/components/chat/segments/subagent-display";
import {
  firstLineOf,
  genericToolRowName,
} from "@/components/chat/segments/tool-row-display";
import { formatClockDuration } from "@/lib/format-duration";
import { useRegionShown } from "@/lib/layout-overrides";
import type {
  MessageSegment,
  SubagentChildSegment,
  SubagentSegment,
} from "@/stores/composer/chat-store";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import type { WorkflowMeta } from "@traycer/protocol/persistence/epic/content-blocks";
import { AppText } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { plainText } from "../../parse-markdown";
import { useCarryTranscript } from "../context";
import { ProviderNotice } from "../cards/Notice";
import { ActivityGroup } from "./Group";
import { ToolImages } from "./Images";
import { Paged } from "./Paged";
import { Heading, Line, More, Note, Prose, Rail } from "./parts";
import { SandboxGroup } from "./Sandbox";
import { ToolCall } from "./Step";
import { endedState } from "./state";
import { ApprovalStep, CommandStep } from "./Steps";
import { FileStep } from "./FileChange";
import { ThinkingStep } from "./Thinking";
import { useOpen } from "./store";
import { SubagentPage } from "./SubagentPage";

const NONE: ReadonlySet<string> = new Set();

/** A helper the agent ran inside its own turn. */
export const SubagentStep = memo(function SubagentStep({
  segment,
}: {
  segment: SubagentSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const { isStreaming, workflowMeta } = segment;
  const name =
    cleanSubagentNotificationText(segment.name) ??
    (workflowMeta === null ? "Subagent" : "Workflow");
  const kind =
    workflowMeta === null
      ? cleanSubagentNotificationText(segment.agentType)
      : "Workflow";
  const line =
    workflowMeta === null
      ? latestLine(segment)
      : (shownResult(segment) ??
        workflowLine(workflowMeta) ??
        (isStreaming ? "Starting…" : null));
  return (
    <View>
      <Line
        symbol={
          workflowMeta === null
            ? "person.2"
            : "point.3.connected.trianglepath.dotted"
        }
        title={name}
        detail={kind === null || kind === name ? null : kind}
        state={
          isStreaming
            ? "running"
            : endedState(segment.endState, segment.stopped)
        }
        from={segment.startedAt}
        totalMs={segment.durationMs}
        open={open}
        onPress={toggle}
      >
        <SubagentDetails segment={segment} name={name} />
      </Line>
      {open || line === null ? null : (
        <AppText
          kind="footnote"
          tone="muted"
          numberOfLines={isStreaming ? 1 : 2}
          style={styles.line}
        >
          {line}
        </AppText>
      )}
      {segment.toolImageResults.length > 0 ? (
        <ToolImages images={segment.toolImageResults} />
      ) : null}
    </View>
  );
});

function SubagentDetails({
  segment,
  name,
}: {
  segment: SubagentSegment;
  name: string;
}) {
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  return (
    <>
      <SubagentTask segment={segment} />
      <Entries entries={segment.children} running={segment.isStreaming} />
      <SubagentAnswer segment={segment} />
      {segment.children.length > 0 ? (
        <More
          label="Open as an agent"
          onPress={() =>
            navigator.push({
              title: name,
              render: () => carry(<SubagentPage opened={segment} />),
            })
          }
        />
      ) : null}
    </>
  );
}

const TASK_LIMIT = 500;

/** What a helper was asked and how far it says it is. */
export function SubagentTask({ segment }: { segment: SubagentSegment }) {
  const { children, isStreaming, progressUpdates, workflowMeta } = segment;
  const progress = useMemo(
    () => subagentProgressItems(progressUpdates, children),
    [progressUpdates, children],
  );
  if (workflowMeta !== null)
    return <WorkflowWork meta={workflowMeta} running={isStreaming} />;
  const task = cleanSubagentNotificationText(segment.task);
  return (
    <>
      {task === null ? null : (
        <View style={styles.part}>
          <Heading>Task</Heading>
          <Prose title="Task" text={task} limit={TASK_LIMIT} />
        </View>
      )}
      <Progress
        items={progress}
        waiting={isStreaming && children.length === 0}
      />
    </>
  );
}

/** What a helper answered, unless its transcript already ends with it. */
export function SubagentAnswer({ segment }: { segment: SubagentSegment }) {
  const { durationMs, isStreaming, workflowMeta } = segment;
  const result = shownResult(segment);
  return (
    <>
      {result === null ? null : (
        <View style={styles.part}>
          <Heading>Result</Heading>
          <Prose title="Result" text={result} />
        </View>
      )}
      {workflowMeta !== null && segment.result !== null && !isStreaming ? (
        <WorkflowTotals meta={workflowMeta} durationMs={durationMs} />
      ) : null}
    </>
  );
}

const PROGRESS_PAGE = 20;

function Progress({
  items,
  waiting,
}: {
  items: readonly ProgressUpdateItem[];
  waiting: boolean;
}) {
  if (items.length === 0) return waiting ? <Note>Starting…</Note> : null;
  return (
    <View style={styles.part}>
      <Heading>Progress</Heading>
      <Paged items={items} idOf={({ key }) => key} size={PROGRESS_PAGE} fromEnd>
        {(item) => (
          <AppText kind="footnote" tone="muted">
            {item.text}
          </AppText>
        )}
      </Paged>
    </View>
  );
}

function WorkflowWork({
  meta,
  running,
}: {
  meta: WorkflowMeta;
  running: boolean;
}) {
  return (
    <>
      {meta.intent === null ? null : (
        <View style={styles.part}>
          <Heading>Intent</Heading>
          <AppText kind="subhead">{meta.intent}</AppText>
        </View>
      )}
      {meta.activity.length > 0 || running ? (
        <View style={styles.part}>
          <Heading>Activity</Heading>
          {meta.activity.length === 0 ? <Note>Starting…</Note> : null}
          <Paged
            items={meta.activity}
            idOf={(_, index) => String(index)}
            size={PROGRESS_PAGE}
            fromEnd
          >
            {(entry) => (
              <AppText
                kind="footnote"
                tone={entry.kind === "phase" ? "text" : "muted"}
                weight={entry.kind === "phase" ? "600" : undefined}
              >
                {entry.text}
              </AppText>
            )}
          </Paged>
        </View>
      ) : null}
    </>
  );
}

function WorkflowTotals({
  meta,
  durationMs,
}: {
  meta: WorkflowMeta;
  durationMs: number | null;
}) {
  const { agentsFinished, totalTokens } = meta;
  const parts = [
    agentsFinished === null
      ? null
      : `${agentsFinished} agent${agentsFinished === 1 ? "" : "s"} run`,
    totalTokens === null ? null : `${formatTokens(totalTokens)} tokens`,
    durationMs === null
      ? null
      : formatClockDuration(Math.max(1, Math.floor(durationMs / 1000))),
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : <Note>{parts.join(" · ")}</Note>;
}

function idOfEntry(item: ChatActivityTimelineItem): string {
  return "segment" in item ? item.segment.id : item.id;
}

/** The newest of a helper's own transcript, grouped as the main one is. */
function Entries({
  entries,
  running,
}: {
  entries: readonly SubagentChildSegment[];
  running: boolean;
}) {
  const timeline = useTimeline(entries, running);
  if (timeline.length === 0) return null;
  return (
    <Rail>
      <Paged items={timeline} idOf={idOfEntry} size={12} fromEnd>
        {(item) => <Entry item={item} />}
      </Paged>
    </Rail>
  );
}

export function useTimeline(
  entries: readonly SubagentChildSegment[],
  running: boolean,
) {
  const hideReasoning = !useRegionShown("thinking");
  return useMemo(
    () =>
      buildChatActivityTimeline(entries, {
        turnState: running ? "active" : "complete",
        promotedToolBlockIds: NONE,
        hideReasoning,
      }),
    [entries, running, hideReasoning],
  );
}

export const Entry = memo(function Entry({
  item,
}: {
  item: ChatActivityTimelineItem;
}) {
  switch (item.kind) {
    case "activity_group":
      return <ActivityGroup group={item.group} />;
    case "promoted_subagent":
      return <SubagentStep segment={item.segment} />;
    case "sandbox_group":
      return <SandboxGroup segments={item.segments} />;
    case "worker_skills":
      return null;
    case "segment":
      return <LooseEntry segment={item.segment} />;
  }
});

/** The entries a run never holds: prose, notices, errors. */
function LooseEntry({ segment }: { segment: MessageSegment }) {
  switch (segment.kind) {
    case "text":
      return (
        <View style={styles.text}>
          <Prose title="Message" text={segment.markdown} />
        </View>
      );
    case "tool":
      return <ToolCall segment={segment} alone />;
    case "command":
      return <CommandStep segment={segment} />;
    case "file_change":
      return <FileStep segment={segment} />;
    case "reasoning":
      return <ThinkingStep segment={segment} />;
    case "subagent":
      return <SubagentStep segment={segment} />;
    case "approval":
      return <ApprovalStep segment={segment} />;
    case "provider_notice":
      return <ProviderNotice segment={segment} />;
    case "error":
      return (
        <Line
          symbol="exclamationmark.circle"
          title={transcriptErrorText(segment)
            .split("\n")
            .filter((line) => line !== "")
            .join(" · ")}
          state="failed"
        />
      );
    default:
      return null;
  }
}

function shownResult(segment: SubagentSegment): string | null {
  return subagentHasChildText(segment.children) ? null : segment.result;
}

function workflowLine(meta: WorkflowMeta): string | null {
  const latest = (kind: "phase" | "label") =>
    meta.activity.findLast((entry) => entry.kind === kind)?.text ?? null;
  const label = latest("label");
  const parts = [
    latest("phase"),
    label === null ? null : `working on ${label}`,
    meta.agentsFinished === null || meta.agentsStarted === null
      ? null
      : `${meta.agentsFinished} / ${meta.agentsStarted} agents done`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/** What a closed row says of a helper: its answer, or its latest step. */
function latestLine(segment: SubagentSegment): string | null {
  const result = shownResult(segment);
  if (result !== null) return openingLine(result);
  const progress = subagentProgressItems(
    segment.progressUpdates,
    segment.children,
  ).at(-1);
  if (progress !== undefined) return progress.text;
  for (let at = segment.children.length - 1; at >= 0; at -= 1) {
    const line = childLine(segment.children[at]);
    if (line !== null) return line;
  }
  return segment.isStreaming ? "Starting…" : null;
}

/** The first line of written text, without its markdown. */
function openingLine(text: string): string | null {
  return firstLineOf(plainText(text.trimStart().slice(0, 600)));
}

function childLine(child: SubagentChildSegment): string | null {
  switch (child.kind) {
    case "tool": {
      const name = genericToolRowName(child.toolName);
      const line = toolHeaderLine(
        child.toolName,
        child.inputSummary,
        child.inputDetail,
      );
      return line === null ? name : `${name} · ${line}`;
    }
    case "file_change":
      return child.filePath;
    case "command":
      return firstLineOf(child.command);
    case "text":
      return openingLine(child.markdown);
    case "subagent":
      return cleanSubagentNotificationText(child.name) ?? "Subagent";
    case "provider_notice":
      return firstLineOf(child.title);
    case "error":
      return firstLineOf(child.message);
    case "reasoning":
      return null;
  }
}

const styles = StyleSheet.create({
  line: { paddingLeft: 25, paddingBottom: 6 },
  part: { gap: 4 },
  text: { paddingVertical: 6 },
});
