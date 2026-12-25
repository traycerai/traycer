import { StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { Chip, haptic, MenuButton, toast, type Tone } from "../../parts";
import type { Remote } from "../../../live/directory/rpc";
import type { Artifact } from "../records";
import type { ArtifactStatus } from "./live";
import { setArtifactStatus, type SettableStatus } from "./writes";

const NAMES: Readonly<Record<ArtifactStatus, string>> = {
  0: "Todo",
  1: "In Progress",
  2: "Done",
  3: "Cancelled",
};
const TONES: Readonly<Record<ArtifactStatus, Tone>> = {
  0: "muted",
  1: "notice",
  2: "success",
  3: "muted",
};
const SETTABLE: readonly SettableStatus[] = [0, 1, 2];

export type Tracked = Extract<Artifact, { kind: "ticket" | "story" }>;

export function isTracked(artifact: Artifact): artifact is Tracked {
  return artifact.kind === "ticket" || artifact.kind === "story";
}

export function statusName(status: ArtifactStatus): string {
  return NAMES[status];
}

/** How far a ticket or story is. Other kinds draw nothing. */
export function StatusDot({ artifact }: { artifact: Artifact }) {
  const { colors } = useAppearance();
  if (!isTracked(artifact)) return null;
  const { status } = artifact;
  return (
    <View
      accessible
      accessibilityLabel={NAMES[status]}
      style={[
        styles.dot,
        { backgroundColor: colors[TONES[status]] },
        status === 3 && styles.faint,
      ]}
    />
  );
}

/** The choices of a status menu, the current one ticked. */
export function statusItems(remote: Remote, epicId: string, artifact: Tracked) {
  return SETTABLE.map((status) => ({
    title: NAMES[status],
    selected: artifact.status === status,
    onPress: () => {
      if (artifact.status === status) return;
      haptic("selection");
      setArtifactStatus(remote, epicId, artifact, status).catch(() =>
        toast({ message: "Couldn’t update status.", tone: "error" }),
      );
    },
  }));
}

export function StatusControl({
  remote,
  epicId,
  artifact,
  canEdit,
}: {
  remote: Remote;
  epicId: string;
  artifact: Tracked;
  canEdit: boolean;
}) {
  const chip = (
    <Chip
      label={NAMES[artifact.status]}
      symbol={artifact.status === 2 ? "checkmark.circle.fill" : "circle.fill"}
      tone={TONES[artifact.status]}
    />
  );
  return (
    <View style={styles.control}>
      {canEdit ? (
        <MenuButton items={statusItems(remote, epicId, artifact)}>
          {chip}
        </MenuButton>
      ) : (
        chip
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: 4 },
  faint: { opacity: 0.4 },
  control: { flexDirection: "row", paddingBottom: 14 },
});
