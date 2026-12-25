import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import { useAppearance } from "../../../../appearance";
import type { MenuItem } from "../../../../shell/bar";
import { MenuButton } from "../../../../shell/menu";
import { ServerUnavailableError } from "../../../accountReads";
import { Symbol } from "../../../controls";
import { ReadFailed, useDotColor } from "../parts";

export type Tone = "success" | "warning" | "destructive" | "quiet";

/** What a version waits for, in the reference's words. */
export const PILL = {
  decide: "Needs your decision",
  waiting: "Waiting for an editor",
  changed: "Setup changed",
} as const;

/** A failed setup read, with a way to read again. */
export function SetupFailed({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <ReadFailed
      label={setupErrorText.load}
      // Any other reason is the service's status code, which helps nobody.
      error={
        error instanceof ServerUnavailableError
          ? error
          : new Error(setupErrorText.load)
      }
      busy={retrying}
      onRetry={onRetry}
    />
  );
}

/** A row's second line: how it stands, in color, then what is known of it. */
export function Standing({
  tone,
  state,
  about,
}: {
  tone: Tone | null;
  state: string | null;
  about: string | null;
}) {
  const { colors } = useAppearance();
  const color = useDotColor();
  const tint = {
    success: color("awake"),
    warning: color("warning"),
    destructive: colors.error,
    quiet: colors.muted,
  };
  if (state === null && !about) return null;
  return (
    <View style={styles.standing}>
      {tone !== null && (
        <View style={[styles.dot, { backgroundColor: tint[tone] }]} />
      )}
      <Text style={{ flex: 1, color: colors.muted, ...styles.small }}>
        {state !== null && (
          <Text style={tone === "destructive" && { color: colors.error }}>
            {state}
          </Text>
        )}
        {state !== null && !!about && " · "}
        {about}
      </Text>
    </View>
  );
}

/** The button at the end of a row that opens what can be done with it. */
export function More({
  label,
  items,
}: {
  label: string;
  items: readonly MenuItem[];
}) {
  const { colors } = useAppearance();
  return (
    <MenuButton items={items}>
      <View
        accessibilityRole="button"
        accessibilityLabel={label}
        style={styles.more}
      >
        <Symbol name="ellipsis" size={18} color={colors.muted} />
      </View>
    </MenuButton>
  );
}

/** Text on a card, where it has no rows to show. */
export function Blank({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text style={[styles.blank, { color: colors.muted }]}>{children}</Text>
  );
}

const styles = StyleSheet.create({
  standing: { flexDirection: "row", gap: 7 },
  dot: { width: 7, height: 7, borderRadius: 4, marginTop: 6 },
  small: { fontSize: 13, lineHeight: 18 },
  more: {
    width: 44,
    height: 44,
    marginRight: -12,
    marginVertical: -8,
    alignItems: "center",
    justifyContent: "center",
  },
  blank: { fontSize: 15, lineHeight: 20, padding: 16 },
});
