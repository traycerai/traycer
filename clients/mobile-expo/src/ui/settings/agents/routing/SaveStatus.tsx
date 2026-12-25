import { Text, View } from "react-native";
import type { RoutingSaveStatus } from "@/components/settings/model-routing/routing-save-queue";
import { useAppearance } from "../../../appearance";
import { Group, Row } from "../../controls";
import { useRouting } from "./session";

/** What a save that did not go through says, or null. */
export function saveProblem(status: RoutingSaveStatus): string | null {
  switch (status.kind) {
    case "conflict":
      return `Changed by ${status.changedBy ?? "another member"} a moment ago`;
    case "failed":
    case "unknown":
      return status.message;
    default:
      return null;
  }
}

export function SaveProblem() {
  const { status, checkAgain } = useRouting();
  const problem = saveProblem(status);
  if (problem === null) return null;
  return (
    <Group>
      <Row label={problem} symbol="exclamationmark.triangle" />
      {status.kind === "unknown" && (
        <Row
          label="Check saved settings"
          symbol="arrow.clockwise"
          chevron={false}
          onPress={checkAgain}
        />
      )}
    </Group>
  );
}

/** "Saved", in the space between two groups so that nothing moves for it. */
export function SavedMark() {
  const { colors } = useAppearance();
  const { status } = useRouting();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ height: 0, marginTop: -26, overflow: "visible" }}
    >
      {status.kind === "saved" && (
        <Text
          style={{
            position: "absolute",
            top: 4,
            left: 0,
            right: 0,
            textAlign: "center",
            color: colors.muted,
            fontSize: 13,
            lineHeight: 18,
          }}
        >
          Saved
        </Text>
      )}
    </View>
  );
}
