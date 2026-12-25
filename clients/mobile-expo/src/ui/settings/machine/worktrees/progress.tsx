import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from "react-native";
import type { WorktreeDeleteBatchPhase } from "@traycer/protocol/host/worktree-delete-batch-stream";
import {
  formatTeardownActors,
  type FormattedTeardownActor,
} from "@/lib/worktree/teardown-holder-copy";
import { useAppearance } from "../../../appearance";
import { AppText, haptic, PrimaryButton } from "../../../parts";
import { Group, Row, Symbol, useGrouped, type Remote } from "../../controls";
import { useSettings } from "../../frame";
import { useHeld } from "../cell";
import {
  deletes,
  dismissDeletes,
  isOver,
  leave,
  startDeletes,
  summaryOf,
  type DeleteRun,
} from "./deletes";
import { branchLabel } from "./model";

/** Opens the sheet of whichever delete asks to be seen. */
export function DeleteFront({ remote }: { remote: Remote }) {
  const { present } = useSettings();
  const { front, runs } = useHeld(deletes);
  const shown = useRef<string | null>(null);
  const asks =
    front !== null &&
    runs.some((run) => run.key === front && run.hostId === remote.hostId);
  useEffect(() => {
    if (!asks) {
      shown.current = null;
      return;
    }
    if (shown.current === front) return;
    shown.current = front;
    present({
      title: "Delete worktree",
      detents: "fit",
      body: <DeleteProgress remote={remote} runKey={front} />,
    });
  }, [asks, front, present, remote]);
  return null;
}

function DeleteProgress({
  remote,
  runKey,
}: {
  remote: Remote;
  runKey: string;
}) {
  const { back } = useSettings();
  const run = useHeld(deletes).runs.find((other) => other.key === runKey);
  // Swiping the sheet away leaves the delete running, as its button does.
  useEffect(() => () => leave(runKey), [runKey]);
  const status = run?.status;
  useEffect(() => {
    if (status === "done") haptic("success");
    if (status === "failed") haptic("error");
  }, [status]);
  if (run === undefined) return null;
  return run.holders === null ? (
    <Progress run={run} onClose={back} />
  ) : (
    <StopFirst run={run} holders={run.holders} remote={remote} onClose={back} />
  );
}

function titleOf({ status }: DeleteRun): string {
  switch (status) {
    case "queued":
      return "Delete queued";
    case "running":
      return "Deleting worktree";
    case "done":
      return "Worktree deleted";
    case "failed":
      return "Couldn't delete worktree";
  }
}

function subtitleOf({ status, entry }: DeleteRun): string {
  const branch = branchLabel(entry);
  switch (status) {
    case "queued":
      return `${branch} will start when earlier deletes finish.`;
    case "running":
      return `Removing ${branch}. Run it in the background to keep working.`;
    case "done":
      return `${branch} was removed.`;
    case "failed":
      return branch;
  }
}

function Progress({ run, onClose }: { run: DeleteRun; onClose: () => void }) {
  const [output, setOutput] = useState(false);
  const over = isOver(run);
  return (
    <>
      <View style={styles.words}>
        <AppText kind="headline" style={styles.middle}>
          {titleOf(run)}
        </AppText>
        <AppText kind="subhead" tone="muted" style={styles.middle}>
          {subtitleOf(run)}
        </AppText>
      </View>
      <Group>
        {run.hasTeardown && (
          <Step run={run} phase="teardown" label="Run teardown script" />
        )}
        <Step run={run} phase="remove" label="Remove worktree" />
        {run.hasTeardown && (
          <Row
            label={output ? "Hide output" : "Show output"}
            chevron={false}
            onPress={() => setOutput(!output)}
          />
        )}
      </Group>
      {output && <Output run={run} />}
      {run.error !== null && (
        <AppText
          kind="subhead"
          tone="error"
          selectable
          accessibilityLiveRegion="polite"
        >
          {run.error}
        </AppText>
      )}
      {run.errorTail !== null && (
        <AppText kind="footnote" tone="error" selectable style={styles.code}>
          {run.errorTail}
        </AppText>
      )}
      <PrimaryButton
        kind="secondary"
        label={over ? "Close" : "Run in background"}
        onPress={onClose}
      />
    </>
  );
}

const phases: readonly WorktreeDeleteBatchPhase[] = ["teardown", "remove"];

function Step({
  run,
  phase,
  label,
}: {
  run: DeleteRun;
  phase: WorktreeDeleteBatchPhase;
  label: string;
}) {
  const { colors } = useAppearance();
  const at = run.phase === null ? -1 : phases.indexOf(run.phase);
  const own = phases.indexOf(phase);
  const done = run.status === "done" || own < at;
  const here = own === at;
  const state = done
    ? "done"
    : !here
      ? "pending"
      : run.status === "failed"
        ? "failed"
        : "running";
  return (
    <View
      accessible
      accessibilityLabel={`${label}, ${state}`}
      style={styles.step}
    >
      <View style={styles.mark}>
        {state === "running" ? (
          <ActivityIndicator color={colors.muted} />
        ) : (
          <Symbol
            name={
              state === "done"
                ? "checkmark.circle.fill"
                : state === "failed"
                  ? "xmark.circle.fill"
                  : "circle"
            }
            size={20}
            color={
              state === "done"
                ? colors.success
                : state === "failed"
                  ? colors.error
                  : colors.border
            }
          />
        )}
      </View>
      <AppText kind="body" tone={state === "pending" ? "muted" : "text"}>
        {label}
      </AppText>
    </View>
  );
}

