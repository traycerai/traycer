import { Pressable, StyleSheet } from "react-native";
import type { DeletedRow } from "@/components/settings/skill-store/skill-list-model";
import { useViewerLock } from "@/components/settings/skill-store/viewer-lock";
import {
  useSkillRestore,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  useTraycerSkillChange,
  useTraycerSkillChanging,
} from "@/hooks/skill-store/use-traycer-skill-mutation";
import { ActivityIndicator } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";
import { useSkillEnvironment } from "./scope";

function RestoreButton({
  name,
  busy,
  onPress,
}: {
  name: string;
  busy: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const locked = useViewerLock();
  if (busy) return <ActivityIndicator color={colors.muted} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Restore ${name}`}
      accessibilityHint={locked ?? undefined}
      disabled={locked !== null}
      hitSlop={12}
      onPress={onPress}
      style={({ pressed }) => (pressed || locked !== null) && styles.off}
    >
      <AppText kind="body" tone="accent">
        Restore
      </AppText>
    </Pressable>
  );
}

/** Brings a removed skill back, or says that a restore waits already. */
export function RestoreSkill({ row }: { row: DeletedRow }) {
  const { environmentId } = useSkillEnvironment();
  const { skill, restore, waiting } = row;
  const back = useSkillRestore(environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  if (restore === null)
    return waiting ? (
      <AppText kind="footnote" tone="notice">
        A restore is waiting.
      </AppText>
    ) : null;
  return (
    <RestoreButton
      name={skill.name}
      busy={writing}
      onPress={() =>
        back.mutate({ base: skill.deleted.version, version: restore })
      }
    />
  );
}

export function RestoreTraycerSkill({ name }: { name: string }) {
  const { environmentId } = useSkillEnvironment();
  const change = useTraycerSkillChange(environmentId, name);
  const changing = useTraycerSkillChanging(environmentId, name);
  return (
    <RestoreButton
      name={name}
      busy={changing}
      onPress={() => change.mutate(true)}
    />
  );
}

const styles = StyleSheet.create({ off: { opacity: 0.4 } });
