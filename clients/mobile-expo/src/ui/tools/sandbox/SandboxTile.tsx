import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { formatClockDuration } from "@/lib/format-duration";
import {
  formatSandboxDuration,
  type SandboxPageConfiguration,
  type SandboxRowMenuItem,
  type SandboxRowOutcome,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  SANDBOX_STATUS_UNAVAILABLE_PILL,
  sandboxDestroyedPills,
  sandboxShapeTags,
  sandboxStatusPills,
  sandboxStatusQuiet,
  sandboxStatusTimer,
  type SandboxStatusPill,
  type SandboxStatusTimer,
  type SandboxStatusTone,
} from "@/lib/sandboxes/sandbox-status-row";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import type { ComputerClient } from "../../../client";
import { openTask } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import { useElapsed } from "../../chat/segments/work/clock";
import {
  AppText,
  ContextMenu,
  haptic,
  IconButton,
  MenuButton,
  type MenuItem,
} from "../../parts";
import { useCosts } from "../../settings/machine/sandboxes/costs";
import { SandboxPage } from "../../settings/machine/sandboxes/detail";
import {
  menuSymbol,
  useSandboxMenu,
} from "../../settings/machine/sandboxes/menu";
import {
  configurationOfRow,
  rowView,
  useActivity,
  useConfigurations,
  useHostFacts,
  useMinute,
  useResumePending,
  useSettingsFacts,
  useStarting,
} from "../../settings/machine/sandboxes/model";
import { useNavigator, useStage } from "../../shell/navigator";
import { presentSandboxSheet, SandboxFrame } from "./frame";
import { useSandboxPresences } from "./presence";

const PERSONAL: SandboxPageConfiguration = { kind: "personal" };

/** What a chat's tile offers; the sandbox's own page has the rest. */
const OFFERED: ReadonlySet<SandboxRowMenuItem> = new Set([
  "suspend",
  "suspend-anyway",
  "stop",
  "resume",
  "start",
  "retry-failed",
  "add-credits",
  "cancel-wait",
  "destroy",
]);

/** One sandbox an agent made, with its live state, cost and actions. */
export function SandboxTile({
  taskId,
  sandbox,
}: {
  taskId: string;
  sandbox: ToolCallSandboxCreated;
}) {
  const { computer } = useStage();
  const [presence] = useSandboxPresences(computer, [sandbox.sandboxId]);
  const worker = (
    <Worker computer={computer} taskId={taskId} hostId={sandbox.hostId} />
  );
  if (presence.kind === "present")
    return (
      <SandboxFrame computer={computer}>
        <LiveTile computer={computer} row={presence.summary} worker={worker} />
      </SandboxFrame>
    );
  const stale = presence.kind === "stale" ? presence.summary : null;
  return (
    <Face
      name={stale?.displayName ?? sandbox.name}
      pills={
        presence.kind === "stale"
          ? [SANDBOX_STATUS_UNAVAILABLE_PILL]
          : presence.kind === "ended"
            ? sandboxDestroyedPills(
                presence.end,
                computer.remote?.userId ?? null,
              )
            : []
      }
      timer={null}
      worker={worker}
      shape={sandboxShapeTags(stale ?? sandbox).join(" · ")}
      cost={null}
      quiet={presence.kind === "ended"}
      notice={null}
      items={[]}
      busy={false}
      onPress={null}
    />
  );
}

