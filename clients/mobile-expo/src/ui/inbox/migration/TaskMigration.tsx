import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { EpicMigrationPhase } from "@traycer/protocol/host/epic/subscribe";
import { WAITING_FOR_CONNECTION } from "@/lib/connection-copy";
import { ownValue } from "@/lib/own-value";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import type { ComputerClient } from "../../../client";
import { call, homeOf, messageOf, remoteOf } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import {
  AppText,
  EmptyState,
  Group,
  PrimaryButton,
  Row,
  Symbol,
  toast,
} from "../../parts";

const STARTING: EpicMigrationSlice = {
  status: "running",
  phase: "prepare",
  chunksDone: 0,
  chunksTotal: 1,
};
const RUNNING_LONG_MS = 60_000;
const steps: readonly { phase: EpicMigrationPhase; label: string }[] = [
  { phase: "prepare", label: "Prepare" },
  { phase: "upload", label: "Upload data" },
  { phase: "finalize", label: "Finalize" },
];
const failures = {
  SOURCE: "This task couldn’t be read. Try again.",
  BINDING: "This task changed while it was being updated. Try again.",
  OBJECT: "One of this task’s files couldn’t be loaded. Try again.",
  CHAT: "One of this task’s conversations couldn’t be moved. Try again.",
  PUBLISH: "The updated task couldn’t be saved. Try again.",
};

/**
 * Stands in for a task's pages while its computer brings an old task up to
 * date, which its chats cannot be read before.
 */
export function TaskMigration({
  computer,
  taskId,
  migration: told,
  onClose,
}: {
  computer: ComputerClient;
  taskId: string;
  migration: EpicMigrationSlice;
  onClose: () => void;
}) {
  // A retry shows as running until the computer says something newer.
  const [retried, setRetried] = useState<EpicMigrationSlice | null>(null);
  const migration = retried === told ? STARTING : told;
  const { status, failureCode } = migration;
  const retry = () => {
    setRetried(told);
    Promise.resolve()
      .then(() =>
        call(
          remoteOf(homeOf(computer)),
          "epic.retryMigration",
          { epicId: taskId },
          null,
        ),
      )
      .catch((error: unknown) => {
        setRetried(null);
        toast({ message: messageOf(error), tone: "error" });
      });
  };
  if (status === "idle") return null;
  return (
    <View style={styles.page}>
      {status === "running" ? (
        <Running migration={migration} onClose={onClose} />
      ) : status === "not-allowed" ? (
        <EmptyState
          symbol="lock"
          title="This task needs an update"
          detail="This task must be upgraded before it can open, and only an owner or editor can perform the upgrade. Ask an owner or editor to open it once, then try again."
          action={{ label: "Close task", onPress: onClose }}
        />
      ) : (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Migration didn’t finish"
          detail={
            ownValue(failures, failureCode ?? "") ??
            "Something interrupted the migration. Your data is safe - you can retry now."
          }
        >
          <PrimaryButton label="Retry" onPress={retry} style={styles.retry} />
          <PrimaryButton
            kind="secondary"
            label="Close task"
            onPress={onClose}
          />
        </EmptyState>
      )}
    </View>
  );
}

function Running({
  migration: { phase, chunksDone, chunksTotal, waitingForConnection },
  onClose,
}: {
  migration: EpicMigrationSlice;
  onClose: () => void;
}) {
  const { colors } = useAppearance();
  const [takesLong, setTakesLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTakesLong(true), RUNNING_LONG_MS);
    return () => clearTimeout(timer);
  }, []);
  const at = Math.max(
    0,
    steps.findIndex((step) => step.phase === phase),
  );
  const uploaded =
    phase === "upload" && chunksTotal > 0
      ? Math.min(1, chunksDone / chunksTotal)
      : null;
  return (
    <>
      <View style={styles.words}>
        <AppText kind="title" accessibilityRole="header" style={styles.middle}>
          Migrating your task
        </AppText>
        <AppText
          kind="subhead"
          tone="muted"
          accessibilityLiveRegion="polite"
          style={styles.middle}
        >
          {waitingForConnection
            ? WAITING_FOR_CONNECTION
            : takesLong
              ? "This is taking longer than usual. You can work in other tasks meanwhile."
              : "This usually takes under a minute."}
        </AppText>
      </View>
      <Group>
        {steps.map(({ phase: step, label }, index) => (
          <Row
            key={step}
            title={label}
            leading={
              index === at ? (
                <ActivityIndicator size="small" color={colors.muted} />
              ) : (
                <Symbol
                  name={index < at ? "checkmark.circle.fill" : "circle"}
                  size={20}
                  color={index < at ? colors.accent : colors.muted}
                />
              )
            }
            value={
              index === at && uploaded !== null
                ? `${Math.round(uploaded * 100)}%`
                : undefined
            }
          />
        ))}
      </Group>
      {uploaded !== null && (
        <View
          accessible={false}
          style={[styles.track, { backgroundColor: colors.fill }]}
        >
          <View
            style={[
              styles.done,
              { width: `${uploaded * 100}%`, backgroundColor: colors.accent },
            ]}
          />
        </View>
      )}
      <PrimaryButton
        kind="secondary"
        label="Close task"
        onPress={onClose}
        style={styles.close}
      />
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, justifyContent: "center" },
  words: { gap: 8, paddingHorizontal: 32, paddingBottom: 8 },
  middle: { textAlign: "center" },
  track: {
    height: 4,
    borderRadius: 2,
    marginHorizontal: 32,
    marginTop: 16,
    overflow: "hidden",
  },
  done: { height: 4, borderRadius: 2 },
  retry: { marginTop: 8 },
  close: { marginTop: 24, marginHorizontal: 32 },
});
