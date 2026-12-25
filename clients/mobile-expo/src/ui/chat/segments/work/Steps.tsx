import { memo } from "react";
import type { SFSymbol } from "expo-symbols";
import { StyleSheet, Text, View } from "react-native";
import { activityToolKind } from "@traycer/protocol/host/agent/gui/activity-step-label";
import {
  resolveToolInputDetail,
  type ToolInputDetail,
} from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import type { BackgroundTaskOutput } from "@traycer/protocol/persistence/epic/content-blocks";
import { decidedApprovalCall } from "@/components/chat/segments/request-card-text";
import { genericToolRowName } from "@/components/chat/segments/tool-row-display";
import type {
  ApprovalSegment,
  CommandSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { ToolImages } from "./Images";
import { indentedJson } from "./output";
import { Heading, Line, Note, Output, styles as shared } from "./parts";
import { endedState, toolState } from "./state";
import { useOpen } from "./store";

const symbols = {
  browser: "globe",
  hook: "link",
  read: "doc.text",
  explore: "folder",
  search: "magnifyingglass",
  edit: "pencil",
  run: "terminal",
  tool: "wrench.adjustable",
} as const satisfies Record<string, SFSymbol>;

function hasOutput(output: BackgroundTaskOutput | null): boolean {
  return (
    output !== null &&
    (output.stdout.length > 0 || output.stderr.length > 0 || output.truncated)
  );
}

/** Any call without a row of its own: its name, its input, how it went. */
export const ToolStep = memo(function ToolStep({
  segment,
}: {
  segment: ToolSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const { toolName, inputDetail, inputSummary, backgroundOutput } = segment;
  const state = toolState(segment);
  const input = resolveToolInputDetail(inputDetail, inputSummary);
  const more =
    input !== null || state === "failed" || hasOutput(backgroundOutput);
  return (
    <View>
      <Line
        symbol={symbols[activityToolKind(toolName)]}
        title={genericToolRowName(toolName)}
        detail={toolHeaderLine(toolName, inputSummary, inputDetail)}
        code
        state={state}
        from={segment.startedAt}
        figures={
          state === null &&
          (segment.backgroundTask === true || backgroundOutput !== null) ? (
            <AppText kind="footnote" tone="muted">
              Completed
            </AppText>
          ) : null
        }
        open={more ? open : null}
        onPress={more ? toggle : undefined}
      >
        <ToolBody segment={segment} input={input} failed={state === "failed"} />
      </Line>
      <Progress running={segment.isStreaming} text={segment.progress} />
      {segment.toolName !== "image_generation" &&
      segment.imageResults.length > 0 ? (
        <ToolImages images={segment.imageResults} />
      ) : null}
    </View>
  );
});

function ToolBody({
  segment,
  input,
  failed,
}: {
  segment: ToolSegment;
  input: ToolInputDetail | null;
  failed: boolean;
}) {
  const output = segment.backgroundOutput;
  const mcp = segment.toolName.startsWith("mcp__");
  return (
    <>
      {input === null ? null : <ToolInput input={input} />}
      {output !== null && output.stdout.length > 0 ? (
        <Output
          label={mcp ? "Result" : "Output"}
          language={mcp ? "json" : ""}
          text={mcp ? indentedJson(output.stdout) : output.stdout}
          failed={false}
          truncated={false}
        />
      ) : null}
      {output !== null && output.stderr.length > 0 ? (
        <Output
          label="Error output"
          text={output.stderr}
          failed
          truncated={false}
        />
      ) : null}
      {output?.truncated ? <Note>Output truncated</Note> : null}
      {failed && segment.error !== null ? (
        <Output label="Error" text={segment.error} failed truncated={false} />
      ) : null}
    </>
  );
}

const FIELD_LINE = 160;

export function ToolInput({ input }: { input: ToolInputDetail }) {
  const { colors } = useAppearance();
  if (input.kind === "command")
    return (
      <Output
        label="Input"
        text={`$ ${input.command}`}
        copied={input.command}
        language="bash"
        failed={false}
        truncated={false}
      />
    );
  const short = input.entries.filter((entry) => !isLong(entry.value));
  return (
    <>
      {short.length > 0 ? (
        <View style={shared.block}>
          <Heading>Input</Heading>
          <View style={[shared.panel, { backgroundColor: colors.surface }]}>
            {short.map((entry) => (
              <Text
                key={entry.key}
                selectable
                style={[shared.code, { color: colors.text }]}
              >
                <Text style={{ color: colors.muted }}>{entry.label} </Text>
                {entry.value}
              </Text>
            ))}
          </View>
        </View>
      ) : null}
      {input.entries
        .filter((entry) => isLong(entry.value))
        .map((entry) => (
          <Output
            key={entry.key}
            label={entry.label}
            text={entry.value}
            failed={false}
            truncated={false}
          />
        ))}
    </>
  );
}
function isLong(value: string) {
  return value.length > FIELD_LINE || value.includes("\n");
}

function Progress({
  running,
  text,
}: {
  running: boolean;
  text: string | null;
}) {
  if (!running || !text) return null;
  return (
    <AppText
      kind="footnote"
      tone="muted"
      numberOfLines={1}
      style={styles.progress}
    >
      {text}
    </AppText>
  );
}

/** A shell command. The computer keeps its exit code and not its output. */
export const CommandStep = memo(function CommandStep({
  segment,
}: {
  segment: CommandSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const { command, cwd, exitCode, isStreaming, stopped } = segment;
  const failed = !stopped && exitCode !== null && exitCode !== 0;
  return (
    <View>
      <Line
        symbol="terminal"
        title={isStreaming ? "Running" : "Ran"}
        detail={command}
        code
        state={isStreaming ? "running" : endedState(segment.endState, stopped)}
        from={segment.startedAt}
        figures={
          isStreaming || stopped || exitCode === null ? null : (
            <AppText
              kind="footnote"
              tone={failed ? "error" : "muted"}
              style={shared.figures}
            >
              {`exit ${exitCode}`}
            </AppText>
          )
        }
        open={open}
        onPress={toggle}
      >
        <Output
          label="Command"
          text={`$ ${command}`}
          copied={command}
          language="bash"
          failed={false}
          truncated={false}
        />
        {cwd ? <Note>{`In ${cwd}`}</Note> : null}
      </Line>
      <Progress running={isStreaming} text={segment.progress} />
    </View>
  );
});

/** A request that was already answered, kept as one line of the record. */
export const ApprovalStep = memo(function ApprovalStep({
  segment,
}: {
  segment: ApprovalSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const { colors } = useAppearance();
  const { decision, inputDetail } = segment;
  const call = decidedApprovalCall(segment);
  const verdict: { symbol: SFSymbol; title: string; color: string } =
    decision === null
      ? { symbol: "hand.raised", title: "Requested", color: colors.muted }
      : decision.approved
        ? { symbol: "checkmark", title: "Allowed once", color: colors.success }
        : { symbol: "xmark", title: "Denied", color: colors.error };
  return (
    <Line
      symbol={verdict.symbol}
      tint={verdict.color}
      title={verdict.title}
      detail={call}
      code
      open={open}
      onPress={toggle}
    >
      <ToolInput input={inputDetail ?? { kind: "command", command: call }} />
      {decision?.reason ? (
        <AppText kind="subhead">{decision.reason}</AppText>
      ) : null}
      {decision !== null && !decision.approved ? (
        <Note>It did not run.</Note>
      ) : null}
    </Line>
  );
});

const styles = StyleSheet.create({
  progress: { paddingLeft: 25, paddingBottom: 6 },
});
