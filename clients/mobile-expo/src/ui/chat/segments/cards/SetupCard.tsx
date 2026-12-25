import { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type {
  SetupCardViewModel,
  SetupCardWorkspace,
} from "@/components/chat/segments/setup-card-segment";
import { AppText, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { openSetupTerminal } from "../../../tools/terminal";
import { useTranscript, useTranscriptState } from "../context";
import { LiveClock } from "../work/parts";
import { CardButton, commit, refused, useCardColors } from "./kit";
import { QuietRow } from "./QuietRow";
import {
  creationState,
  isLive,
  notCreated,
  setupDetail,
  setupState,
  setupTitle,
  useRunningTerminals,
  useSetupRetry,
} from "./setup";

type State = SetupCardWorkspace["state"];

/** The worktrees this chat works in, being made ready on the computer. */
export function SetupCard({ model }: { model: SetupCardViewModel }) {
  const colors = useCardColors();
  const { holdPlace } = useTranscript();
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (model.workspaces.length === 0) return null;
  const { state } = model.aggregate;
  const open = chosen ?? state === "failed";
  const detail = setupDetail(model);
  return (
    <View>
      <QuietRow
        icon={<Mark state={state} active={model.isActive} />}
        hint={null}
        press={() => {
          holdPlace();
          setChosen(!open);
        }}
        open={open}
      >
        <View style={styles.title}>
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            style={styles.shrink}
          >
            <AppText
              kind="footnote"
              style={{
                color: state === "failed" ? colors.danger : colors.text,
              }}
            >
              {setupTitle(model)}
            </AppText>
            {detail === "" ? null : ` · ${detail}`}
          </AppText>
          {isLive(model) ? (
            <LiveClock from={model.createdAt} pausedMs={0} pausedSince={null} />
          ) : null}
        </View>
      </QuietRow>
      {open ? <Workspaces model={model} /> : null}
    </View>
  );
}

function Workspaces({ model }: { model: SetupCardViewModel }) {
  const colors = useCardColors();
  const { retrying, refusal, retry } = useSetupRetry(model);
  const running = useRunningTerminals(
    model.aggregate.epicId,
    model.aggregate.state,
  );
  return (
    <View style={[styles.panel, { backgroundColor: colors.fill }]}>
      {model.workspaces.map((workspace, index) => (
        <View key={workspace.workspacePath}>
          {index === 0 ? null : (
            <View
              style={[styles.hairline, { backgroundColor: colors.hairline }]}
            />
          )}
          <Workspace
            workspace={workspace}
            active={model.isActive}
            running={running}
            retrying={retrying}
            retry={() => {
              commit();
              void retry(workspace).then((taken) => {
                if (!taken) refused();
              });
            }}
          />
        </View>
      ))}
      {refusal === null ? null : (
        <AppText
          kind="footnote"
          selectable
          accessibilityRole="alert"
          style={{ color: colors.danger }}
        >
          {refusal}
        </AppText>
      )}
    </View>
  );
}

function Workspace({
  workspace,
  active,
  running,
  retrying,
  retry,
}: {
  workspace: SetupCardWorkspace;
  active: boolean;
  running: ReadonlySet<string> | null;
  retrying: string | null;
  retry: () => void;
}) {
  const colors = useCardColors();
  const navigator = useNavigator();
  const { computer, taskId } = useTranscript();
  const { canAct } = useTranscriptState();
  const { state, branch, worktreePath, terminalSessionId, workspacePath } =
    workspace;
  const uncreated = notCreated(workspace);
  const hostId = computer.remote?.hostId ?? null;
  const ended =
    running !== null &&
    terminalSessionId !== null &&
    !running.has(terminalSessionId);
  const failed = state === "failed";
  return (
    <View style={styles.workspace}>
      {branch || worktreePath ? (
        <View>
          {branch ? (
            <AppText kind="subhead" weight="600" numberOfLines={1} selectable>
              {branch}
            </AppText>
          ) : null}
          {worktreePath ? (
            <AppText
              kind="footnote"
              tone="muted"
              numberOfLines={1}
              ellipsizeMode="head"
              selectable
            >
              {worktreePath}
            </AppText>
          ) : null}
        </View>
      ) : workspace.label === "" ? null : (
        <AppText kind="footnote" tone="muted" numberOfLines={1}>
          {workspace.label}
        </AppText>
      )}
      <Step
        state={creationState(workspace)}
        active={active}
        words="Creating worktree"
      />
      <Step
        state={setupState(workspace)}
        active={active && !uncreated && state !== "creating"}
        words={
          failed && workspace.setupExitCode !== null
            ? `Setting up worktree (exit ${workspace.setupExitCode})`
            : "Setting up worktree"
        }
      />
      {failed && workspace.errorMessage !== null ? (
        <AppText kind="footnote" selectable style={{ color: colors.danger }}>
          {workspace.errorMessage}
        </AppText>
      ) : null}
      <View style={styles.buttons}>
        {terminalSessionId && hostId !== null ? (
          <CardButton
            label={ended ? "Setup terminal session ended" : "Open terminal"}
            look="secondary"
            busy={false}
            disabled={ended}
            symbol={null}
            press={() =>
              openSetupTerminal(
                navigator,
                computer,
                { id: taskId, title: "" },
                {
                  hostId,
                  terminalId: terminalSessionId,
                  title: "Terminal",
                },
              )
            }
          />
        ) : null}
        {(failed || state === "cancelled") && canAct ? (
          <CardButton
            label={uncreated ? "Retry creation" : "Retry setup"}
            look="secondary"
            busy={retrying === workspacePath}
            disabled={retrying !== null}
            symbol={{ name: "arrow.clockwise", fallback: "rotate-cw" }}
            press={retry}
          />
        ) : null}
      </View>
    </View>
  );
}

function Step({
  state,
  active,
  words,
}: {
  state: State;
  active: boolean;
  words: string;
}) {
  return (
    <View style={styles.step}>
      <View style={styles.mark}>
        <Mark state={state} active={active} />
      </View>
      <AppText kind="subhead" style={styles.shrink}>
        {words}
      </AppText>
    </View>
  );
}

function Mark({ state, active }: { state: State; active: boolean }) {
  const colors = useCardColors();
  if (state === "ready")
    return <Symbol name="checkmark" size={13} color={colors.success} />;
  if (state === "failed" || state === "cancelled")
    return (
      <Symbol
        name="xmark"
        size={13}
        color={state === "failed" ? colors.danger : colors.muted}
      />
    );
  if (active) return <ActivityIndicator size="small" color={colors.muted} />;
  return <View style={[styles.dot, { backgroundColor: colors.muted }]} />;
}

const styles = StyleSheet.create({
  title: { flexDirection: "row", alignItems: "center", gap: 8 },
  shrink: { flexShrink: 1 },
  panel: {
    borderRadius: 21,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  hairline: { height: StyleSheet.hairlineWidth, marginBottom: 12 },
  workspace: { gap: 8 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  step: { flexDirection: "row", alignItems: "center", gap: 8 },
  mark: { width: 18, alignItems: "center" },
  dot: { width: 6, height: 6, borderRadius: 3, opacity: 0.6 },
});
