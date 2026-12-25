import * as Clipboard from "expo-clipboard";
import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useState } from "react";
import { Alert } from "react-native";
import {
  sandboxAsleepLine,
  sandboxCardIdleKind,
  sandboxCardIdleSettingsOffered,
  sandboxGuestConfigFailure,
  sandboxHeaderFailureLine,
  sandboxIdleLine,
  sandboxLowDiskLine,
  sandboxPodRoomLine,
  sandboxSessionNotice,
  sandboxSettingsProgress,
  sandboxSuspendKeepsLine,
  sandboxWithdrawalLine,
} from "@/components/hosts/sandbox-card-model";
import { displayTitle } from "@/lib/display-title";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import {
  sandboxMemberName,
  sandboxRegionLabel,
  sandboxRowAwake,
  sandboxSupportReferenceLine,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  WINDOWS_SANDBOX_LIMITATION,
  sandboxSizeLabel,
  sentenceCase,
} from "@/lib/sandboxes/sandbox-strings";
import { formatMemory } from "@traycer-clients/shared/sandboxes/sandbox-pricing";
import {
  sandboxSupportReference,
  type SandboxMember,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxSettingsFailed,
  sandboxSettingsStepsLine,
} from "@traycer/protocol/host/sandbox-settings";
import { Group, Note, Row, Toggle } from "../../controls";
import { useSettings } from "../../frame";
import { openTarget } from "../../../shell/targets";
import { useCell, usePeek } from "../cell";
import type { SandboxHistory } from "./activity";
import { destroyedOn, starterOf } from "./history";
import { useSandboxService, type RowView } from "./model";
import { otherRate } from "./rates";
import { IdleSheet } from "./sheets";

function sizeLine(row: SandboxSummary): string {
  const size =
    row.grows === undefined
      ? `${row.cpus} vCPU · ${formatMemory(row.memoryMb)} memory`
      : sandboxSizeLabel(row.cpus, row.memoryMb, row.grows);
  return row.diskMb > 0 ? `${size} · ${formatMemory(row.diskMb)} disk` : size;
}

/** What the sandbox warns of, above everything else its page says. */
export function Notices({ row, now }: { row: SandboxSummary; now: number }) {
  const lines = [
    sandboxSessionNotice(
      row,
      row.state,
      now,
      row.state === "stopped" && !row.frozen,
    ),
    // What it needs says why one that never started did not.
    row.state === "stopped"
      ? sandboxHeaderFailureLine({
          state: row.state,
          frozen: row.frozen,
          summary: row,
        })
      : null,
    sandboxWithdrawalLine(row.withdrawalEndsAt, row.destroyAt),
    sandboxLowDiskLine(row),
    sandboxGuestConfigFailure(row),
  ].filter((line) => line !== null);
  return lines.map((line) => <Note key={line}>{line}</Note>);
}

/** When it sleeps, how long it is kept asleep, and its automatic updates. */
export function IdleGroup({
  row,
  view,
  stale,
}: {
  row: SandboxSummary;
  view: RowView;
  /** The newest read of the list failed, so the row may be out of date. */
  stale: boolean;
}) {
  const { present } = useSettings();
  const service = useSandboxService();
  const catalogue = useCell(service.catalogue);
  const hosts = usePeek(service.fleet.hosts);
  // An agent's sandbox is destroyed when idle, which only a current state says.
  const known =
    !row.burst ||
    row.setupBuild === true ||
    !stale ||
    (hosts?.some((host) => host.hostId === row.hostId) ?? false);
  const provider = catalogue.data?.providers.find(
    (item) => item.provider === row.provider && item.os.includes(row.os),
  );
  const keeps =
    provider === undefined ||
    row.kind === "automation" ||
    sandboxCardIdleKind(row, row.state) !== "suspends"
      ? null
      : sandboxSuspendKeepsLine(provider.suspendFidelity);
  const asleep = sandboxAsleepLine(row, row.state, row.frozen);
  // The day may belong to an earlier rest.
  const gone = stale ? null : destroyedOn(row);
  const change = sandboxCardIdleSettingsOffered(row, row.state, row.frozen)
    ? () =>
        present({
          title: `Idle settings for ${row.displayName}`,
          body: <IdleSheet row={row} />,
          detents: "fit",
        })
    : undefined;
  return (
    <Group>
      {known && (
        <Row
          label="When idle"
          detail={[sandboxIdleLine(row, row.state), keeps]
            .filter((part) => part !== null)
            .join(" · ")}
          disabled={view.busy}
          onPress={change}
        />
      )}
      {known && asleep !== null && (
        <Row
          label="When asleep"
          detail={asleep}
          disabled={view.busy}
          onPress={change}
        />
      )}
      {known && gone !== null && <Row label="Destroyed on" detail={gone} />}
      <AutoUpdate row={row} ofTeam={view.input.credits?.kind === "team"} />
    </Group>
  );
}

