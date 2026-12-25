import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet } from "react-native";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import { displayTitle } from "@/lib/display-title";
import {
  buildPostMoveSetup,
  formatBotAttribution,
  type PostMoveSetupItem,
  type TaskMovePostMoveSetupModel,
} from "@/lib/task-move/task-move-dependencies";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import type { ComputerClient, Task } from "../../../client";
import { useAppearance } from "../../appearance";
import { Surface } from "../../chat/Chrome";
import { type Cell, useCell } from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import { AppText, Symbol } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";
import { useScreenActive } from "../../shell/stack";
import { useHostList, useTaskLive, type TaskLive } from "../live";
import { openBotSettings } from "../settings";
import { ServiceMark } from "../settings/connectors/parts";
import { moveCell, moveIn, useMove } from "./calls";
import { useSurroundings } from "./progress";
import { openReview, type Review } from "./reads";
import { findSetup, settleSetup, type SetupSource } from "./setup-state";
import { setupRead } from "./use-review";

interface Place {
  readonly computer: ComputerClient;
  readonly task: Pick<Task, "id" | "title">;
}

/** The finished move whose setup shows. */
function useSource(
  { computer, task }: Place,
  live: TaskLive,
): SetupSource | null {
  const userId = computer.remote?.userId ?? "";
  const known = grantedRole(live.role) !== null;
  const move = moveIn(useMove(computer, known ? task.id : null, false).data);
  const records = useTaskMoveSetupStore((state) => state.records);
  const dismissedKeys = useTaskMoveSetupStore((state) => state.dismissedKeys);
  useEffect(() => {
    if (move !== null) settleSetup(userId, task.id, move);
  }, [userId, task.id, move]);
  return useMemo(
    () => findSetup({ userId, taskId: task.id, move, records, dismissedKeys }),
    [userId, task.id, move, records, dismissedKeys],
  );
}

/** Reads again what may have been set up on the screen that was in front. */
function useReadOnReturn({ computer, task }: Place, reads: Review | null) {
  const active = useScreenActive();
  const left = useRef(false);
  const taskId = task.id;
  useEffect(() => {
    if (!active) left.current = true;
    else if (left.current) {
      left.current = false;
      const cells: readonly Pick<Cell<unknown>, "getSnapshot" | "refresh">[] = [
        ...(computer.accountReads === undefined
          ? []
          : [moveCell(computer, taskId)]),
        ...(reads === null
          ? []
          : [
              reads.secrets,
              reads.secretsReachComputers,
              reads.services,
              reads.servers,
            ]),
      ];
      for (const cell of cells)
        if (cell.getSnapshot().at !== null) void cell.refresh();
    }
  }, [active, computer, taskId, reads]);
}

interface Left {
  readonly label: string;
  readonly model: TaskMovePostMoveSetupModel;
}

/** What is still to set up, checked against the destination as it is now. */
function useLeft(
  { computer, task }: Place,
  live: TaskLive,
  { record, paused }: SetupSource,
  reads: Review | null,
): Left {
  useReadOnReturn({ computer, task }, reads);
  const move = moveIn(useMove(computer, task.id, false).data);
  const surroundings = useSurroundings(
    computer,
    task.id,
    live,
    record === null ? move : null,
  );
  const asks = reads !== null;
  const environments = useCell(asks ? fleetOf(computer).environments : null);
  const kind =
    record?.destinationKind ??
    (move?.to.kind === "personal" ? "personal" : "team");
  const descriptor = environments.data?.find(
    (row) =>
      row.environmentId === record?.destinationEnvironmentId &&
      row.ownerKind === (kind === "personal" ? "user" : "organization"),
  );
  const listed = asks && descriptor !== undefined;
  const secrets = useCell(listed ? reads.secrets : null);
  const reach = useCell(listed ? reads.secretsReachComputers : null);
  const services = useCell(listed ? reads.services : null);
  const servers = useCell(listed ? reads.servers : null);
  const { hosts } = useHostList(computer);
  const serving = hosts.find(
    ({ hostId }) => hostId === computer.remote?.hostId,
  );
  const transportReadOnly = personalReadOnlyOnTeamComputer(
    kind,
    serving === undefined || hostOptionTeamOwner(serving) !== null,
  );
  const label =
    record?.destinationLabel ?? surroundings?.toName ?? "the destination";
  return {
    label,
    model: buildPostMoveSetup({
      snapshot: record?.snapshot ?? null,
      pausedThreads: paused,
      botLookup: new Map(
        live.rows.map((row) => [
          row.id,
          {
            chatId: row.id,
            title: displayTitle(row.title, "chat"),
            appearance: row.appearance ?? null,
          },
        ]),
      ),
      destination: {
        label,
        kind,
        canEdit:
          descriptor !== undefined &&
          mayChangeConfiguration(configurationRoleOf(descriptor)) &&
          !transportReadOnly,
        transportReadOnly,
        targetHostLabel: record?.targetHostLabel ?? "your computer",
        targetIsSandbox: record?.targetIsSandbox ?? true,
        secretsReachComputers: reach.data === true,
      },
      destinationSecrets: setupRead(secrets, environments, listed),
      destinationConnectors: {
        services: setupRead(services, environments, listed),
        servers: setupRead(servers, environments, listed),
      },
    }),
  };
}

/**
 * One line that says a moved task still needs setting up, until each thing is
 * done or the person closes it. Nothing otherwise.
 */
export function MoveSetup({ computer, task }: Place) {
  const { live } = useTaskLive(computer, task.id);
  const source = useSource({ computer, task }, live);
  if (source === null) return null;
  return (
    <SetupLine
      key={source.moveId}
      computer={computer}
      task={task}
      live={live}
      source={source}
    />
  );
}

