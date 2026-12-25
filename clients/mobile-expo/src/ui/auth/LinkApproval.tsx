import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { LinkLoginProgress } from "@/lib/auth/auth-service";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { AppText } from "../shell/controls";
import { Copy, paper, quiet, useSecondsUntil } from "./controls";

/**
 * The wait after a link code was sent. Until the service has taken the code
 * there is no `progress`, and so no number to compare.
 */
export function LinkApproval({
  progress,
}: {
  progress: LinkLoginProgress | null;
}) {
  return (
    <View style={styles.stack} accessibilityLiveRegion="polite">
      {progress?.matchCode && (
        <View
          accessible
          accessibilityLabel={`Your code: ${Array.from(progress.matchCode).join(" ")}`}
          style={styles.match}
        >
          <Copy kind="headline" color={quiet} style={null}>
            Your code
          </Copy>
          <Text maxFontSizeMultiplier={1.4} style={styles.digits}>
            {progress.matchCode}
          </Text>
        </View>
      )}
      <Copy kind="headline" color={paper} style={styles.center}>
        Waiting for approval on your computer…
      </Copy>
      {progress?.matchCode && (
        <Copy kind="subhead" color={quiet} style={styles.center}>
          If your computer asks, it should show this code.
        </Copy>
      )}
      <View style={styles.poll}>
        {progress === null ? (
          <ActivityIndicator color={paper} />
        ) : (
          <Poll progress={progress} />
        )}
      </View>
      <CopyDetails
        problem="Waiting for approval on your computer"
        color={quiet}
      />
    </View>
  );
}

function Poll({ progress }: { progress: LinkLoginProgress }) {
  const left = useSecondsUntil(progress.nextPollAtMs);
  const finishing = progress.phase === "finalizing";
  const waiting = progress.phase === "waiting" && left > 0;
  return (
    <>
      {!waiting && <ActivityIndicator color={paper} />}
      <AppText kind="footnote" style={styles.count}>
        {finishing
          ? "Approved — finishing sign-in"
          : waiting
            ? `Checking again in ${left}s`
            : "Checking…"}
      </AppText>
    </>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 10, alignItems: "center" },
  match: { alignItems: "center", paddingBottom: 6 },
  digits: {
    color: paper,
    fontSize: 72,
    lineHeight: 84,
    fontWeight: "600",
    letterSpacing: 6,
    fontVariant: ["tabular-nums"],
  },
  center: { textAlign: "center" },
  poll: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  count: { color: quiet, fontVariant: ["tabular-nums"] },
});