function Output({ run }: { run: DeleteRun }) {
  const { card } = useGrouped();
  const scroll = useRef<ScrollViewInstance>(null);
  return (
    <ScrollView
      ref={scroll}
      style={[styles.output, { backgroundColor: card }]}
      contentContainerStyle={{ padding: 12 }}
      nestedScrollEnabled
      onContentSizeChange={() =>
        scroll.current?.scrollToEnd({ animated: false })
      }
    >
      {run.log.length === 0 ? (
        <AppText kind="footnote" tone="muted">
          {isOver(run) ? "No output." : "Waiting for teardown output…"}
        </AppText>
      ) : (
        <AppText kind="footnote" tone="muted" selectable style={styles.code}>
          {run.log.map((line) => (
            <AppText
              key={line.id}
              kind="footnote"
              tone={line.channel === "stderr" ? "error" : "muted"}
              style={styles.code}
            >
              {line.text}
            </AppText>
          ))}
        </AppText>
      )}
    </ScrollView>
  );
}

function workingTitle(actors: readonly FormattedTeardownActor[]): string {
  const holders = actors.flatMap((actor) => actor.holders);
  const agents = holders.filter(
    ({ holdKind }) =>
      holdKind === "chat-turn" || holdKind === "terminal-agent-pty",
  ).length;
  const shells = holders.filter(
    ({ holdKind }) => holdKind === "supervised-shell",
  ).length;
  if (agents + shells === 0)
    return holders.length === 1
      ? "1 process is still working"
      : `${holders.length} processes are still working`;
  return [
    ...(agents === 0
      ? []
      : [
          agents === 1
            ? "1 agent is still working"
            : `${agents} agents are still working`,
        ]),
    ...(shells === 0
      ? []
      : [shells === 1 ? "1 shell is running" : `${shells} shells are running`]),
  ].join(" · ");
}

function idleTitle(actors: readonly FormattedTeardownActor[]): string {
  return actors.length === 1
    ? "1 background process will be stopped"
    : `${actors.length} background processes will be stopped`;
}

/** The computer refused because something still works in the worktree. */
function StopFirst({
  run,
  holders,
  remote,
  onClose,
}: {
  run: DeleteRun;
  holders: NonNullable<DeleteRun["holders"]>;
  remote: Remote;
  onClose: () => void;
}) {
  const actors = formatTeardownActors(holders, new Map());
  const working = actors.filter((actor) => actor.tone === "working");
  const idle = actors.filter((actor) => actor.tone === "idle");
  return (
    <>
      <View style={styles.words}>
        <AppText kind="headline" style={styles.middle}>
          {`Delete worktree ${branchLabel(run.entry)}?`}
        </AppText>
        <AppText kind="subhead" tone="muted" style={styles.middle}>
          Anything working in this worktree when the delete runs will be
          stopped.
        </AppText>
      </View>
      {working.length > 0 && (
        <Actors title={workingTitle(working)} actors={working} />
      )}
      {idle.length > 0 && <Actors title={idleTitle(idle)} actors={idle} />}
      <PrimaryButton
        kind="destructive"
        label="Stop all & delete"
        onPress={() =>
          startDeletes(remote, [{ entry: run.entry, stopOwners: true }], false)
        }
      />
      <PrimaryButton kind="secondary" label="Cancel" onPress={onClose} />
    </>
  );
}

function Actors({
  title,
  actors,
}: {
  title: string;
  actors: readonly FormattedTeardownActor[];
}) {
  return (
    <Group title={title}>
      {actors.map((actor) => (
        <Row
          key={actor.key}
          label={actor.sentence}
          detail={actor.evidence.join("\n")}
        />
      ))}
    </Group>
  );
}

/** How the deletes sent to the background are going, above the list. */
export function DeleteStrip({ remote }: { remote: Remote }) {
  const { runs } = useHeld(deletes);
  const summary = summaryOf(runs.filter((run) => run.hostId === remote.hostId));
  if (summary === null) return null;
  return (
    <Group>
      <Row
        label={summary.title}
        detail={summary.detail}
        busy={summary.active}
      />
      {summary.tails.map((run) => (
        <Row
          key={run.key}
          label={branchLabel(run.entry)}
          detail={`${run.entry.worktreePath}\n${run.errorTail ?? ""}`}
        />
      ))}
      {!summary.active && summary.failed > 0 && (
        <Row
          label="Dismiss"
          chevron={false}
          onPress={() => dismissDeletes(remote.hostId)}
        />
      )}
    </Group>
  );
}

const styles = StyleSheet.create({
  words: { gap: 6, paddingHorizontal: 8 },
  middle: { textAlign: "center" },
  step: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 16,
  },
  mark: { width: 26, alignItems: "center" },
  output: { maxHeight: 180, borderRadius: 16, borderCurve: "continuous" },
  code: { fontFamily: "Menlo" },
});
