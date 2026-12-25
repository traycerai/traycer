import { getIosPushNotificationServiceEnvironmentAsync } from "expo-application";
import { Platform } from "react-native";
import {
  registerDevicePushTokenViaHttp,
  removeDevicePushTokenViaHttp,
  type DevicePushEnvironment,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import { MobilePushRegistration } from "../../../../mobile/src/push-registration";
import { phoneNotifications } from "./notifications";

/**
 * Whether Traycer's server can address this app. Apple delivers a push only to
 * the bundle id the sender names, and the server names today's app, so a token
 * from `ai.traycer.lab` would register and then never receive anything. Set
 * the variable at build time once the server sends to this bundle id.
 */
export const serverSendsHere = process.env.EXPO_PUBLIC_TRAYCER_PUSH === "1";

/** Which of Apple's two gateways the token is valid on: signing decides. */
async function gateway(): Promise<DevicePushEnvironment> {
  return Platform.OS === "ios" &&
    (await getIosPushNotificationServiceEnvironmentAsync()) === "development"
    ? "sandbox"
    : "production";
}

/**
 * Asks for the permission, which the icon badge needs too, and opens what a
 * tapped notification names, whether or not this phone's token is sent.
 */
export function createPushRegistration(
  authnBaseUrl: string,
): MobilePushRegistration {
  return new MobilePushRegistration({
    plugin: phoneNotifications,
    authnBaseUrl,
    platform: Platform.OS === "ios" ? "ios" : "android",
    environment: "production",
    registerToken: async (origin, bearer, input) =>
      serverSendsHere
        ? registerDevicePushTokenViaHttp(origin, bearer, {
            ...input,
            environment: await gateway(),
          })
        : { kind: "rejected" },
    removeToken: async (origin, bearer, token, binding) =>
      serverSendsHere
        ? removeDevicePushTokenViaHttp(origin, bearer, token, binding)
        : { kind: "ok" },
    binding: null,
  });
}
