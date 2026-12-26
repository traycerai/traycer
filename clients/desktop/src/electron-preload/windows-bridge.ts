import type { LaunchPanel } from "../ipc-contracts/launch-panel";
import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  MarkedDraftMoveCompletion,
  MarkedDraftMoveRequest,
  OpenDraftInNewWindowResult,
  OpenEpicInNewWindowResult,
  WindowSummary,
} from "../ipc-contracts/window-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";
import {
  buildAuthSessionBridge,
  type AuthSessionBridgeSurface,
} from "./auth-bridge";
import {
  buildOwnershipBridge,
  type OwnershipBridgeSurface,
} from "./ownership-bridge";
import {
  buildEpicVisibilityBridge,
  type EpicVisibilityBridgeSurface,
} from "./epic-visibility-bridge";
import {
  buildWindowVisibilityBridge,
  type WindowVisibilityBridgeSurface,
} from "./window-visibility-bridge";
import {
  buildPerWindowStateBridge,
  type PerWindowStateBridgeSurface,
} from "./per-window-state-bridge";

export interface WindowsBridgeSurface {
  windows: {
    readonly windowId: string;
    readonly launchPanel: LaunchPanel | null;
    reportLaunchPanel(
      admission: number,
      panel: LaunchPanel | null,
    ): Promise<void>;
    list(): Promise<readonly WindowSummary[]>;
    onChange(handler: Listener<readonly WindowSummary[]>): Disposable;
    requestNew(initialRoute: string | null): Promise<void>;
    requestFocus(windowId: string): Promise<void>;
    requestClose(windowId: string): Promise<void>;
    requestOpenEpicInNewWindow(
      epicId: string,
      title: string,
      tabId: string,
    ): Promise<OpenEpicInNewWindowResult>;
    requestOpenDraftInNewWindow(
      draftId: string,
      admissionId: number | undefined,
      marked: MarkedDraftMoveRequest | undefined,
    ): Promise<OpenDraftInNewWindowResult>;
    finishMarkedDraftMove(
      attemptId: string,
      completion: MarkedDraftMoveCompletion | null,
    ): Promise<boolean>;
    ownership: OwnershipBridgeSurface;
    epicVisibility: EpicVisibilityBridgeSurface;
    windowVisibility: WindowVisibilityBridgeSurface;
    /**
     * Turns background throttling off for THIS window while a browser tile's
     * WebRTC video plane needs it (`electron-main/windows/background-rendering.ts`).
     */
    backgroundRendering: {
      setRequired(required: boolean): Promise<void>;
    };
    perWindowState: PerWindowStateBridgeSurface;
    authSession: AuthSessionBridgeSurface;
  };
}

export function buildWindowsBridge(
  windowId: string,
  launchPanel: LaunchPanel | null,
): WindowsBridgeSurface {
  return {
    windows: {
      windowId,
      launchPanel,
      reportLaunchPanel: (admission, panel) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowsReportLaunchPanel,
          admission,
          panel,
        ) as Promise<void>,
      list: () =>
        invokeRunnerHost(RunnerHostInvoke.windowsList) as Promise<
          readonly WindowSummary[]
        >,
      onChange: (handler) =>
        subscribe<readonly WindowSummary[]>(
          RunnerHostEvent.windowsChange,
          handler,
        ),
      requestNew: (initialRoute) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowsRequestNew,
          initialRoute,
        ) as Promise<void>,
      requestFocus: (targetWindowId) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowsRequestFocus,
          targetWindowId,
        ) as Promise<void>,
      requestClose: (targetWindowId) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowsRequestClose,
          targetWindowId,
        ) as Promise<void>,
      requestOpenEpicInNewWindow: (epicId, title, tabId) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
          epicId,
          title,
          tabId,
        ) as Promise<OpenEpicInNewWindowResult>,
      requestOpenDraftInNewWindow: (draftId, admissionId, marked) =>
        invokeRunnerHost<OpenDraftInNewWindowResult>(
          RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
          draftId,
          admissionId,
          marked,
        ),
      finishMarkedDraftMove: (attemptId, completion) =>
        invokeRunnerHost<boolean>(
          RunnerHostInvoke.windowsFinishMarkedDraftMove,
          attemptId,
          completion,
        ),
      ownership: buildOwnershipBridge(),
      epicVisibility: buildEpicVisibilityBridge(),
      windowVisibility: buildWindowVisibilityBridge(),
      backgroundRendering: {
        setRequired: async (required) => {
          await invokeRunnerHost(
            RunnerHostInvoke.backgroundRenderingSet,
            required,
          );
        },
      },
      perWindowState: buildPerWindowStateBridge(),
      authSession: buildAuthSessionBridge(),
    },
  };
}
