import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  keyedPortForwardEventsNewestFirst,
  portForwardEventLabel,
  portForwardListenPort,
} from "@/lib/port-forward/port-forward-display";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import type { ComputerClient } from "../../../client";
import { call, messageOf, type Remote } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { useHosts } from "../../create/computers/placement";
import {
  AppText,
  ContextMenu,
  haptic,
  type MenuItem,
  Symbol,
  toast,
} from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { openNewBrowser } from "../browser";
import { useOpenOnPhone } from "../browser/on-phone";

/** What needs a person comes first, then the oldest. */
export function sortPortForwards(
  forwards: readonly ChatPortForward[],
): readonly ChatPortForward[] {
  return [...forwards].sort(
    (a, b) =>
      Number(b.state === "interrupted") - Number(a.state === "interrupted") ||
      a.createdAtMs - b.createdAtMs,
  );
}

/** A chat's port forwards, for its Background panel. It draws rows only. */
export function ChatPortForwards({
  computer,
  remote,
  taskId,
  forwards,
  canStop,
}: {
  /** The computer in use, which knows the others' names. */
  computer: ComputerClient;
  /** The chat's own computer, which owns its forwards. */
  remote: Remote;
  taskId: string;
  /** From the chat's stream, which updates them. */
  forwards: readonly ChatPortForward[];
  canStop: boolean;
}) {
  const { hosts } = useHosts(computer);
  return sortPortForwards(forwards).map((forward) => (
    <ForwardRow
      key={forward.forwardId}
      computer={computer}
      remote={remote}
      taskId={taskId}
      forward={forward}
      canStop={canStop}
      machine={(hostId) =>
        hosts.find((host) => host.hostId === hostId)?.name ?? "another computer"
      }
    />
  ));
}

function ForwardRow({
  computer,
  remote,
  taskId,
  forward,
  canStop,
  machine,
}: {
  computer: ComputerClient;
  remote: Remote;
  taskId: string;
  forward: ChatPortForward;
  canStop: boolean;
  machine: (hostId: string) => string;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const { forwardId, description, listen, target, stateReason } = forward;
  const interrupted = forward.state === "interrupted";
  const port = portForwardListenPort(forward);
  const openOnPhone = useOpenOnPhone(
    computer,
    taskId,
    listen.hostId === remote.hostId ? remote : null,
  );

  async function stop() {
    setStopping(true);
    try {
      await call(remote, "portForward.stop", { forwardId }, null);
    } catch (error) {
      toast({
        tone: "error",
        message: `Couldn't stop the port forward. ${messageOf(error)}`,
      });
    } finally {
      setStopping(false);
    }
  }
  const actions: MenuItem[] = [
    ...(interrupted
      ? []
      : [
          {
            title: `Open localhost:${port}`,
            symbol: "globe" as const,
            onPress: () =>
              openNewBrowser(
                navigator,
                { computer, taskId, hostId: listen.hostId },
                `http://localhost:${port}`,
              ),
          },
          ...(openOnPhone === null
            ? []
            : [
                {
                  title: "Open on this phone",
                  symbol: "iphone" as const,
                  onPress: () => openOnPhone(`http://localhost:${port}`),
                },
              ]),
        ]),
    ...(canStop
      ? [
          {
            title: interrupted ? "Clear" : "Stop",
            symbol: interrupted ? ("xmark" as const) : ("stop" as const),
            destructive: true,
            disabled: stopping,
            onPress: () => void stop(),
          },
        ]
      : []),
  ];
  return (
    <View>
      <ContextMenu items={actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open, busy: stopping }}
          onPress={() => {
            haptic("selection");
            setOpen(!open);
          }}
          style={({ pressed }) => [
            styles.row,
            pressed && { backgroundColor: colors.selected },
            stopping && styles.off,
          ]}
        >
          <Symbol name="cable.connector" size={17} color={colors.muted} />
          <AppText kind="subhead" numberOfLines={1} style={styles.grow}>
            {description}
          </AppText>
          <AppText kind="footnote" tone="muted" style={styles.numbers}>
            :{port}
          </AppText>
          <AppText kind="footnote" tone={interrupted ? "notice" : "success"}>
            {interrupted ? "Interrupted" : "Forwarding"}
          </AppText>
          <Symbol
            name={open ? "chevron.down" : "chevron.right"}
            size={11}
            weight="semibold"
            color={colors.muted}
          />
        </Pressable>
      </ContextMenu>
      {open && (
        <View style={styles.detail}>
          <AppText kind="footnote" tone="muted" style={styles.numbers}>
            {machine(listen.hostId)}:{port} → {machine(target.hostId)}:
            {target.port}
          </AppText>
          {stateReason !== null && (
            <AppText kind="footnote" tone={interrupted ? "notice" : "muted"}>
              {stateReason}
            </AppText>
          )}
          {keyedPortForwardEventsNewestFirst(forward.recentEvents).map(
            ({ key, event }) => (
              <AppText key={key} kind="footnote" tone="muted">
                {portForwardEventLabel(event.kind)} ·{" "}
                {formatRelativeTimestamp(event.atMs, Date.now())}
              </AppText>
            ),
          )}
          <View style={styles.actions}>
            {actions.map(({ title, destructive, disabled, onPress }) => (
              <Pressable
                key={title}
                accessibilityRole="button"
                disabled={disabled}
                onPress={onPress}
                style={styles.action}
              >
                <AppText
                  kind="subhead"
                  weight="600"
                  tone={destructive ? "error" : "accent"}
                >
                  {title}
                </AppText>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  off: { opacity: 0.45 },
  numbers: { fontVariant: ["tabular-nums"] },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
  },
  detail: { gap: 3, paddingLeft: 44, paddingRight: 16, paddingBottom: 6 },
  actions: { flexDirection: "row", gap: 20 },
  action: { minHeight: 44, justifyContent: "center" },
});
