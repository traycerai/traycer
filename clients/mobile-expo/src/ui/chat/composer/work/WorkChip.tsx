import { memo } from "react";
import { Pressable, StyleSheet } from "react-native";
import type { ChatSession } from "../../../../client";
import { useAppearance } from "../../../appearance";
import { AppText, haptic, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { Surface } from "../../Chrome";
import { useCarryTranscript } from "../../segments/context";
import { Counts } from "../../segments/work/FileChange";
import { useWork, type WorkPlace } from "./data";
import { WorkSheet } from "./WorkSheet";

/**
 * One line over the field for everything the chat has at work: the most urgent
 * thing, and how many more there are. A tap opens the lists.
 */
export const WorkChip = memo(function WorkChip({
  place,
  session,
}: {
  place: WorkPlace;
  session: ChatSession | null;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const [top, ...others] = useWork(place, session);
  if (top === undefined) return null;
  const color =
    top.tone === "error"
      ? colors.danger
      : top.active
        ? colors.accent
        : colors.muted;
  return (
    <Surface style={styles.chip} interactive>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          others.length === 0
            ? `${top.name}, ${top.words}`
            : `${top.name}, ${top.words}; also ${others.map(({ name }) => name).join(", ")}`
        }
        hitSlop={5}
        onPress={() => {
          haptic("tap");
          navigator.present({
            title: top.name,
            detents: "half",
            render: () => carry(<WorkSheet place={place} first={top.key} />),
          });
        }}
        style={({ pressed }) => [styles.press, pressed && styles.pressed]}
      >
        <Symbol name={top.symbol} size={13} weight="medium" color={color} />
        <AppText
          kind="footnote"
          weight="500"
          tone={top.tone}
          numberOfLines={1}
          style={styles.words}
        >
          {top.words}
        </AppText>
        {top.counts !== null && (
          <Counts
            additions={top.counts.additions}
            deletions={top.counts.deletions}
          />
        )}
        {others.length > 0 && (
          <AppText kind="footnote" tone="muted">
            {`+${others.length} more`}
          </AppText>
        )}
      </Pressable>
    </Surface>
  );
});

const styles = StyleSheet.create({
  chip: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    borderRadius: 17,
    marginBottom: 8,
  },
  press: {
    minHeight: 34,
    paddingLeft: 10,
    paddingRight: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  pressed: { opacity: 0.6 },
  words: { flexShrink: 1 },
});
