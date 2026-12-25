import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { formatClockDuration } from "@/lib/format-duration";
import type { DeviceFlowProgress } from "@/lib/auth/auth-service";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { AppText, haptic, Symbol } from "../shell/controls";
import {
  AuthButton,
  Copy,
  Panel,
  paper,
  quiet,
  TextButton,
  useSecondsUntil,
} from "./controls";
import { authService } from "./session";

/** What the welcome screen says while the approval page is open. */
export function BrowserApproval({
  progress,
}: {
  progress: DeviceFlowProgress;
}) {
  const left = useSecondsUntil(progress.expiresAtMs);
  // An approved code can’t expire any more.
  const finishing = progress.phase === "finalizing";
  const expired = !finishing && left === 0;
  const standing = finishing
    ? "Approved - finishing sign-in"
    : expired
      ? "Approval code expired"
      : "Waiting for approval";
  return (
    <View style={styles.stack}>
      <View style={styles.heading}>
        <Copy kind="title" color={paper} style={styles.center}>
          Approve in your browser
        </Copy>
        <Copy kind="subhead" color={quiet} style={styles.center}>
          After you approve, Traycer will continue here.
        </Copy>
      </View>
      <Panel>
        <View style={styles.row} accessibilityLiveRegion="polite">
          {expired ? (
            <Symbol name="exclamationmark.circle" size={17} color={quiet} />
          ) : (
            <ActivityIndicator color={paper} />
          )}
          <View style={styles.standing}>
            <AppText kind="subhead" style={styles.status}>
              {standing}
            </AppText>
            {!finishing && !expired && (
              <AppText kind="footnote" style={styles.time}>
                Expires in {formatClockDuration(left)}
              </AppText>
            )}
          </View>
        </View>
        <CopyRow label="Device code" value={progress.userCode} code />
        <CopyRow
          label="Approval address"
          value={progress.verificationUri}
          code={false}
        />
      </Panel>
      <AuthButton
        label="Open approval page"
        symbol="safari"
        prominent
        busy={false}
        disabled={finishing}
        onPress={() => authService.openVerificationPage()}
      />
      <TextButton
        label="Taking too long? Start over"
        onPress={() => void authService.signIn()}
      />
      <CopyDetails problem={standing} color={quiet} />
    </View>
  );
}

function CopyRow({
  label,
  value,
  code,
}: {
  label: string;
  value: string;
  code: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      accessibilityHint="Copies it"
      onPress={() => {
        void Clipboard.setStringAsync(value).then((written) => {
          if (!written) return;
          haptic("success");
          setCopied(true);
        });
      }}
      style={({ pressed }) => [
        styles.row,
        styles.divided,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.value}>
        <AppText kind="footnote" style={{ color: quiet }}>
          {label}
        </AppText>
        <AppText kind="body" style={[styles.text, code && styles.code]}>
          {value}
        </AppText>
      </View>
      <Symbol
        name={copied ? "checkmark" : "doc.on.doc"}
        size={16}
        color={copied ? paper : quiet}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  heading: { gap: 4 },
  center: { textAlign: "center" },
  row: {
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  // Large text puts the time on a line of its own.
  standing: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
  },
  status: { flexGrow: 1, color: paper },
  time: { color: quiet, fontVariant: ["tabular-nums"] },
  divided: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(255,255,255,.24)",
  },
  pressed: { backgroundColor: "rgba(255,255,255,.12)" },
  value: { flex: 1, gap: 2 },
  text: { color: paper },
  code: { fontFamily: "Menlo", letterSpacing: 1.5 },
});