function SetupLine({
  computer,
  task,
  live,
  source,
}: Place & { live: TaskLive; source: SetupSource }) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const { record, moveId } = source;
  // Nothing the bots use was kept, so there is nothing to ask about.
  const [reads] = useState(() =>
    record === null ||
    (record.snapshot.secrets.length === 0 &&
      record.snapshot.mcpServers.length === 0)
      ? null
      : openReview(
          computer,
          task,
          {
            environmentId: record.destinationEnvironmentId,
            name: record.destinationLabel,
            toPerson: record.destinationKind === "personal",
          },
          moveId,
        ),
  );
  const { label, model } = useLeft({ computer, task }, live, source, reads);
  if (model.items.length === 0 && model.unavailableNote === null) return null;
  return (
    <Surface style={styles.line}>
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={2}
        accessibilityLiveRegion="polite"
        style={styles.words}
      >
        <AppText kind="footnote" weight="600">
          {`Moved to ${label}`}
        </AppText>
        {` · ${model.summaryText}`}
      </AppText>
      {model.items.length > 0 && (
        <Pressable
          accessibilityRole="button"
          hitSlop={10}
          onPress={() =>
            go.present({
              title: `Setup in ${label}`,
              detents: "half",
              render: () => (
                <SetupList computer={computer} task={task} reads={reads} />
              ),
            })
          }
        >
          <AppText kind="footnote" weight="600" tone="accent">
            Review setup
          </AppText>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss setup"
        hitSlop={10}
        onPress={() =>
          useTaskMoveSetupStore
            .getState()
            .dismiss(computer.remote?.userId ?? "", task.id, moveId)
        }
      >
        <Symbol name="xmark" size={12} color={colors.muted} />
      </Pressable>
    </Surface>
  );
}

/** Each thing to set up, which opens where it is set. It closes when done. */
function SetupList({
  computer,
  task,
  reads,
}: Place & { reads: Review | null }) {
  const go = useNavigator();
  const { live } = useTaskLive(computer, task.id);
  const source = useSource({ computer, task }, live);
  useEffect(() => {
    if (source === null) go.back();
  }, [source, go]);
  if (source === null) return null;
  return (
    <SetupRows
      computer={computer}
      task={task}
      live={live}
      source={source}
      reads={reads}
    />
  );
}

function SetupRows({
  computer,
  task,
  live,
  source,
  reads,
}: Place & { live: TaskLive; source: SetupSource; reads: Review | null }) {
  const go = useNavigator();
  const { model } = useLeft({ computer, task }, live, source, reads);
  const { items, unavailableNote } = model;
  const over = items.length === 0 && unavailableNote === null;
  useEffect(() => {
    if (over) go.back();
  }, [over, go]);

  function openSettings(section: "secrets" | "mcp-servers") {
    if (source.record !== null)
      fleetOf(computer).picked.set(source.record.destinationEnvironmentId);
    go.openSettings(section);
  }
  function rowOf(item: PostMoveSetupItem): RowWords {
    switch (item.kind) {
      case "environment-secret":
        return {
          mark: null,
          title: item.key,
          detail: `${formatBotAttribution(item.bots)} · ${item.targetIsSandbox ? "Sandbox secret" : "Secret"}`,
          readOnly: item.canEdit ? null : item.readOnlyLine,
          open: item.canEdit ? () => openSettings("secrets") : null,
        };
      case "physical-secret":
        return {
          mark: null,
          title: `Check ${item.key} on ${item.hostLabel}`,
          detail: `${formatBotAttribution(item.bots)} · Local computer`,
          readOnly: null,
          open: () => go.openChatId(task, item.primaryChatId, null),
        };
      case "mcp":
        return {
          mark: item.catalogueId ?? "",
          title: item.name,
          detail: `${formatBotAttribution(item.bots)} · MCP tools`,
          readOnly: item.canEdit ? null : item.readOnlyLine,
          open: item.canEdit ? () => openSettings("mcp-servers") : null,
        };
      case "paused-binding":
        return {
          mark: item.catalogueId ?? "",
          title:
            item.scopeLabel === null
              ? item.providerLabel
              : `${item.providerLabel} · ${item.scopeLabel}`,
          detail: `${item.bot.title} · ${item.isChannel ? "Channel paused" : "Trigger paused"}`,
          readOnly: null,
          open: () =>
            openBotSettings(
              go,
              computer,
              task,
              item.chatId,
              item.isChannel ? "channels" : "triggers",
            ),
        };
    }
  }
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <Group
        footer={unavailableNote ?? "Clears automatically as you configure"}
      >
        {items.map((item) => {
          const { mark, title, detail, readOnly, open } = rowOf(item);
          return (
            <Row
              key={item.id}
              symbol="key"
              leading={
                mark === null ? undefined : <ServiceMark provider={mark} />
              }
              title={title}
              subtitle={readOnly === null ? detail : `${detail}\n${readOnly}`}
              trailing={open === null ? undefined : "chevron"}
              onPress={open ?? undefined}
            />
          );
        })}
      </Group>
    </ScrollView>
  );
}

interface RowWords {
  /** The service whose mark leads the row, or null for a secret. */
  readonly mark: string | null;
  readonly title: string;
  readonly detail: string;
  /** Why it can't be set from here, or null. */
  readonly readOnly: string | null;
  readonly open: (() => void) | null;
}

const styles = StyleSheet.create({
  line: {
    minHeight: 38,
    borderRadius: 19,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  words: { flex: 1 },
  page: { paddingTop: 12, paddingBottom: 28 },
});
