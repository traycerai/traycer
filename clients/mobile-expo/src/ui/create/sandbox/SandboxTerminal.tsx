import { type ReactElement, useEffect, useEffectEvent } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { formatStopwatch } from "@/lib/format-duration";
import { stageConfigurationCopy } from "@/lib/sandboxes/sandbox-stage-model";
import {
  DONT_OPEN_TERMINAL,
  OPEN_TERMINAL,
  sandboxAwakeChargeSentence,
} from "@/lib/sandboxes/sandbox-strings";
import type { ComputerClient, Task } from "../../../client";
import { common } from "../../appearance";
import { useElapsed } from "../../chat/segments/work/clock";
import { AppText, haptic, PrimaryButton } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import {
  openTerminal,
  type TerminalTarget,
} from "../../tools/terminal/TerminalScreen";
import { payerOf } from "./payer";
import {
  cancelTerminal,
  forgetStopped,
  startKey,
  startTerminal,
  type TerminalSandbox,
  type TerminalStart,
  useTerminalStarts,
  watchStart,
} from "./terminal-start";

/** The sandbox a terminal would have to wake, or null for any other computer. */
export function restingSandbox(
  host: HostScopeOption | undefined,
): TerminalSandbox | null {
  return host !== undefined && isSleepingSandboxPick(host)
    ? { kind: "resting", hostId: host.hostId, name: host.name }
    : null;
}

/** Opens a terminal on a sandbox that is not running yet. */
export function SandboxTerminal({
  computer,
  task,
  sandbox,
  host,
  header,
}: {
  computer: ComputerClient;
  /** Null for the start page. */
  task: Task | null;
  /** Null while an earlier start runs and nothing new was chosen. */
  sandbox: TerminalSandbox | null;
  /** The sandbox's own row, once it exists. */
  host: HostScopeOption | null;
  header: ReactElement | null;
}) {
  const navigator = useNavigator();
  const { bottom } = useSafeAreaInsets();
  const key = startKey(task);
  const start = useTerminalStarts(({ running }) => running[key]);
  const stopped = useTerminalStarts((state) => state.stopped[key]);
  const show = (target: TerminalTarget) =>
    openTerminal(navigator, computer, task, target);
  const arrived = useEffectEvent(show);
  const active = useScreenActive();
  useEffect(
    () => (active ? watchStart(key, (target) => arrived(target)) : undefined),
    [active, key],
  );
  const chosen = sandbox?.kind === "new" ? sandbox.choice : sandbox?.hostId;
  useEffect(() => () => forgetStopped(key), [key, chosen]);
  const payer =
    sandbox?.kind === "new"
      ? sandbox.choice.configuration
      : host === null
        ? null
        : payerOf(host);
  return (
    <View style={common.fill}>
      <ScrollView contentInsetAdjustmentBehavior="automatic">
        {header}
        <View style={styles.words}>
          {start !== undefined ? (
            <Progress start={start} />
          ) : (
            <>
              {stopped !== undefined && (
                <AppText
                  kind="footnote"
                  tone="notice"
                  accessibilityRole="alert"
                >
                  {stopped}
                </AppText>
              )}
              {sandbox !== null && (
                <AppText kind="footnote" tone="muted">
                  {[
                    sandbox.kind === "new"
                      ? "Opening the terminal creates this sandbox."
                      : "Opening the terminal wakes this sandbox.",
                    sandboxAwakeChargeSentence(
                      payer === null ? null : stageConfigurationCopy(payer),
                    ),
                  ].join(" ")}
                </AppText>
              )}
            </>
          )}
        </View>
      </ScrollView>
      <View style={[styles.foot, { paddingBottom: Math.max(12, bottom) }]}>
        {start !== undefined ? (
          <PrimaryButton
            kind="secondary"
            label={DONT_OPEN_TERMINAL}
            onPress={() => {
              haptic("tap");
              cancelTerminal(key);
            }}
          />
        ) : (
          <PrimaryButton
            label={OPEN_TERMINAL}
            disabled={sandbox === null}
            onPress={() => {
              if (sandbox === null) return;
              haptic("tap");
              startTerminal({ computer, task, sandbox, open: show });
            }}
          />
        )}
      </View>
    </View>
  );
}

function Progress({ start }: { start: TerminalStart }) {
  const { label, startedAt } = start;
  const seconds = useElapsed(startedAt, 0, null);
  return (
    <View style={styles.step} accessible accessibilityLabel={label}>
      <ActivityIndicator size="small" />
      <AppText kind="footnote" tone="muted" style={styles.clock}>
        {label} · {formatStopwatch(seconds)}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  words: { paddingHorizontal: 20, paddingVertical: 12, gap: 8 },
  step: { flexDirection: "row", alignItems: "center", gap: 8 },
  clock: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  foot: { paddingHorizontal: 16, paddingTop: 10 },
});
