/** What the tile asks of the app around it, answered for this one page. */
import type { AppLogFields } from "@/lib/logger";
import {
  onCommand,
  options,
  post,
  readClipboard,
  sessions,
  streamClient,
} from "../bridge";
import { useValue } from "../../../page/host";
import { sessionsState } from "../sessions";

const host = {
  hostId: options.hostId,
  label: options.hostLabel,
  kind: "remote",
};
export const useHostDirectoryEntry = () => host;
export const useHostStreamClientFor = () => streamClient;
export const useStreamAuthRevalidator = () => null;
export const useRemoteBrowserComputerName = () => null;

const registered = {
  data: { hosts: [{ hostId: options.hostId, platform: options.hostPlatform }] },
};
export const useRegisteredHosts = () => registered;

/**
 * The app opens a new page when its computer comes back on another version, so
 * a stopped stream never waits for one here.
 */
export const useRetryOnHostUpdate = () => 0;

const runnerHost = {
  haptics: { longPress: () => post({ type: "longPress" }) },
};
export const useRunnerHostOrNull = () => runnerHost;
/** The app keeps the connection itself; the picture's own path is here. */
export const subscribeWakeSignals = (
  _runnerHost: typeof runnerHost,
  onWake: (reason: "wake-network") => void,
) =>
  onCommand((command) => {
    if (command.type === "networkChanged") onWake("wake-network");
  });

export const useDesktopWindowId = () => null;
export const browserTabId = () => options.windowId;
export const subscribeBrowserTabId = () => () => undefined;

export const shouldYieldPaneActivationRouteFocus = () => false;

export const readBrowserGuestViewport = () => null;
export const subscribeBrowserGuestViewport = () => () => undefined;
export const confirmBrowserGuestViewport = () => undefined;

export const useMaybeBrowserSessionsContext = () =>
  sessionsState(useValue(sessions));
const coordinatorKey = "page";
export const useMaybeBrowserSessionsCoordinatorKey = () => coordinatorKey;
export const browserSessionsCoordinatorState = () =>
  sessionsState(sessions.get());

export const readClipboardText = readClipboard;
export async function writeClipboardTextWhenReady(
  text: Promise<string>,
): Promise<void> {
  post({ type: "writeClipboard", text: await text });
}

const settings = { browserSearchEngine: "google" };
/** The app turns a search into its address before it reaches the page. */
export const useSettingsStore = { getState: () => settings };

export function toast(message: string): void {
  post({ type: "toast", message, tone: "plain" });
}
toast.error = (message: string) =>
  post({ type: "toast", message, tone: "error" });
toast.success = (message: string) =>
  post({ type: "toast", message, tone: "success" });

const report =
  (level: "warn" | "error") => (message: string, fields: AppLogFields) => {
    console[level](message, fields);
  };
export const appLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: report("warn"),
  error: report("error"),
};
export const describeLogError = (error: unknown): AppLogFields => ({
  error: error instanceof Error ? error.name : typeof error,
});
export const toastFromHostError = (error: Error, message: string) =>
  toast.error(message);

/** The app's address field takes the keyboard shortcut itself. */
export const useBrowserAddressShortcut = () => undefined;

export { BrowserActionRefusal } from "../bridge";
export { hostNameFromLabel } from "@/lib/host/host-name";
