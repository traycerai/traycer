import type { SFSymbol } from "expo-symbols";
import { type ReactNode, useEffect } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, View } from "react-native";
import {
  DISK_FULL_SIGN_IN_BODY,
  DISK_FULL_SIGN_IN_TITLE,
} from "@traycer-clients/shared/auth/sign-in-storage";
import {
  clockCanMakeValidBearersLookExpired,
  describeClockOffset,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import { startAppServerClockMonitor } from "@/lib/clock/app-server-clock";
import { useServerClockSkew } from "@/lib/clock/use-server-clock-skew";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import { ConnectionStrip } from "./ConnectionStrip";
import { AppText, Symbol } from "./controls";
import { useFrame } from "./frame-context";
import { useWaiting, wordsFor } from "./Waiting";

/** What is wrong right now, under the bar of the page. Each goes by itself. */
export function Notices({
  computer,
  top,
  children,
}: {
  computer: ComputerClient | null;
  top: number;
  children: ReactNode;
}) {
  const { trouble, retry } = useFrame();
  const waiting = useWaiting();
  const clock = useServerClockSkew();
  const full = useAuthStore((state) => state.signInStorageLow);
  useEffect(() => startAppServerClockMonitor(), []);
  return (
    <View pointerEvents="box-none" style={[styles.place, { top }]}>
      {clock.verdict === "skewed" && clock.offsetMs !== null && (
        <Notice
          symbol="clock.badge.exclamationmark"
          words={`Your system clock appears to be ${describeClockOffset(clock.offsetMs)}. ${
            clockCanMakeValidBearersLookExpired(clock)
              ? "Traycer can’t connect until it’s corrected."
              : "Times shown in the app will be wrong until it’s corrected."
          }`}
        />
      )}
      {full && (
        <Notice
          symbol="externaldrive.badge.exclamationmark"
          words={`${DISK_FULL_SIGN_IN_TITLE} ${DISK_FULL_SIGN_IN_BODY}`}
        />
      )}
      {trouble && !waiting && (
        <Notice
          symbol={wordsFor(trouble).symbol}
          words={wordsFor(trouble).title}
          action={wordsFor(trouble).retry ? retry : undefined}
        />
      )}
      {children}
      {computer && <ConnectionStrip computer={computer} />}
    </View>
  );
}

function Notice({
  symbol,
  words,
  action,
}: {
  symbol: SFSymbol;
  words: string;
  /** Tries again. */
  action?: () => void;
}) {
  const { colors } = useAppearance();
  useEffect(() => AccessibilityInfo.announceForAccessibility(words), [words]);
  return (
    <View
      style={[
        styles.notice,
        { backgroundColor: colors.row, borderColor: colors.notice },
      ]}
    >
      <Symbol name={symbol} size={16} color={colors.notice} />
      <AppText kind="footnote" style={{ flexShrink: 1 }}>
        {words}
      </AppText>
      {action && (
        <Pressable accessibilityRole="button" hitSlop={14} onPress={action}>
          <AppText kind="footnote" tone="accent" weight="600">
            Try again
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  place: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    gap: 8,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    maxWidth: 560,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
