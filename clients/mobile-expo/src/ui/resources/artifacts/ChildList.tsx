import { displayTitle } from "@/lib/display-title";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Group, Row } from "../../parts";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import type { Records } from "../records";
import { KindSymbol } from "./kinds";
import { openArtifact } from "./open";
import { isTracked, StatusDot, statusName } from "./status";

/** The artifacts directly under this one, last changed first. */
export function ChildList({
  task,
  artifactId,
  records,
}: {
  task: TaskRef;
  artifactId: string;
  records: Records;
}) {
  const go = useNavigator();
  const children = useMemo(
    () =>
      records.artifacts
        .filter(({ parentId }) => parentId === artifactId)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [artifactId, records],
  );
  if (children.length === 0) return null;
  return (
    <View style={styles.list}>
      <Group title="Nested artifacts" style={styles.group}>
        {children.map((child) => (
          <Row
            key={child.id}
            title={displayTitle(child.title, child.kind)}
            subtitle={isTracked(child) ? statusName(child.status) : undefined}
            leading={<KindSymbol kind={child.kind} size={19} />}
            trailing={<StatusDot artifact={child} />}
            onPress={() =>
              openArtifact(go, task, { artifactId: child.id, threadId: null })
            }
          />
        ))}
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { marginTop: 32 },
  group: { paddingHorizontal: 0 },
});
