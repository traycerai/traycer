import { AppState, Linking } from "react-native";
import { expo } from "../../../../../app.json";
import { recordStep } from "../../../../native/diagnostics/record";
import type { PluginListenerHandle } from "./core";

interface AppEvents {
  readonly pause: undefined;
  readonly resume: undefined;
  readonly appStateChange: { readonly isActive: boolean };
  readonly appUrlOpen: { readonly url: string };
}

type AppListener<K extends keyof AppEvents> = (event: AppEvents[K]) => void;

const listeners: {
  readonly [K in keyof AppEvents]: Set<AppListener<K>>;
} = {
  pause: new Set(),
  resume: new Set(),
  appStateChange: new Set(),
  appUrlOpen: new Set(),
};

function emit<K extends keyof AppEvents>(name: K, event: AppEvents[K]): void {
  for (const listener of Array.from(listeners[name])) listener(event);
}

let watching = false;

/**
 * `pause` and `resume` are the app really leaving the screen and coming back.
 * iOS also reports `inactive` under Control Center, Face ID and a system
 * sheet, where the app stays open, so that state moves neither.
 */
function watch(): void {
  if (watching) return;
  watching = true;
  let away = AppState.currentState === "background";
  AppState.addEventListener("change", (state) => {
    if (state === "background" && !away) {
      away = true;
      emit("pause", undefined);
      emit("appStateChange", { isActive: false });
    } else if (state === "active" && away) {
      away = false;
      emit("resume", undefined);
      emit("appStateChange", { isActive: true });
    }
  });
  Linking.addEventListener("url", ({ url }) => {
    recordStep("App", "opened by a link");
    emit("appUrlOpen", { url });
  });
}

export const App = {
  async addListener<K extends keyof AppEvents>(
    name: K,
    listener: AppListener<K>,
  ): Promise<PluginListenerHandle> {
    watch();
    listeners[name].add(listener);
    return {
      remove: async () => {
        listeners[name].delete(listener);
      },
    };
  },
  async getLaunchUrl(): Promise<{ readonly url: string } | undefined> {
    const url = await Linking.getInitialURL();
    if (typeof url !== "string") return undefined;
    recordStep("App", "launched by a link");
    return { url };
  },
  async getInfo() {
    return {
      name: expo.name,
      id: expo.ios.bundleIdentifier,
      version: expo.version,
      build: expo.version,
    };
  },
};
