/**
 * Ends the keyboard's composition from native code, for a press on a streamed
 * tab that lands while the person is still composing (a Japanese candidate not
 * yet chosen). gui-app moves focus to its other hidden input for that, which
 * ends the composition on Android; on iOS the keyboard can keep its marked
 * text across the move, so the iOS shell also unmarks it natively.
 *
 * iOS only: `ios/App/App/TextCompositionPlugin.swift`. Android and the browser
 * entry install nothing.
 */
import { registerPlugin } from "@capacitor/core";
import { setNativeCompositionEnd } from "@traycer-clients/gui-app";

/** The native plugin's surface. Tests fake this boundary. */
export interface TextCompositionPluginSlice {
  unmarkText(): Promise<void>;
}

export const TextComposition =
  registerPlugin<TextCompositionPluginSlice>("TextComposition");

export function installNativeCompositionEnd(
  platform: string,
  plugin: TextCompositionPluginSlice,
): void {
  if (platform !== "ios") return;
  setNativeCompositionEnd(() => {
    // A failed call leaves the composition as the focus move left it; there
    // is nothing else to try.
    plugin.unmarkText().catch(() => undefined);
  });
}
