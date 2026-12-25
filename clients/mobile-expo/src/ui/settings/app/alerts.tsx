import { useState } from "react";
import { Alert } from "react-native";
import type { IPushPermissionHost } from "@traycer-clients/shared/platform/runner-host";
import { ALERTS } from "@/components/settings/panels/alerts-settings.definitions";
import {
  NOTIFICATION_CHIME_LABELS,
  NOTIFICATION_CHIME_SOUNDS,
  type NotificationChimeEventType,
} from "@/lib/notifications/notification-chime";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { runnerHost } from "../../auth/session";
import { Choice, Group, Note, Page, Row, Toggle } from "../controls";
import { useSettings } from "../frame";
import { playChime } from "./chime";
import { usePush, type PushStatus } from "./push";

const rows = ALERTS.definitions;
const kinds: readonly {
  readonly kind: NotificationChimeEventType;
  readonly row: SettingsRowDefinition;
}[] = [
  { kind: "needs_action", row: rows.needsAction },
  { kind: "failure", row: rows.failure },
  { kind: "done", row: rows.done },
  { kind: "info", row: rows.info },
];

export function Alerts() {
  const { remote } = useSettings();
  const { pushPermission } = runnerHost;
  return (
    <Page>
      <Note>
        What interrupts you on this device. Every notification still appears in
        the bell.
      </Note>
      {remote !== null && pushPermission !== null ? (
        <PushAlerts host={pushPermission} userId={remote.userId} />
      ) : (
        <>
          <Group title={rows.system.label} anchor={rows.system.anchor}>
            <NoPush />
          </Group>
          <Kinds push={null} />
        </>
      )}
    </Page>
  );
}

function NoPush() {
  const { label, anchor } = rows.pushNotifications;
  return (
    <Row
      label={label}
      anchor={anchor}
      detail="Not available in this build."
      disabled
    />
  );
}

interface KindSwitches {
  readonly editable: boolean;
  readonly muted: readonly NotificationChimeEventType[];
  readonly setDelivered: (
    kind: NotificationChimeEventType,
    delivered: boolean,
  ) => void;
}

function PushAlerts({
  host,
  userId,
}: {
  host: IPushPermissionHost;
  userId: string;
}) {
  const { reading, saving, setMuted } = usePush(host, userId);
  const status = reading.data;
  const muted = status?.muted ?? [];
  return (
    <>
      <Group title={rows.system.label} anchor={rows.system.anchor}>
        {status?.inBuild === false ? (
          <NoPush />
        ) : (
          <PushRow host={host} status={status} failed={reading.failed} />
        )}
      </Group>
      <Kinds
        push={
          status?.inBuild === false
            ? null
            : {
                editable:
                  !saving &&
                  status?.permission === "granted" &&
                  status.registration === "registered",
                muted,
                setDelivered: (kind, delivered) =>
                  void setMuted(
                    delivered
                      ? muted.filter((held) => held !== kind)
                      : [...muted, kind],
                  ).catch(changeFailed),
              }
        }
      />
    </>
  );
}

function changeFailed() {
  Alert.alert("Couldn’t change push notifications", "Try again.");
}

function Kinds({ push }: { push: KindSwitches | null }) {
  return kinds.map(({ kind, row }) => (
    <Group
      key={kind}
      title={row.label}
      footer={row.description}
      anchor={row.anchor}
    >
      {push !== null && (
        <Toggle
          label="Push"
          value={!push.muted.includes(kind)}
          disabled={!push.editable}
          onChange={(delivered) => push.setDelivered(kind, delivered)}
        />
      )}
      <Chime kind={kind} label={row.label} />
    </Group>
  ));
}

function Chime({
  kind,
  label,
}: {
  kind: NotificationChimeEventType;
  label: string;
}) {
  const sound = useSettingsStore((held) => held.notificationChimeSounds[kind]);
  const save = useSettingsStore(
    (held) => held.setNotificationChimeSoundForEvent,
  );
  return (
    <Choice
      label="Chime"
      menuTitle={`${label} sound`}
      options={NOTIFICATION_CHIME_SOUNDS}
      value={sound}
      display={(option) => NOTIFICATION_CHIME_LABELS[option]}
      onChange={(next) => save(kind, next)}
      onPick={(next) => void playChime(next)}
    />
  );
}

function PushRow({
  host,
  status,
  failed,
}: {
  host: IPushPermissionHost;
  status: PushStatus | null;
  failed: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const { label, anchor } = rows.pushNotifications;
  const act = (action: () => Promise<unknown>) => () => {
    setBusy(true);
    void action()
      .catch(changeFailed)
      .finally(() => setBusy(false));
  };
  const shared = { label, anchor, busy } as const;
  if (status === null)
    return failed ? (
      <Row {...shared} detail="Couldn't read the notification permission." />
    ) : (
      <Row {...shared} detail="Checking…" busy />
    );
  switch (status.permission) {
    case "denied":
      return (
        <Row
          {...shared}
          detail="Turned off for Traycer in system Settings."
          value="Open Settings"
          onPress={act(() => host.openSettings())}
        />
      );
    case "prompt":
      return (
        <Row
          {...shared}
          detail="Allow Traycer to send push notifications."
          value="Enable"
          chevron={false}
          onPress={act(() => host.request())}
        />
      );
    case "granted":
      if (status.registration === "pending")
        return <Row {...shared} detail="Setting up push notifications…" busy />;
      if (status.registration === "failed")
        return (
          <Row
            {...shared}
            detail="Push notifications couldn’t be set up. Try again."
            value="Retry"
            chevron={false}
            onPress={act(() => host.retryRegistration())}
          />
        );
      return (
        <Row
          {...shared}
          detail="Only the kinds turned on below are sent."
          value="On"
        />
      );
  }
}