function LiveTile({
  computer,
  row,
  worker,
}: {
  computer: ComputerClient;
  row: SandboxSummary;
  worker: ReactNode;
}) {
  const navigator = useNavigator();
  const now = useMinute();
  const configurations = useConfigurations();
  const configuration = configurationOfRow(row, configurations) ?? PERSONAL;
  const costs = useCosts();
  const cost =
    costs.data?.sandboxes.find((item) => item.sandboxId === row.id) ?? null;
  const resuming = useResumePending(row);
  const view = rowView({
    row,
    pod: null,
    activity: useActivity(row.id),
    starting: useStarting(row.id),
    configuration,
    configurations,
    host: useHostFacts(row, resuming, now),
    resuming,
    settings: useSettingsFacts(row, false),
    cost,
    viewerUserId: computer.remote?.userId ?? null,
    now,
  });
  const name = row.displayName;
  const entries = useSandboxMenu({ row, pod: null, name }, view)
    .flat()
    .filter(({ item }) => OFFERED.has(item));
  const suspends = entries.some(({ item }) => item === "suspend");
  const items = entries
    .filter(({ item }) => item !== "stop" || !suspends)
    .map(({ item, label, run }): MenuItem => ({
      title: label,
      symbol: menuSymbol(item),
      destructive: item === "destroy",
      onPress: run,
    }));
  const { outcome } = view.input;
  return (
    <Face
      name={name}
      pills={sandboxStatusPills(row)}
      timer={sandboxStatusTimer(row, row.createdAt)}
      worker={worker}
      shape={sandboxShapeTags(row).join(" · ")}
      cost={
        costs.failed || cost === null
          ? null
          : formatSandboxMillicredits(cost.todayMillicredits)
      }
      quiet={sandboxStatusQuiet(row.state)}
      notice={noticeOf(outcome)}
      items={items}
      busy={view.busy && view.wait === null}
      onPress={() => {
        haptic("tap");
        presentSandboxSheet(navigator, computer, {
          title: name,
          body: <SandboxPage sandboxId={row.id} />,
          detents: [0.6, 1],
        });
      }}
    />
  );
}

/** What the last action came to, when it did not work. */
function noticeOf(outcome: SandboxRowOutcome | null): string | null {
  switch (outcome?.kind) {
    case "failed":
      return outcome.reason === null
        ? `Couldn't ${outcome.verb}`
        : `Couldn't ${outcome.verb}. ${outcome.reason}`;
    case "cancel-failed":
      return "Couldn't cancel the wait";
    case "destroy-skipped":
      return `Skipped · ${outcome.reason}`;
    default:
      return null;
  }
}

