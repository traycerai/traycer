import type { ISystemBackHost } from "@traycer-clients/shared/platform/runner-host";

// Stand in for the native backButton event at the runner boundary.
export const systemBack: ISystemBackHost = {
  onBack(handler) {
    window.addEventListener("system-back", handler);
    return {
      dispose: () => window.removeEventListener("system-back", handler),
    };
  },
  minimize: () => Promise.resolve(),
};
