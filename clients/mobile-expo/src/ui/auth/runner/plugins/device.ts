import { Platform } from "react-native";

export interface DeviceInfo {
  readonly model: string;
  readonly platform: "ios" | "android" | "web";
  readonly operatingSystem: "ios" | "android" | "unknown";
  readonly osVersion: string;
}

/** The family on iOS, as the phone app reports it; the model on Android. */
function modelName(): string {
  if (Platform.OS === "ios") return Platform.isPad ? "iPad" : "iPhone";
  if (Platform.OS === "android") return Platform.constants.Model;
  return "";
}

export const Device = {
  async getInfo(): Promise<DeviceInfo> {
    const platform = Platform.OS === "android" ? "android" : "ios";
    return {
      model: modelName(),
      platform,
      operatingSystem: platform,
      osVersion: String(Platform.Version),
    };
  },
};