/** The task's chat on this sandbox: the one working, else the newest. */
function Worker({
  computer,
  taskId,
  hostId,
}: {
  computer: ComputerClient;
  taskId: string;
  hostId: string;
}) {
  const navigator = useNavigator();
  const { task } = useStage();
  const { colors } = useAppearance();
  const { rows, activity } = useReadable(openTask(computer, taskId));
  const workers = rows
    .filter((row) => row.hostId === hostId)
    .sort(
      (left, right) =>
        Number(left.archivedAt !== null) - Number(right.archivedAt !== null) ||
        right.createdAt - left.createdAt,
    );
  const worker =
    workers.find(({ id }) => activity.turn.has(id)) ??
    workers.find(({ id }) => activity.working.has(id)) ??
    workers.at(0);
  if (worker === undefined) return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open ${worker.title}`}
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={() =>
        navigator.openChatId(
          { id: taskId, title: task?.id === taskId ? task.title : "" },
          worker.id,
          null,
        )
      }
      style={({ pressed }) => [styles.worker, { opacity: pressed ? 0.5 : 1 }]}
    >
      <AppText kind="subhead" tone="accent" numberOfLines={1}>
        {worker.title}
      </AppText>
      {workers.length > 1 && (
        <AppText kind="footnote" style={{ color: colors.muted }}>
          +{workers.length - 1}
        </AppText>
      )}
    </Pressable>
  );
}

function Face({
  name,
  pills,
  timer,
  worker,
  shape,
  cost,
  quiet,
  notice,
  items,
  busy,
  onPress,
}: {
  name: string;
  pills: readonly SandboxStatusPill[];
  timer: SandboxStatusTimer | null;
  worker: ReactNode;
  shape: string;
  cost: string | null;
  /** Gone or failed, so its name recedes. */
  quiet: boolean;
  notice: string | null;
  items: readonly MenuItem[];
  busy: boolean;
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const color = useToneColor();
  const state = pills.at(0);
  return (
    <ContextMenu items={busy ? [] : items}>
      <Pressable
        // The menu and the chat link inside stay reachable by VoiceOver on
        // their own; the name stands for the tile.
        accessible={false}
        disabled={onPress === null}
        onPress={onPress ?? undefined}
        style={({ pressed }) => [
          styles.tile,
          {
            backgroundColor: pressed ? colors.selected : colors.card,
            borderColor:
              state?.tone === "destructive" ? colors.error : colors.border,
          },
        ]}
      >
        <View style={styles.head}>
          {state !== undefined && state.dot !== "none" && (
            <View
              style={[
                styles.dot,
                state.dot === "ring"
                  ? { borderWidth: 1.5, borderColor: color(state.tone) }
                  : { backgroundColor: color(state.tone) },
              ]}
            />
          )}
          <AppText
            kind="headline"
            tone={quiet ? "muted" : "text"}
            numberOfLines={2}
            accessibilityRole={onPress === null ? undefined : "button"}
            accessibilityLabel={
              onPress === null ? undefined : `${name} details`
            }
            style={styles.name}
          >
            {name}
          </AppText>
          {busy ? (
            <ActivityIndicator style={styles.action} color={colors.muted} />
          ) : (
            items.length > 0 && (
              <MenuButton items={items} style={styles.action}>
                <IconButton
                  symbol="ellipsis"
                  label={`Actions for ${name}`}
                  onPress={null}
                  tone="muted"
                />
              </MenuButton>
            )
          )}
        </View>
        {worker}
        <View style={styles.foot}>
          <AppText kind="footnote" tone="muted" style={styles.name}>
            {pills.map((pill, index) => (
              <AppText
                key={pill.word}
                kind="footnote"
                style={{
                  color:
                    pill.tone === "destructive" || pill.tone === "warning"
                      ? color(pill.tone)
                      : colors.muted,
                }}
              >
                {index === 0 ? "" : " · "}
                {pill.word}
                {index === 0 && timer !== null && <Elapsed timer={timer} />}
              </AppText>
            ))}
            {pills.length === 0 ? "" : " · "}
            {shape}
          </AppText>
          {cost !== null && (
            <AppText
              kind="footnote"
              tone="muted"
              style={{ fontVariant: ["tabular-nums"] }}
              accessibilityLabel={`${cost} today`}
            >
              {cost}
            </AppText>
          )}
        </View>
        {notice !== null && (
          <AppText
            kind="footnote"
            accessibilityLiveRegion="polite"
            style={{ color: colors.error }}
          >
            {notice}
          </AppText>
        )}
      </Pressable>
    </ContextMenu>
  );
}

function Elapsed({ timer }: { timer: SandboxStatusTimer }) {
  return timer.resolution === "seconds" ? (
    <Seconds since={timer.since} />
  ) : (
    <Minutes since={timer.since} />
  );
}

function Seconds({ since }: { since: number }) {
  return ` · ${formatClockDuration(useElapsed(since, 0, null))}`;
}

function Minutes({ since }: { since: number }) {
  return ` ${formatSandboxDuration(useMinute() - since)}`;
}

function useToneColor(): (tone: SandboxStatusTone) => string {
  const { colors } = useAppearance();
  return (tone) => {
    switch (tone) {
      case "success":
        return colors.success;
      case "info":
        return colors.accent;
      case "warning":
        return colors.notice;
      case "destructive":
        return colors.error;
      case "muted":
        return colors.muted;
    }
  };
}

const styles = StyleSheet.create({
  tile: {
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 12,
    gap: 2,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { flex: 1 },
  action: { marginVertical: -8, marginRight: -8, minWidth: 44, minHeight: 44 },
  worker: { flexDirection: "row", alignItems: "center", gap: 6 },
  foot: { flexDirection: "row", alignItems: "baseline", gap: 8 },
});
