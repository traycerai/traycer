import { ActivityIndicator, StyleSheet, View } from "react-native";
import { formatStopwatch } from "@/lib/format-duration";
import {
  CANCEL,
  CANCEL_AND_KEEP_THE_DRAFT,
} from "@/lib/sandboxes/sandbox-strings";
import { useElapsed } from "../../chat/segments/work/clock";
import { AppText, Chip, haptic } from "../../parts";
import { useStage } from "../../shell/navigator";
import { useNewSandbox } from "../computers/new-sandbox";
import { AutoStart, startsByTyping } from "./AutoStart";
import {
  cancelStart,
  useSandboxStarts,
  type SandboxStart,
} from "./sandbox-starts";

/** What a Send does with the draft's sandbox, or how far its start has got. */
export function SandboxLine({
  draftId,
  plan,
}: {
  draftId: string;
  plan: {
    readonly text: string;
    readonly action: string;
    readonly onStart: () => void;
  } | null;
}) {
  const start = useSandboxStarts(({ running }) => running[draftId]);
  const stopped = useSandboxStarts((state) => state.stopped[draftId]);
  const { computer } = useStage();
  const pick = useNewSandbox(draftId, computer.remote?.userId ?? null);
  if (start !== undefined) return <Progress start={start} />;
  if (stopped === undefined && plan === null) return null;
  const words = plan !== null && (
    <>
      <AppText kind="footnote" tone="muted">
        {plan.text}
      </AppText>
      <View style={styles.actions}>
        <Chip
          label={plan.action}
          symbol="play.fill"
          onPress={() => {
            haptic("tap");
            plan.onStart();
          }}
        />
      </View>
    </>
  );
  return (
    <View style={styles.line}>
      {stopped !== undefined && (
        <AppText kind="footnote" tone="notice" accessibilityRole="alert">
          {stopped}
        </AppText>
      )}
      {plan !== null && pick !== null && startsByTyping(pick) ? (
        <AutoStart draftId={draftId} pick={pick} onStart={plan.onStart}>
          {words}
        </AutoStart>
      ) : (
        words
      )}
    </View>
  );
}

function Progress({ start }: { start: SandboxStart }) {
  const { draftId, label, startedAt, message, sending } = start;
  const seconds = useElapsed(startedAt, 0, null);
  return (
    <View style={styles.line}>
      <View style={styles.step} accessible accessibilityLabel={label}>
        <ActivityIndicator size="small" />
        <AppText kind="footnote" tone="muted" style={styles.words}>
          {label} · {formatStopwatch(seconds)}
        </AppText>
      </View>
      {!sending && (
        <View style={styles.actions}>
          <Chip
            label={message === null ? CANCEL : CANCEL_AND_KEEP_THE_DRAFT}
            onPress={() => {
              haptic("tap");
              cancelStart(draftId);
            }}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { gap: 8, paddingHorizontal: 4, paddingTop: 10 },
  step: { flexDirection: "row", alignItems: "center", gap: 8 },
  words: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row" },
});
