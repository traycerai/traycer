import type {
  HeldPortForwardLease,
  OwnedPortForward,
  PortForwardListForHostResponse,
} from "@traycer/protocol/host/port-forward";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { describeOverviewDegrade } from "@/components/settings/panels/host-overview-model";
import type { ComputerClient } from "../../../client";
import { whileForeground } from "../../../live/directory/foreground";
import { call, messageOf, type Remote } from "../../../live/directory/rpc";
import { useHosts } from "../../create/computers/placement";
import {
  AppText,
  EmptyState,
  Group,
  PrimaryButton,
  SkeletonRows,
  toast,
} from "../../parts";
import { useScreenActive } from "../../shell/stack";
import { describeHeld, describeOwned } from "./present";

/** The reference's cadence: a computer has no push for its port forwards. */
const REFRESH_MS = 15_000;

interface Reading {
  readonly lists: PortForwardListForHostResponse | null;
  readonly failed: boolean;
}

/** One computer's port forwards, kept current while they are on screen. */
export function usePortForwards(remote: Remote): Reading & {
  readonly refresh: () => void;
} {
  const active = useScreenActive();
  const supported = remote.unaryVersion("portForward.listForHost") !== null;
  const [reading, setReading] = useState<Reading>({
    lists: null,
    failed: false,
  });
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    void call(remote, "portForward.listForHost", {}, mine.signal).then(
      (lists) => {
        if (!mine.signal.aborted) setReading({ lists, failed: false });
      },
      () => {
        if (!mine.signal.aborted) setReading({ lists: null, failed: true });
      },
    );
  }, [remote]);
  useEffect(() => {
    if (!active || !supported) return;
    refresh();
    const stop = whileForeground(refresh, REFRESH_MS);
    return () => {
      stop();
      request.current?.abort();
    };
  }, [active, supported, refresh]);
  return { ...reading, refresh };
}

/**
 * What a computer forwards, and the ports others hold on it. It draws groups,
 * so put it in a scrolling page.
 */
export function HostPortForwards({
  computer,
  remote,
  hostName,
  canEdit,
}: {
  /** The computer in use, which knows the others' names. */
  computer: ComputerClient;
  /** The computer shown. */
  remote: Remote;
  hostName: string;
  canEdit: boolean;
}) {
  const { lists, failed, refresh } = usePortForwards(remote);
  const { hosts } = useHosts(computer);
  const [busy, setBusy] = useState<string | null>(null);
  const { hostId } = remote;
  const machine = (id: string) =>
    id === hostId
      ? hostName
      : (hosts.find((host) => host.hostId === id)?.name ?? "another host");

  async function act(id: string, action: () => Promise<unknown>, verb: string) {
    setBusy(id);
    try {
      await action();
      refresh();
    } catch (error) {
      toast({
        tone: "error",
        message: `Couldn't ${verb} the port forward. ${messageOf(error)}`,
      });
    } finally {
      setBusy(null);
    }
  }
  const stop = ({ forwardId }: OwnedPortForward) =>
    void act(
      forwardId,
      () => call(remote, "portForward.stop", { forwardId }, null),
      "stop",
    );
  function cut({
    leaseId,
    port,
    description,
    ownerHostId,
  }: HeldPortForwardLease) {
    const owner = machine(ownerHostId);
    Alert.alert(
      `Cut port ${port}?`,
      `${owner} is using port ${port} on ${hostName} for "${description}". Cutting closes it here and its open connections; the forward on ${owner} is interrupted and its agent is told. It does not come back on its own.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Cut",
          style: "destructive",
          onPress: () =>
            void act(
              leaseId,
              () => call(remote, "portForward.cutLease", { leaseId }, null),
              "cut",
            ),
        },
      ],
    );
  }

  if (remote.unaryVersion("portForward.listForHost") === null)
    return (
      <EmptyState
        symbol="cable.connector"
        title={describeOverviewDegrade("unsupported", hostName)}
      />
    );
  if (failed)
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title={`Couldn't read ${hostName}'s port forwards.`}
        action={{ label: "Refresh", onPress: refresh }}
      />
    );
  if (lists === null) return <SkeletonRows count={3} />;
  const { owned, held } = lists;
  if (owned.length === 0 && held.length === 0)
    return (
      <EmptyState
        symbol="cable.connector"
        title={`Nothing is forwarded through ${hostName}.`}
        detail="When an agent forwards a port on this host, or another host holds one of its ports, it shows up here so you can stop or cut it."
      />
    );
  return (
    <>
      {owned.length > 0 && (
        <Group title="Forwards on this host">
          {owned.map((forward) => {
            const { state, tone, lines, action } = describeOwned(
              forward,
              hostId,
              machine,
            );
            const { boundPort, requestedPort } = forward.listen;
            return (
              <Line
                key={forward.forwardId}
                title={forward.description}
                port={boundPort ?? requestedPort}
                state={state}
                tone={tone}
                lines={lines}
                action={action}
                busy={busy === forward.forwardId}
                disabled={!canEdit || busy !== null}
                onPress={() => stop(forward)}
              />
            );
          })}
        </Group>
      )}
      {held.length > 0 && (
        <Group title="Ports other hosts hold here">
          {held.map((lease) => (
            <Line
              key={lease.leaseId}
              title={lease.description}
              port={lease.port}
              state={null}
              tone="muted"
              lines={[describeHeld(lease, machine)]}
              action="Cut"
              busy={busy === lease.leaseId}
              disabled={!canEdit || busy !== null}
              onPress={() => cut(lease)}
            />
          ))}
        </Group>
      )}
    </>
  );
}

function Line({
  title,
  port,
  state,
  tone,
  lines,
  action,
  busy,
  disabled,
  onPress,
}: {
  title: string;
  port: number;
  state: string | null;
  tone: "success" | "notice" | "accent" | "muted";
  lines: readonly string[];
  action: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <View style={styles.line}>
      <View style={styles.words}>
        <AppText kind="body">{title}</AppText>
        <AppText kind="footnote" tone={tone} style={styles.numbers}>
          {state === null ? `:${port}` : `:${port} · ${state}`}
        </AppText>
        {lines.map((line) => (
          <AppText
            key={line}
            kind="footnote"
            tone="muted"
            style={styles.numbers}
          >
            {line}
          </AppText>
        ))}
      </View>
      <PrimaryButton
        kind="secondary"
        label={action}
        busy={busy}
        disabled={disabled}
        style={styles.button}
        onPress={onPress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  words: { flex: 1, gap: 2 },
  numbers: { fontVariant: ["tabular-nums"] },
  button: { minHeight: 44, paddingHorizontal: 16 },
});
