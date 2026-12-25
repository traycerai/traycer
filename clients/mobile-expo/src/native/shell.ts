/** What the phone gives today's phone shell, `MobileRunnerHost`. */
import { Linking, Platform } from "react-native";
import { MobileFileSave } from "../../../mobile/src/file-save";
import type { MobileRunnerHostOptions } from "../../../mobile/src/mobile-runner-host";
import { press } from "./haptics";
import { appBadge, phoneNotifications } from "./push/notifications";
import { createPushRegistration } from "./push/registration";

type ShellCapabilities = Pick<
  MobileRunnerHostOptions,
  | "pushRegistration"
  | "openPushSettings"
  | "deliveredNotifications"
  | "appBadge"
  | "fileSave"
  | "haptics"
>;

// Android 10 gives an app no way to write to the shared Documents folder.
const savesDirectly = Platform.OS !== "android" || Platform.Version !== 29;

export function shellCapabilities(authnBaseUrl: string): ShellCapabilities {
  return {
    pushRegistration: createPushRegistration(authnBaseUrl),
    openPushSettings: () =>
      Platform.OS === "ios"
        ? Linking.openURL("app-settings:notifications")
        : Linking.openSettings(),
    deliveredNotifications: {
      plugin: phoneNotifications,
      platform: Platform.OS === "ios" ? "ios" : "android",
    },
    appBadge: { plugin: appBadge },
    fileSave: new MobileFileSave(savesDirectly),
    haptics: { longPress: press },
  };
}
