import type { SFSymbol } from "expo-symbols";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { isShellDelivery } from "@/components/chat/chat-monitor-delivery";
import { formatWorkedFor } from "@/lib/format-duration";
import { managedCommandNoun } from "@/lib/managed-commands/managed-command-copy";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import type {
  BackgroundEventEnding,
  FoldedBackgroundEvent,
  MessageSegment,
} from "@/stores/composer/chat-store";
import type { AutonomousResumeTrigger } from "@traycer/protocol/persistence/epic/content-blocks";
import { request } from "../../../create/creation";
import { AppText } from "../../../parts";
import { useTranscript } from "../context";
import type { TurnBackground } from "./background";
import { Heading, Line, More, Note, Output, Prose, Rail } from "./parts";
import { ReadCache, useRead } from "./reads";
import { useOpen } from "./store";

type ResumeSegment = Extract<MessageSegment, { kind: "autonomous_resume" }>;

/** The background events a turn started from, or received while it ran. */
export const BackgroundEvents = memo(function BackgroundEvents({
  segment,
  background,
}: {
  segment: ResumeSegment;
  background: TurnBackground | null;
}) {
  const own = background?.segmentId === segment.id ? background : null;
  return (
    <View>
      {segment.triggers.map((trigger, index) => {
        const last = index === segment.triggers.length - 1 ? own : null;
        const id = `${segment.id}:${index}`;
        return (
          <EventLine
            key={id}
            id={id}
            trigger={trigger}
            ending={last?.ending ?? null}
            folded={last?.folded ?? NONE}
          />
        );
      })}
    </View>
  );
});

const NONE: readonly FoldedBackgroundEvent[] = [];
/** About what a row shows of an event before it is cut. */
const LINE_LENGTH = 28;

function EventLine({
  id,
  trigger,
  ending,
  folded,
}: {
  id: string;
  trigger: AutonomousResumeTrigger;
  ending: BackgroundEventEnding | null;
  folded: readonly FoldedBackgroundEvent[];
}) {
  const [open, toggle] = useOpen(id);
  const goal = trigger.codexGoal;
  const shell = isShellDelivery(trigger);
  const summary = goal === undefined && !shell ? trigger.summary.trim() : "";
  const whole = goal?.objective ?? (shell ? deliveredText(trigger) : "");
  const body = goal === undefined && hasBody(trigger);
  const more = body || folded.length > 0 || whole.length > LINE_LENGTH;
  const after = [
    ending === null ? null : endingWords(ending),
    folded.length === 0 ? null : foldedWords(folded, ending === null),
  ].filter((part) => part !== null);
  return (
    <View>
      <Line
        symbol={goal === undefined ? symbolOf(trigger) : "target"}
        title={goal === undefined ? titleOf(trigger) : "Goal"}
        detail={
          goal === undefined
            ? shell
              ? whole
              : collapseToSingleLine(subjectOf(trigger))
            : collapseToSingleLine(goal.objective)
        }
        state={
          trigger.live || trigger.status === "completed"
            ? null
            : trigger.status === "failed"
              ? "failed"
              : "stopped"
        }
        open={more ? open : null}
        onPress={more ? toggle : undefined}
      >
        {whole.length > LINE_LENGTH ? (
          <AppText kind="subhead" tone="muted" selectable style={styles.whole}>
            {whole}
          </AppText>
        ) : null}
        {body ? <EventBody trigger={trigger} /> : null}
        {folded.length > 0 ? (
          <Rail>
            {folded.map((event) => (
              <FoldedLine key={event.key} event={event} />
            ))}
          </Rail>
        ) : null}
      </Line>
      {summary !== "" && !open ? (
        <AppText
          kind="subhead"
          tone="muted"
          numberOfLines={2}
          style={styles.under}
        >
          {collapseToSingleLine(summary.slice(0, 600))}
        </AppText>
      ) : null}
      {after.length > 0 ? (
        <AppText kind="footnote" tone="muted" style={styles.under}>
          {after.join(" · ")}
        </AppText>
      ) : null}
    </View>
  );
}

function FoldedLine({ event }: { event: FoldedBackgroundEvent }) {
  const [open, toggle] = useOpen(event.key);
  const { trigger, ending } = event;
  const body = hasBody(trigger);
  return (
    <Line
      quiet
      symbol={symbolOf(trigger)}
      title={foldedText(trigger)}
      figures={
        <AppText kind="footnote" tone="muted">
          {endingWords(ending)}
        </AppText>
      }
      open={body ? open : null}
      onPress={body ? toggle : undefined}
    >
      <EventBody trigger={trigger} />
    </Line>
  );
}

function EventBody({ trigger }: { trigger: AutonomousResumeTrigger }) {
  if (trigger.kind === "subagent")
    return (
      <View style={styles.part}>
        <Heading>Result</Heading>
        <Prose title="Result" text={trigger.summary} />
      </View>
    );
  if (trigger.outputFile === null) return <Note>Output file unavailable.</Note>;
  return <EventOutput file={trigger.outputFile} />;
}

