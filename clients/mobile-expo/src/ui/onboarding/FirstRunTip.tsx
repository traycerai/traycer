import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import {
  useFirstTaskGuideStore,
  type FirstTaskHint,
} from "@/stores/onboarding/first-task-guide-store";
import { useAppearance } from "../appearance";
import { AppText, Chip, IconButton } from "../shell/controls";

/** The steps a phone teaches. Sessions are imported on a computer. */
export type FirstRunStep = Extract<
  FirstTaskHint,
  "tasks-menu" | "tasks-pick" | "folder" | "workspace" | "prompt"
>;

const steps: Record<
  FirstRunStep,
  { place: string; title: string; detail: string; action: string }
> = {
  "tasks-menu": {
    place: "1 of 2",
    title: "Your tasks live here",
    detail: "Everything you start is in the menu.",
    action: "Open menu",
  },
  "tasks-pick": {
    place: "2 of 2",
    title: "Resume any task",
    detail: "Tap a task to continue it.",
    action: "Open task",
  },
  folder: {
    place: "1 of 3",
    title: "Pick a project",
    detail: "Add the folder Traycer should work in.",
    action: "Add folder",
  },
  workspace: {
    place: "2 of 3",
    title: "Choose where it runs",
    detail: "Local, a new worktree, or an existing one.",
    action: "Choose location",
  },
  prompt: {
    place: "3 of 3",
    title: "Give it a task",
    detail: "Describe what to build or debug, then send it.",
    action: "Write a task",
  },
};

/** Ends the guide. Call it when the person opens a task or sends a first one. */
export function endFirstRunGuide(): void {
  const guide = useFirstTaskGuideStore.getState();
  if (guide.status === "active") guide.dismiss();
}

/** Marks a step learned, as when the person did it without the tip. */
export function learnFirstRunStep(step: FirstRunStep): void {
  const guide = useFirstTaskGuideStore.getState();
  if (guide.status === "active") guide.acknowledgeHint(step);
}

/** Whether the guide is on, for a screen that picks the step to teach. */
export function useFirstRunGuide(): boolean {
  return useFirstTaskGuideStore((state) => state.status === "active");
}

/**
 * One tip of the first-run guide, or nothing once the guide is over or the step
 * is learned. Mount it only while its target is on screen. The two menu steps
 * are never learned: closing the menu without picking a task returns to the
 * first of them.
 */
export function FirstRunTip({
  step,
  points,
  arrow,
  onAction,
  style,
}: {
  step: FirstRunStep;
  /** The side its target is on. */
  points: "up" | "down";
  /** From the tip's leading edge to the middle of its arrow. */
  arrow: number;
  onAction: () => void;
  /** Where it goes. It has no position of its own. */
  style: StyleProp<ViewStyle>;
}) {
  const { colors } = useAppearance();
  const active = useFirstRunGuide();
  const learned = useFirstTaskGuideStore((state) =>
    state.acknowledgedHints.has(step),
  );
  if (!active || learned) return null;
  const { place, title, detail, action } = steps[step];
  const pointer = (
    <View
      style={[
        styles.pointer,
        { left: arrow - POINTER / 2, backgroundColor: colors.card },
        points === "up" ? styles.above : styles.below,
      ]}
    />
  );
  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      exiting={FadeOut.duration(140)}
      style={[styles.tip, style]}
    >
      {pointer}
      <View style={[styles.body, { backgroundColor: colors.card }]}>
        <View style={styles.words}>
          <AppText kind="headline" accessibilityRole="header">
            {title}
          </AppText>
          <AppText kind="subhead" tone="muted">
            {detail}
          </AppText>
          <View style={styles.foot}>
            <Chip
              label={action}
              selected
              onPress={() => {
                if (step !== "tasks-menu" && step !== "tasks-pick")
                  learnFirstRunStep(step);
                onAction();
              }}
            />
            <AppText kind="footnote" tone="muted">
              {place}
            </AppText>
          </View>
        </View>
        <IconButton
          symbol="xmark"
          size={14}
          tone="muted"
          label="Close tips"
          onPress={endFirstRunGuide}
        />
      </View>
    </Animated.View>
  );
}

const POINTER = 16;
const styles = StyleSheet.create({
  tip: {
    maxWidth: 320,
    shadowColor: "#000",
    shadowOpacity: 0.24,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  body: {
    flexDirection: "row",
    alignItems: "flex-start",
    borderRadius: 18,
    borderCurve: "continuous",
    paddingLeft: 16,
    paddingVertical: 4,
  },
  words: { flex: 1, gap: 3, paddingVertical: 10 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 9,
  },
  pointer: {
    position: "absolute",
    width: POINTER,
    height: POINTER,
    borderRadius: 3,
    transform: [{ rotate: "45deg" }],
  },
  above: { top: -POINTER / 2 + 2 },
  below: { bottom: -POINTER / 2 + 2 },
});
