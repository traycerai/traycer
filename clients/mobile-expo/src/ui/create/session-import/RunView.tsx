import { memo, useMemo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import {
  groupSessionImportFailures,
  importedCountNoun,
  sessionImportFailureDetailVaries,
  sessionImportNotImportedLine,
} from "@/components/session-import/session-import-model";
import {
  sessionImportDoneCount,
  sessionImportIsRunning,
  sessionImportRunCounts,
  useSessionImportRun,
  useSessionImportRunStore,
  type SessionImportRunState,
} from "@/stores/session-import/session-import-run-store";
import { useAppearance } from "../../appearance";
import {
  AppText,
  Chip,
  EmptyState,
  Group,
  PrimaryButton,
  Row,
  Symbol,
} from "../../parts";

/** An import under way, and what it left behind. */
export function RunView({ hostId }: { hostId: string }) {
  const run = useSessionImportRun(hostId);
  const again = () => useSessionImportRunStore.getState().reset(hostId);
  if (sessionImportIsRunning(run)) return <Running run={run} />;
  if (run.status === "error") {
    const refused = run.runId === null;
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title={
          refused
            ? "Import couldn’t start."
            : "Lost connection to the importing device."
        }
        detail={
          refused
            ? "Select your sessions again to retry."
            : "The import continues on that device."
        }
        action={{ label: "Back to sessions", onPress: again }}
      />
    );
  }
  return <Result run={run} onAgain={again} />;
}

function Running({ run }: { run: SessionImportRunState }) {
  const { colors } = useAppearance();
  const { titles, outcomes, total } = run;
  const done = sessionImportDoneCount(run);
  const sent = useMemo(() => [...titles], [titles]);
  return (
    <FlatList
      data={sent}
      extraData={outcomes}
      keyExtractor={([key]) => key}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: total, now: done }}
          accessibilityLiveRegion="polite"
          style={styles.head}
        >
          <AppText kind="title">
            {total === 0
              ? "Starting import…"
              : `Importing ${done.toLocaleString()} of ${total.toLocaleString()}`}
          </AppText>
          <View style={[styles.track, { backgroundColor: colors.fill }]}>
            <View
              style={[
                styles.bar,
                {
                  backgroundColor: colors.accent,
                  width: `${total === 0 ? 0 : Math.min(100, (done / total) * 100)}%`,
                },
              ]}
            />
          </View>
          <AppText kind="footnote" tone="muted">
            {run.attached
              ? "An import is already running on this device."
              : "You can leave this page. The import continues on that device."}
          </AppText>
        </View>
      }
      renderItem={({ item: [key, title] }) => (
        <SentRow title={title} done={outcomes.has(key)} />
      )}
    />
  );
}

const SentRow = memo(function SentRow({
  title,
  done,
}: {
  title: string;
  done: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.row}>
      <Symbol
        name={done ? "checkmark.circle.fill" : "circle"}
        size={18}
        color={done ? colors.success : colors.muted}
      />
      <AppText
        kind="body"
        tone={done ? undefined : "muted"}
        numberOfLines={1}
        style={styles.fill}
      >
        {title}
      </AppText>
    </View>
  );
});

function Result({
  run,
  onAgain,
}: {
  run: SessionImportRunState;
  onAgain: () => void;
}) {
  const { colors } = useAppearance();
  const { outcomes, titles, finalCounts } = run;
  const [open, setOpen] = useState(false);
  const { imported, skippedAlreadyImported } = sessionImportRunCounts({
    outcomes,
    finalCounts,
  });
  const failures = useMemo(
    () => groupSessionImportFailures([...outcomes.values()], titles),
    [outcomes, titles],
  );
  return (
    <FlatList
      data={open ? failures : []}
      keyExtractor={(group) => group.reason}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <View style={[styles.head, styles.middle]}>
          <Symbol
            name={imported > 0 ? "checkmark.circle" : "tray"}
            size={40}
            weight="light"
            color={imported > 0 ? colors.success : colors.muted}
          />
          <AppText kind="title" accessibilityRole="header">
            {imported === 0
              ? "Nothing was imported"
              : `Imported ${imported.toLocaleString()} ${importedCountNoun(imported)}`}
          </AppText>
          {imported > 0 && (
            <AppText kind="subhead" tone="muted">
              Ready in your task list.
            </AppText>
          )}
          {skippedAlreadyImported > 0 && (
            <AppText kind="subhead" tone="muted">
              {skippedAlreadyImported.toLocaleString()} already in Traycer
            </AppText>
          )}
          {failures.length > 0 && (
            <>
              <AppText kind="subhead" tone="muted" style={styles.centered}>
                {sessionImportNotImportedLine(failures)}
              </AppText>
              <Chip
                label={open ? "Hide details" : "Show details"}
                onPress={() => setOpen((shown) => !shown)}
              />
            </>
          )}
          <PrimaryButton
            kind="secondary"
            label={imported > 0 ? "Import more" : "Back to sessions"}
            onPress={onAgain}
          />
        </View>
      }
      renderItem={({ item }) => (
        <Group title={`${item.label} (${item.entries.length})`}>
          {item.entries.map((entry) => (
            <Row
              key={entry.selectionKey}
              title={entry.title}
              subtitle={
                sessionImportFailureDetailVaries(item.reason)
                  ? entry.detail
                  : undefined
              }
            />
          ))}
        </Group>
      )}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { paddingBottom: 24 },
  head: { gap: 12, padding: 16 },
  middle: { alignItems: "center", paddingTop: 40 },
  centered: { textAlign: "center" },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  bar: { height: 6, borderRadius: 3 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingHorizontal: 16,
  },
});
