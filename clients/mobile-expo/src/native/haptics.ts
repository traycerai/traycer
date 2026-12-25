/** Touch feedback. The phone's own haptics setting turns it off. */
import * as Haptics from "expo-haptics";

function play(feedback: Promise<void>): void {
  // A device without a haptic engine rejects; there is nothing to tell anyone.
  feedback.catch(() => undefined);
}

/** A value moved: a picker row, a tab, a drag passing a stop. */
export function tick(): void {
  play(Haptics.selectionAsync());
}

/** A long press took effect. */
export function press(): void {
  play(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
}

export function success(): void {
  play(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
}

export function warning(): void {
  play(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
}
