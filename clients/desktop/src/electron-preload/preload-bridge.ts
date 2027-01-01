import { buildSandboxArtifactBridge } from "./sandbox-artifact-bridge";
import { contextBridge } from "electron";
import { RunnerHostSync } from "../ipc-contracts/ipc-channels";
import { config } from "../config";
import {
  buildAuthBridge,
  buildAuthTokenStoreBridge,
  buildHostTokensBridge,
} from "./auth-bridge";
import { buildConnectorAppLinkBridge } from "./connector-app-link-bridge";
import { buildConnectorLinkBridge } from "./connector-link-bridge";
import { buildConnectorReturnBridge } from "./connector-return-bridge";
import { buildDeviceFlowBridge } from "./device-flow-bridge";
import { buildHostBridge } from "./host-bridge";
import {
  buildHostControllerStatusSubscriber,
  buildHostManagementBridge,
  buildHostTrayCommandSubscriber,
} from "./host-management-bridge";
import { buildTrayBridge } from "./tray-bridge";
import { buildWindowsBridge } from "./windows-bridge";
import { buildMenuBridge } from "./menu-bridge";
import { buildSupportBridge } from "./support-bridge";
import { buildAppUpdateBridge } from "./app-update-bridge";
import { buildGlobalShortcutsBridge } from "./global-shortcuts-bridge";
import { buildLandingSendsBridge } from "./landing-sends-bridge";
import { buildUndeliveredSendsBridge } from "./undelivered-sends-bridge";
import { buildDesktopStateBridge } from "./desktop-state-bridge";
import { buildDraftImagesBridge } from "./draft-images-bridge";
import { buildLifecycleBridge } from "./lifecycle-bridge";
import { buildMigrationBridge } from "./migration-bridge";
import { buildServiceBridge } from "./service-bridge";
import { buildTraycerCliBridge } from "./traycer-cli-bridge";
import { buildPlatformBridge } from "./platform-bridge";
import { buildPowerBridge } from "./power-bridge";
import {
  buildFileDropsBridge,
  createNativeClipboardReadGate,
} from "./file-drops-bridge";
import { buildZoomBridge } from "./zoom-bridge";
import { buildTrackpadScrollPhaseBridge } from "./trackpad-scroll-phase-bridge";
import { buildBrowserViewBridge } from "./browser-view-bridge";
import {
  buildSelectionAuthorityBridge,
  buildSelectionFleetRefresh,
} from "./selection-authority-bridge";
import {
  buildHostLifecycleBridge,
  readLocalHostCapability,
} from "./host-lifecycle-bridge";
import { buildSoundtrackRecordingBridge } from "./soundtrack-recording-bridge";
import {
  readSyncBoolean,
  readSyncNullableString,
  readSyncString,
} from "./sync-bootstrap";
import { buildWebhookLinkBridge } from "./webhook-link-bridge";

/**
 * Preload script exposing an `IRunnerHost`-shaped bridge through
 * `contextBridge.exposeInMainWorld('runnerHostTransport', …)`. The renderer
 * installs its `runnerHost` API before bootstrapping the `DesktopRunnerHost`
 * that implements the shared
 * `@traycer-clients/shared/platform/runner-host` interface.
 *
 * Because `contextIsolation` is enabled, only serializable values and
 * registered functions cross the bridge. Per-feature bridge surfaces (auth,
 * host, tray, windows, menu, support, lifecycle) live in sibling
 * `*-bridge.ts` files; importing them registers their eager `ipcRenderer.on`
 * subscriptions at module load. This entry only composes them into the final
 * `runnerHost` object.
 */

const windowId = readSyncString(RunnerHostSync.windowId, "primary");
const sentryRendererDsn = readSyncString(RunnerHostSync.sentryRendererDsn, "");
const initialRoute = readSyncNullableString(RunnerHostSync.initialRoute);
const nativeClipboardReadGate = createNativeClipboardReadGate(() => Date.now());
const menuBridge = buildMenuBridge();

window.addEventListener("paste", nativeClipboardReadGate.observePaste, true);

contextBridge.exposeInMainWorld("runnerHostTransport", {
  authnBaseUrl: config.authnBaseUrl,
  relayBaseUrl: config.relayBaseUrl,
  poolBaseUrl: config.poolBaseUrl,
  webAppBaseUrl: config.webAppBaseUrl,
  // Runtime-resolved in main (dev loopback port is dynamic), so it must be a
  // sync read rather than a compile-time `config` value. Empty → the renderer
  // uses its compile-time custom-scheme redirect.
  authRedirectUri: readSyncString(RunnerHostSync.authRedirectUri, ""),
  initialRoute,
  sentryRendererDsn,
  ...buildAuthBridge(),
  ...buildConnectorReturnBridge(),
  ...buildConnectorAppLinkBridge(),
  ...buildConnectorLinkBridge(),
  ...buildWebhookLinkBridge(),
  tokenStore: buildAuthTokenStoreBridge(),
  hostTokens: buildHostTokensBridge(),
  deviceFlow: buildDeviceFlowBridge(),
  ...buildHostBridge(),
  ...buildTrayBridge(),
  ...buildWindowsBridge(windowId),
  ...menuBridge,
  ...buildSupportBridge(menuBridge.menu.platform),
  ...buildAppUpdateBridge(),
  ...buildGlobalShortcutsBridge(),
  desktopState: buildDesktopStateBridge(),
  draftImages: buildDraftImagesBridge(),
  undeliveredSends: buildUndeliveredSendsBridge(),
  landingSends: buildLandingSendsBridge(),
  ...buildLifecycleBridge(),
  fileDrops: buildFileDropsBridge(nativeClipboardReadGate),
  service: buildServiceBridge(),
  traycerCli: buildTraycerCliBridge(),
  migration: buildMigrationBridge(),
  platform: buildPlatformBridge(),
  power: buildPowerBridge(),
  ...buildZoomBridge(),
  ...buildTrackpadScrollPhaseBridge(process.platform),
  ...buildBrowserViewBridge(),
  sandboxArtifacts: buildSandboxArtifactBridge(),
  selectionAuthority: buildSelectionAuthorityBridge(),
  refreshSelectionFleet: buildSelectionFleetRefresh(),
  hostManagement: buildHostManagementBridge(),
  // Independent of `hostManagement` (which the renderer nulls when this app
  // runs no local host): the lifecycle mode must stay changeable there.
  hostLifecycle: buildHostLifecycleBridge(),
  localHostCapability: readLocalHostCapability(),
  soundtrackSourceAvailable: readSyncBoolean(
    RunnerHostSync.soundtrackSourceAvailable,
    false,
  ),
  soundtrackRecording: buildSoundtrackRecordingBridge(),
  hostTray: buildHostTrayCommandSubscriber(),
  hostControllerStatus: buildHostControllerStatusSubscriber(),
});
