import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { describeRefusedChange } from "@/lib/refused-change-copy";
import type { ComputerClient } from "../../../client";
import { call } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { AppText, Chip, EmptyState } from "../../shell/controls";
import { toast } from "../../shell/toast";
import { useTaskLive } from "../live";
import { failureText, Refusal } from "../writes";

async function dismiss(
  { remote }: ComputerClient,
  taskId: string,
  id: string,
): Promise<void> {
  if (remote === null) throw new Refusal("Reconnect to this computer.");
  await call(
    remote,
    "epic.refusedChanges.dismiss",
    { epicId: taskId, ids: [id] },
    null,
  );
}

/** The person's changes to the task that were refused after they were made. */
export function PendingChanges({
  computer,
  taskId,
}: {
  computer: ComputerClient;
  taskId: string;
}) {
  const { live } = useTaskLive(computer, taskId);
  const { refusedChanges } = live.sync;
  if (refusedChanges.length === 0)
    return <EmptyState symbol="checkmark.circle" title="Nothing outstanding" />;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      {refusedChanges.map((change) => (
        <Refused
          key={change.id}
          change={change}
          dismiss={
            computer.remote?.unaryVersion("epic.refusedChanges.dismiss")
              ? () => dismiss(computer, taskId, change.id)
              : null
          }
        />
      ))}
    </ScrollView>
  );
}

function Refused({
  change,
  dismiss,
}: {
  change: RefusedChange;
  dismiss: (() => Promise<void>) | null;
}) {
  const { colors } = useAppearance();
  const [asked, setAsked] = useState(false);
  const { commentText } = change;
  async function press(run: () => Promise<void>) {
    if (asked) return;
    setAsked(true);
    try {
      await run();
    } catch (error) {
      setAsked(false);
      toast({
        tone: "error",
        message: failureText(error, "Couldn’t dismiss the notice."),
      });
    }
  }
  return (
    <View style={[styles.card, { backgroundColor: colors.row }]}>
      <View style={styles.head}>
        <AppText kind="body" weight="600" style={styles.name}>
          {describeRefusedChange(change)}
        </AppText>
        <AppText kind="footnote" weight="600" tone="error">
          Not saved
        </AppText>
      </View>
      <AppText kind="footnote" tone="muted">
        This change was refused after you made it. Make it again if you still
        want it.
      </AppText>
      {commentText !== null && (
        <AppText kind="subhead" selectable>
          {commentText}
        </AppText>
      )}
      <View style={styles.actions}>
        {commentText !== null && (
          <Chip
            label="Copy text"
            onPress={() =>
              void Clipboard.setStringAsync(commentText).then(() =>
                toast({ tone: "success", message: "Copied" }),
              )
            }
          />
        )}
        {dismiss !== null && (
          <Chip
            label={asked ? "Dismissing…" : "Dismiss"}
            onPress={() => void press(dismiss)}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 12, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 28 },
  card: { gap: 8, padding: 14, borderRadius: 16 },
  head: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  name: { flex: 1 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