const OUTPUT_LIMIT = 500_000;

interface FileText {
  readonly content: string;
  readonly truncated: boolean;
}

const outputs = new ReadCache<FileText>({
  limit: 2_000_000,
  weigh: (file) => file.content.length + 100,
  fresh: () => 30_000,
});

/** The output file a finished command left on the chat's computer. */
function EventOutput({
  file,
}: {
  file: NonNullable<AutonomousResumeTrigger["outputFile"]>;
}) {
  const { computer } = useTranscript();
  const { remote } = computer;
  const [state, retry] = useRead(
    outputs,
    `${remote?.hostId}:${file.workspacePath}:${file.filePath}`,
    async () => {
      if (remote === null) throw new Error("Not connected");
      const reply = await request(remote, "workspace.readFile", {
        workspacePath: file.workspacePath,
        filePath: file.filePath,
        maxBytes: OUTPUT_LIMIT,
      });
      if (reply.error !== null) throw new Error(reply.error);
      return { content: reply.content ?? "", truncated: reply.truncated };
    },
  );
  if (state.status === "loading") return <Note>Fetching output…</Note>;
  if (state.status === "failed")
    return (
      <View style={styles.part}>
        <AppText kind="footnote" tone="error">
          {state.message}
        </AppText>
        <More label="Retry" onPress={retry} />
      </View>
    );
  const { content, truncated } = state.value;
  if (content === "") return <Note>No output.</Note>;
  return (
    <Output
      label="Output"
      text={content}
      failed={false}
      truncated={truncated}
    />
  );
}

function hasBody(trigger: AutonomousResumeTrigger): boolean {
  return (
    !isShellDelivery(trigger) &&
    (trigger.kind === "subagent" || trigger.outputFile !== null)
  );
}

function subjectOf(trigger: AutonomousResumeTrigger): string {
  return trigger.mcp === null
    ? trigger.title
    : `${trigger.mcp.serverName} · ${trigger.mcp.toolName}`;
}

function deliveryOf(trigger: AutonomousResumeTrigger): string {
  return collapseToSingleLine(
    trigger.summary.replace(/^still running\s*(?:[-–—·:]\s*)?/i, ""),
  );
}

/** What a shell or a monitor reported, after its name. */
function deliveredText(trigger: AutonomousResumeTrigger): string {
  return [collapseToSingleLine(subjectOf(trigger)), deliveryOf(trigger)]
    .filter(Boolean)
    .join(" · ");
}

function foldedText(trigger: AutonomousResumeTrigger): string {
  const title = collapseToSingleLine(subjectOf(trigger));
  if (isShellDelivery(trigger)) return deliveryOf(trigger) || title;
  const summary = collapseToSingleLine(trigger.summary);
  return summary === "" ? title : `${title} · ${summary}`;
}

const wakeTitles = {
  completed: "Woke on schedule",
  failed: "Scheduled wake failed",
  stopped: "Scheduled wake canceled",
};
const nouns = {
  command: "Command",
  monitor: "Monitor",
  subagent: "Subagent",
  wakeup: "Wake",
};

function titleOf(trigger: AutonomousResumeTrigger): string {
  const { kind, live, managedCommand, mcp, status } = trigger;
  if (kind === "wakeup") return wakeTitles[status];
  const noun =
    managedCommand !== null
      ? managedCommandNoun(managedCommand.monitoring)
      : mcp !== null
        ? "MCP tool"
        : nouns[kind];
  if (live) return `${noun} update`;
  return `${mcp !== null && managedCommand === null ? "Background " : ""}${noun} ${status}`;
}

function symbolOf(trigger: AutonomousResumeTrigger): SFSymbol {
  if (trigger.live) {
    if (trigger.managedCommand === null) return "waveform.path.ecg";
    return trigger.managedCommand.monitoring ? "eye" : "terminal";
  }
  if (trigger.status !== "completed") return "xmark.circle";
  return trigger.kind === "wakeup" ? "alarm" : "checkmark.circle";
}

function endingWords(ending: BackgroundEventEnding): string {
  return ending.kind === "no-reply"
    ? `No reply · ${formatWorkedFor(ending.elapsedMs)}`
    : "Agent not resumed";
}

function foldedWords(
  folded: readonly FoldedBackgroundEvent[],
  sayNoReply: boolean,
): string {
  const noun = folded.every(({ trigger }) => trigger.kind === "wakeup")
    ? "wake"
    : folded.every(({ trigger }) => trigger.live)
      ? "update"
      : "event";
  const count = `${folded.length} earlier ${noun}${folded.length === 1 ? "" : "s"}`;
  return sayNoReply && folded.every(({ ending }) => ending.kind === "no-reply")
    ? `${count}, no reply`
    : count;
}

const styles = StyleSheet.create({
  whole: { marginLeft: 25 },
  under: { paddingLeft: 25, paddingBottom: 6 },
  part: { gap: 4 },
});