function AutoUpdate({ row, ofTeam }: { row: SandboxSummary; ofTeam: boolean }) {
  const service = useSandboxService();
  const hosts = usePeek(service.fleet.hosts);
  const host = hosts?.find((item) => item.hostId === row.hostId);
  const [asked, setAsked] = useState<boolean | null>(null);
  if (host === undefined) return null;
  const auto = host.updatePolicy === "auto";
  async function set(next: boolean) {
    setAsked(next);
    try {
      await service.setAutoUpdate(row, ofTeam, next);
    } catch (error) {
      Alert.alert(
        "Couldn't update this host.",
        error instanceof Error ? error.message : undefined,
      );
    } finally {
      setAsked(null);
    }
  }
  return (
    <Toggle
      label="Auto-update"
      detail="Applied on this host's next check-in, within about 10 minutes, and only when no sessions are running."
      value={asked ?? auto}
      disabled={asked !== null}
      onChange={(next) => void set(next)}
    />
  );
}

/** Its size, where it runs, whose it is, and what of its settings arrived. */
export function FactsGroup({
  row,
  view,
  history,
  stale,
  now,
}: {
  row: SandboxSummary;
  view: RowView;
  history: SandboxHistory;
  /** The newest read of the list failed, so the row may be out of date. */
  stale: boolean;
  now: number;
}) {
  const service = useSandboxService();
  // What its host said of its settings needs a row that still stands.
  const awake = sandboxRowAwake(row) && !stale;
  const settings = usePeek(service.settings.of(row.hostId));
  const { viewerUserId } = view.input;
  const region = sandboxRegionLabel(row);
  const rate = otherRate(row);
  const member = (who: SandboxMember) => {
    const name = sandboxMemberName(who, viewerUserId);
    return name === who.displayName ? name : sentenceCase(name);
  };
  const starter = starterOf(history.input);
  const { createdByTaskId: taskId, createdByTaskTitle: taskTitle } = row;
  const pod = useCell(
    row.kind === "automation" &&
      row.environmentId !== null &&
      view.input.credits?.kind === "team"
      ? service.automation.of(row.environmentId)
      : null,
  ).data?.pods.find((item) => item.sandbox.id === row.id);
  const about = [
    row.os === "windows" ? WINDOWS_SANDBOX_LIMITATION : null,
    pod === undefined ? null : sandboxPodRoomLine(pod.headroom, pod.liveShells),
  ].filter((line) => line !== null);
  const items = awake ? (settings?.items ?? []) : [];
  const progress = sandboxSettingsProgress(items, row.guestConfigured);
  const unnamed =
    (row.guestConfigured === false || sandboxSettingsFailed(items)) &&
    sandboxSupportReference(row.failureCode) === null;
  const reference = sandboxSupportReferenceLine(row.failureCode, row.id);
  return (
    <Group
      title="Details"
      footer={about.length === 0 ? null : about.join("\n")}
    >
      {taskId !== null && taskTitle !== null && (
        <Row
          label="Created for"
          detail={displayTitle(taskTitle, "epic")}
          onPress={() =>
            openTarget({
              kind: "chat",
              taskId,
              title: taskTitle,
              chatId: null,
              focus: null,
            })
          }
        />
      )}
      {starter !== null && (
        <Row
          label="Started by"
          value={
            starter === row.createdBy?.displayName
              ? starter
              : sentenceCase(starter)
          }
        />
      )}
      {row.keptBy !== null && (
        <Row label="Kept by" value={member(row.keptBy)} />
      )}
      <Row label="Size" detail={sizeLine(row)} />
      {region !== null && <Row label="Region" value={region} />}
      {rate !== null && <Row label={rate.label} value={rate.value} />}
      <Row
        label="Created"
        value={formatRelativeTimestamp(row.createdAt, now)}
      />
      <Row
        label="Last active"
        value={
          row.lastActivityAt === null
            ? "No activity reported yet"
            : formatRelativeTimestamp(row.lastActivityAt, now)
        }
      />
      {!awake && row.guestConfigured === false && (
        <Row label="Settings" value="Didn't apply" />
      )}
      {awake && progress.total > 0 && (
        <Row
          label="Settings"
          value={`${progress.steps.applied.length} of ${progress.total} applied`}
          detail={
            sandboxSettingsStepsLine(progress.steps) +
            (unnamed ? " Support reference: SBX-0520" : "")
          }
        />
      )}
      <Row
        label="Copy support reference"
        detail={reference}
        symbol="doc.on.doc"
        chevron={false}
        onPress={() => {
          void Clipboard.setStringAsync(reference).then(
            () => notificationAsync(NotificationFeedbackType.Success),
            () => Alert.alert("Couldn't copy the support reference."),
          );
        }}
      />
    </Group>
  );
}
