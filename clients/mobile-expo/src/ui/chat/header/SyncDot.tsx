import { Pressable, StyleSheet, View } from "react-native";
import { useArtifactSyncStatus } from "@/components/epic-canvas/panels/use-artifact-sync-status";
import type { ArtifactSyncReading } from "@/lib/epic-sync-pill-state";
import { useAppearance } from "../../appearance";
import { AppText, haptic } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { Surface } from "../Chrome";

/**
 * Says that the task's artifacts stopped syncing. While the computer still
 * retries it stays away, as on today's phone app.
 */
export function SyncDot({ reading }: { reading: ArtifactSyncReading | null }) {
  const { colors } = useAppearance();
  const go = useNavigator();
  const status = useArtifactSyncStatus(reading);
  if (status.kind !== "stopped") return null;
  const { title, sentence, description } = status;
  return (
    <Surface style={styles.side} interactive>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={sentence}
        onPress={() => {
          haptic("tap");
          go.present({
            title,
            detents: "fit",
            render: () => (
              <AppText kind="body" tone="muted" style={styles.description}>
                {description}
              </AppText>
            ),
          });
        }}
        style={({ pressed }) => [styles.press, pressed && styles.pressed]}
      >
        <View style={[styles.dot, { backgroundColor: colors.notice }]} />
      </Pressable>
    </Surface>
  );
}

const styles = StyleSheet.create({
  side: { width: 44, borderRadius: 22 },
  press: { height: 44, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.45 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  description: { paddingHorizontal: 20, paddingBottom: 24 },
});
