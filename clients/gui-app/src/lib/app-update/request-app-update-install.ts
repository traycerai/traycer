import { readWindowUnsyncableWork } from "@/lib/windows/window-unsynced-edits";
import type { UnsyncedEditsEntry } from "@/stores/epics/open-epic/session-registry";
import {
  useDesktopDialogStore,
  type UpdateUnsyncedConfirmation,
} from "@/stores/dialogs/desktop-dialog-store";
import type { DesktopAppUpdatesBridge } from "@/lib/windows/types";
import { appLogger } from "@/lib/logger";

/**
 * The one door to `installUpdate()`.
 *
 * Installing an update quits and relaunches the app, and the update quit
 * deliberately skips the unsynced-edits interception - `update-install-quit.ts`
 * says so, and it is right to: prompting there would swallow the install. What
 * it drains instead is the renderer's per-window projection (tabs, canvas, and
 * workspace-file drafts into IndexedDB), which preserves those across the
 * relaunch.
 *
 * It does not, and cannot, preserve a RETAINED epic buffer. Retention calls
 * `detachTransport()`, so the buffer is a live `Y.Doc` with no socket, its
 * store is frozen at retention time, and no epic document has any local
 * persistence to be drained into. For a retained buffer the drain cannot help
 * BY CONSTRUCTION - there is nothing durable to drain to - which is why the
 * remedy is to ask before starting the install rather than to add the epic doc
 * to the existing drain.
 *
 * This is NOT a reinstatement of the restart confirmation that `b2a1097a`
 * (#683) deliberately removed. That commit is preserved exactly: it removed a
 * prompt in a world where every dirty session held a transport and would drain,
 * and this fires only on work that can never drain - a state that did not exist
 * until `30819ce6` introduced retention three weeks later. A syncable dirty
 * session still installs with no prompt, as the user chose.
 *
 * Both install surfaces route through here - the header button and the update
 * toast - because gating one moves the door rather than closing it.
 *
 * Prompting BEFORE `installUpdate()` is also what keeps this free of the
 * `installingUpdate` flag: that flag is raised inside `installUpdate` and
 * lowered in exactly one place, so a prompt after it would have to add a
 * lowering transition purely to undo something we should not have started, and
 * a cancel would strand it raised for the next quit.
 */
export async function requestAppUpdateInstall(
  bridge: DesktopAppUpdatesBridge,
): Promise<void> {
  if (readMainAppUpdatePromptBridge() !== null) {
    await bridge.installUpdate();
    return;
  }
  const check = await unsyncableWorkAcrossWindows();
  if (check.epics.length === 0) {
    void bridge.installUpdate();
    return;
  }
  useDesktopDialogStore.getState().openUpdateUnsyncedConfirm(check);
}

/**
 * Fallback confirmation handler when main did not drive the update prompt:
 * close the dialog and install immediately without re-polling.
 */
export function confirmAppUpdateInstall(bridge: DesktopAppUpdatesBridge): void {
  useDesktopDialogStore.getState().close();
  void bridge.installUpdate();
}

/**
 * The unsyncable set across windows for shells without main-driven update
 * confirmation. Fails open to local unsyncable work if the IPC rejects.
 */
async function unsyncableWorkAcrossWindows(): Promise<UpdateUnsyncedConfirmation> {
  const lifecycle = readAppLifecycle();
  if (lifecycle === null) {
    return { epics: readWindowUnsyncableWork() };
  }
  try {
    const report = await lifecycle.unsyncableWorkAcrossWindows();
    return { epics: report.epics };
  } catch (error: unknown) {
    appLogger.error(
      "[app-update] cross-window unsyncable check failed",
      {},
      error,
    );
    return { epics: readWindowUnsyncableWork() };
  }
}

/**
 * Structural view of the desktop-only namespace, typed locally and feature
 * detected, exactly as `quit-intercept-bridge.tsx` does it - gui-app must not
 * depend on the desktop package, and every other shell leaves this undefined.
 */
interface CrossWindowUnsyncableReport {
  readonly epics: ReadonlyArray<UnsyncedEditsEntry>;
}

interface AppLifecycleUnsyncableReader {
  unsyncableWorkAcrossWindows(): Promise<CrossWindowUnsyncableReport>;
}

interface MainAppUpdateInstallRequest extends UpdateUnsyncedConfirmation {
  readonly requestId: string;
}

interface QuitRequestWithdrawal {
  readonly requestId: string;
}

interface MainAppUpdatePromptBridge {
  onAppUpdateInstallRequested(
    handler: (request: MainAppUpdateInstallRequest) => void,
  ): { dispose(): void };
  onQuitRequestWithdrawn(handler: (request: QuitRequestWithdrawal) => void): {
    dispose(): void;
  };
  acknowledgeQuitRequest(requestId: string): Promise<void>;
  respondToQuitRequest(response: {
    readonly requestId: string;
    readonly decision: "userConfirmedDiscard" | "userCancelled";
  }): Promise<void>;
}

interface WindowWithRunnerHost {
  runnerHost?: {
    readonly appLifecycle?: Partial<
      AppLifecycleUnsyncableReader & MainAppUpdatePromptBridge
    >;
  };
}

export function readMainAppUpdatePromptBridge(): MainAppUpdatePromptBridge | null {
  if (typeof window === "undefined") return null;
  const lifecycle = (window as WindowWithRunnerHost).runnerHost?.appLifecycle;
  if (lifecycle === undefined) return null;
  const {
    onAppUpdateInstallRequested,
    onQuitRequestWithdrawn,
    acknowledgeQuitRequest,
    respondToQuitRequest,
  } = lifecycle;
  if (
    onAppUpdateInstallRequested === undefined ||
    onQuitRequestWithdrawn === undefined ||
    acknowledgeQuitRequest === undefined ||
    respondToQuitRequest === undefined
  )
    return null;
  return {
    onAppUpdateInstallRequested: (handler) =>
      onAppUpdateInstallRequested.call(lifecycle, handler),
    onQuitRequestWithdrawn: (handler) =>
      onQuitRequestWithdrawn.call(lifecycle, handler),
    acknowledgeQuitRequest: (requestId) =>
      acknowledgeQuitRequest.call(lifecycle, requestId),
    respondToQuitRequest: (response) =>
      respondToQuitRequest.call(lifecycle, response),
  };
}

function readAppLifecycle(): AppLifecycleUnsyncableReader | null {
  if (typeof window === "undefined") return null;
  const lifecycle = (window as WindowWithRunnerHost).runnerHost?.appLifecycle;
  if (lifecycle === undefined) return null;
  // Method-level detection, not namespace-level: a desktop shell older than
  // this channel still installs `appLifecycle`, and calling a method it does
  // not have would reject into the fallback on every click.
  const read = lifecycle.unsyncableWorkAcrossWindows;
  if (read === undefined) return null;
  return { unsyncableWorkAcrossWindows: () => read.call(lifecycle) };
}
