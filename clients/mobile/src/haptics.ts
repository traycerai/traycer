import { registerPlugin } from "@capacitor/core";
import type { IHapticsHost } from "@traycer-clients/shared/platform/runner-host";

/**
 * The native plugin's surface (`TouchFeedbackPlugin.java`,
 * `TouchFeedbackPlugin.swift`). Tests fake this boundary.
 */
export interface TouchFeedbackPluginSlice {
  longPress(): Promise<void>;
}

export const TouchFeedback =
  registerPlugin<TouchFeedbackPluginSlice>("TouchFeedback");

/**
 * `IRunnerHost.haptics` on iOS and Android: the feedback each phone's own
 * browser gives as a long press opens its menu or selection. Android
 * performs the view's LONG_PRESS, iOS the system's impact; both follow the
 * person's own haptics setting and need no permission.
 */
export class MobileHaptics implements IHapticsHost {
  constructor(private readonly plugin: TouchFeedbackPluginSlice) {}

  longPress(): void {
    void this.plugin.longPress().catch((error: unknown) => {
      console.warn("[haptics] long-press feedback failed", error);
    });
  }
}
