import type { ReactNode } from "react";
import { ActivityIndicator } from "react-native";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useSkillsSwitch } from "@/hooks/skill-store/use-skill-settings-mutations";
import { useAppearance } from "../../appearance";
import { Group, Row } from "../../settings/controls";
import type { SkillLists } from "./lists";
import { useSkillEnvironment } from "./scope";

export function Spinner({ label }: { label: string }) {
  const { colors } = useAppearance();
  return (
    <ActivityIndicator
      style={{ padding: 24 }}
      accessibilityLabel={label}
      color={colors.muted}
    />
  );
}

/** A read that failed, with the way to try it again. */
export function ReadFailed({
  message,
  retry,
}: {
  message: string;
  retry: () => void;
}) {
  return (
    <Group>
      <Row
        label={message}
        detail="Try again"
        symbol="arrow.clockwise"
        chevron={false}
        onPress={retry}
      />
    </Group>
  );
}

/**
 * Above what a list read shows: that it failed, or that it is on its way.
 * `found` is whether the last answer holds what the page is about.
 */
export function ListsStatus({
  lists,
  found,
}: {
  lists: SkillLists;
  found: boolean;
}) {
  const { name } = useSkillEnvironment();
  if (lists.status === "failed")
    return (
      <ReadFailed
        message={skillsReadFailed(name)}
        retry={() => void lists.reread()}
      />
    );
  return found ? null : <Spinner label="Loading skills" />;
}

/** Says that skills are off here, with the way back for whoever may turn them on. */
export function SkillsOff({ lists }: { lists: SkillLists }): ReactNode {
  const { environmentId } = useSkillEnvironment();
  const turn = useSkillsSwitch(environmentId);
  const list = lists.read?.list;
  if (list === undefined || list.skillsOn) return null;
  return (
    <Group>
      <Row
        label="Skills are off. Agents get only Traycer's skills."
        symbol="exclamationmark.triangle"
      />
      {list.reviewer && (
        <Row
          label="Turn on"
          chevron={false}
          busy={turn.isPending}
          onPress={() => turn.mutate(true)}
        />
      )}
    </Group>
  );
}
