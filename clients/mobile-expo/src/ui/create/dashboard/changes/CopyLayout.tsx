import type {
  FactoryDashboardTab,
  HostFactoryDashboardCopyLayoutResponse,
  HostFactoryDashboardLayoutDefaultResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import {
  copiedTabsLine,
  emptyChartsLine,
  layoutDefaultLine,
  leftOutChartsLine,
} from "@/lib/factory-dashboard/dashboard-copy";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import {
  AppText,
  Group,
  haptic,
  PrimaryButton,
  Row,
  toast,
} from "../../../parts";
import { useNavigator, type Navigator } from "../../../shell/navigator";
import { failureText } from "../../../task/writes";
import { request, type Remote } from "../../creation";
import { HostRead, useHostRead } from "../../read";
import { TaskScopeProvider, useTaskScope, type TaskScope } from "../scope";
import { TaskPicker, type PickedTask } from "./TaskPicker";

const layoutDefaults = new HostRead(
  "host.factory.dashboard.layoutDefault",
  undefined,
);

type LayoutDefault = HostFactoryDashboardLayoutDefaultResponse["layoutDefault"];

/** The peer that answers for the account may open tasks this computer cannot. */
export function copyPeer({
  computer,
  remote,
}: Pick<TaskScope, "computer" | "remote">): Remote {
  return computer.pool() ?? remote;
}

export function openCopyLayout(
  navigator: Navigator,
  { computer, task }: Pick<TaskScope, "computer" | "task">,
  tabs: readonly FactoryDashboardTab[],
): void {
  navigator.present({
    title: "Copy layout to other tasks",
    detents: "half",
    render: () => (
      <TaskScopeProvider computer={computer} task={task}>
        <CopyLayout tabs={tabs} />
      </TaskScopeProvider>
    ),
  });
}

/** Copies the layout to one task, or to every task from now on. */
function CopyLayout({ tabs }: { tabs: readonly FactoryDashboardTab[] }) {
  const scope = useTaskScope();
  const { computer, task } = scope;
  const peer = copyPeer(scope);
  const navigator = useNavigator();
  const [target, setTarget] = useState<"picked" | "new-tasks">("picked");
  const [picked, setPicked] = useState<PickedTask | null>(null);
  const [busy, setBusy] = useState<"copy" | "turn-off" | null>(null);
  const question = useMemo(
    () => ({ action: "read" as const, epicId: task.id }),
    [task.id],
  );
  const saved = useHostRead(layoutDefaults, peer, question);
  const { refresh } = saved;
  // Another device can have changed it since this one last asked.
  useEffect(() => void refresh(), [refresh]);
  const current = saved.data?.layoutDefault ?? null;
  // An answer that comes after the sheet went away closes nothing.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const pick = () =>
    navigator.push({
      title: "Choose a task",
      render: () => (
        <TaskPicker
          computer={computer}
          taskId={task.id}
          pickedId={picked?.epicId ?? null}
          onPick={(next) => {
            setPicked(next);
            setTarget("picked");
          }}
        />
      ),
    });

  const writeDefault = async (action: "save" | "clear") => {
    const answer = await request(peer, "host.factory.dashboard.layoutDefault", {
      action,
      epicId: task.id,
    });
    // The default is the person's, whichever task they read it from.
    layoutDefaults.forget(peer);
    layoutDefaults.put(peer, question, answer);
  };

  const copy = async () => {
    if (target === "new-tasks") {
      await writeDefault("save");
      toast({
        tone: "success",
        message: "Tasks you start from now on get this layout.",
      });
      if (shown.current) navigator.back();
      return;
    }
    if (picked === null) return;
    const problem = copyProblem(
      await request(peer, "host.factory.dashboard.copyLayout", {
        epicId: task.id,
        toEpicId: picked.epicId,
        operationId: globalThis.crypto.randomUUID(),
      }),
    );
    toast({
      tone: problem === null ? "success" : "error",
      message: problem ?? `Layout copied to ${picked.title}.`,
    });
    if (problem === null && shown.current) navigator.back();
  };

  const run = async (kind: "copy" | "turn-off") => {
    if (busy !== null) return;
    setBusy(kind);
    try {
      await (kind === "copy" ? copy() : writeDefault("clear"));
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(
          error,
          kind === "copy"
            ? "Couldn't copy the layout."
            : "Couldn't turn this off.",
        ),
      });
    }
    setBusy(null);
  };

  const choose = (next: "picked" | "new-tasks") => {
    haptic("selection");
    setTarget(next);
  };
  const notes = [leftOutChartsLine(tabs), emptyChartsLine(tabs)].filter(
    (line) => line !== null,
  );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <AppText kind="subhead" tone="muted" style={styles.words}>
        {copiedTabsLine(tabs)}
      </AppText>
      <Group>
        <Row
          title="A task I pick"
          subtitle="Replaces its layout. You can undo it there."
          trailing={target === "picked" ? "check" : undefined}
          disabled={busy !== null}
          onPress={() => choose("picked")}
        />
        <Row
          title={picked?.title ?? "Choose a task"}
          tone={picked === null ? "accent" : undefined}
          trailing="chevron"
          disabled={busy !== null}
          onPress={pick}
        />
      </Group>
      <Group>
        <Row
          title="Every task I start from now on"
          subtitle={newTasksDetail(current, saved.error !== null)}
          trailing={target === "new-tasks" ? "check" : undefined}
          disabled={busy !== null}
          onPress={() => choose("new-tasks")}
        />
        {current !== null && (
          <Row
            title="Turn off"
            tone="accent"
            disabled={busy !== null}
            onPress={() => void run("turn-off")}
          />
        )}
      </Group>
      {notes.map((line) => (
        <AppText key={line} kind="footnote" tone="muted" style={styles.words}>
          {line}
        </AppText>
      ))}
      <PrimaryButton
        label="Copy layout"
        busy={busy === "copy"}
        disabled={
          busy === "turn-off" || (target === "picked" && picked === null)
        }
        style={styles.words}
        onPress={() => void run("copy")}
      />
    </ScrollView>
  );
}

function newTasksDetail(current: LayoutDefault, unread: boolean): string {
  if (current !== null) return layoutDefaultLine(current, getViewerTimeZone());
  return unread
    ? "Couldn't check whether this is already on."
    : "You can turn this off again from any task.";
}

/** Why nothing was copied; `null` when it was. */
function copyProblem(
  answer: HostFactoryDashboardCopyLayoutResponse,
): string | null {
  if (answer.refusal === "too_many_metrics")
    return "That task already has as many metrics as a task can have, so the layout wasn't copied.";
  return answer.outcome === "stale"
    ? "That task's dashboard was changing, so the layout wasn't copied. Try again."
    : null;
}

const styles = StyleSheet.create({
  page: { paddingBottom: 40, gap: 14 },
  words: { marginHorizontal: 20 },
});
