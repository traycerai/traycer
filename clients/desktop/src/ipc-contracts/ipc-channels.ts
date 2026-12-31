/**
 * IPC channel names shared between the Electron main process and the preload
 * bridge. Keeping them in one module avoids drift between `ipcMain.handle`
 * registrations and the `ipcRenderer.invoke` call sites in the preload.
 *
 * `invoke` channels are request/response (renderer -> main). `event` channels
 * are one-way pushes (main -> renderer via `webContents.send`). `sync`
 * channels are synchronous renderer -> main reads used at preload load for
 * values the renderer needs before constructing its `IRunnerHost`.
 */
import type {
  SelectionAuthorityEventMap,
  SelectionAuthorityInvokeMap,
  SelectionAuthoritySyncMap,
} from "./selection-authority-ipc";

export const RunnerHostInvoke = {
  connectorAttemptSave: "runnerHost:connectorAttempt:save",
  connectorAttemptRemove: "runnerHost:connectorAttempt:remove",
  connectorAttemptRestore: "runnerHost:connectorAttempt:restore",
  verifyHostKey: "runnerHost:hostKeyPin:verify",
  hostPqKeySignalsSnapshot: "runnerHost:hostKeyPin:pqSignalsSnapshot",
  sandboxArtifactRegister: "runnerHost:sandboxArtifact:register",
  sandboxArtifactUnregister: "runnerHost:sandboxArtifact:unregister",
  sandboxArtifactRespond: "runnerHost:sandboxArtifact:respond",
  validateAuthTokenIdentity: "runnerHost:auth:validateTokenIdentity",
  cancelAuthTokenValidation: "runnerHost:auth:cancelTokenValidation",
  // Device Authorization Grant (RFC 8628) - the only interactive login. `start`
  // runs `/device/authorize` + the `/device/token` poll loop in main (CORS-safe,
  // resilient to renderer sleep) and returns the authorization; the terminal
  // outcome is pushed on `deviceFlowResult`. The attempt is owned by the window
  // that started it: when that `webContents` is destroyed the attempt is
  // cancelled, so closing a window mid device-flow never leaks the poll loop.
  // `pollNow` nudges the named attempt's loop to poll immediately (the
  // browser-return deep link uses it). `cancel` aborts the named attempt's loop.
  deviceFlowStart: "runnerHost:auth:deviceFlowStart",
  deviceFlowPollNow: "runnerHost:auth:deviceFlowPollNow",
  deviceFlowCancel: "runnerHost:auth:deviceFlowCancel",
  refreshAuthToken: "runnerHost:auth:refreshToken",
  // Credentials-file token store (tech plan §3). `get`/`signIn`/`rotate`/`delete`
  // route the renderer's `ITokenStore` through the main-process `FileTokenStore`,
  // which owns the single machine-local credentials file + its lock/WAL. `rotate`
  // performs the refresh HTTP spend in main, inside the file lock.
  authTokenStoreGet: "runnerHost:auth:tokenStore:get",
  authTokenStoreGetSignInStorageLow:
    "runnerHost:auth:tokenStore:getSignInStorageLow",
  authTokenStoreSignIn: "runnerHost:auth:tokenStore:signIn",
  authTokenStoreRotate: "runnerHost:auth:tokenStore:rotate",
  authTokenStoreDelete: "runnerHost:auth:tokenStore:delete",
  authTokenStoreDeleteIfToken: "runnerHost:auth:tokenStore:deleteIfToken",
  authTokenStoreDeleteIfAccount: "runnerHost:auth:tokenStore:deleteIfAccount",
  authTokenStoreCancelPendingSignIn:
    "runnerHost:auth:tokenStore:cancelPendingSignIn",
  authTokenStoreMigrateLegacy: "runnerHost:auth:tokenStore:migrateLegacy",
  // The person's host-only tokens, owned by main beside the credentials file.
  // No channel carries the sign-in token: main mints with its own copy.
  hostTokensObtain: "runnerHost:auth:hostTokens:obtain",
  hostTokensRenew: "runnerHost:auth:hostTokens:renew",
  hostTokensAdopt: "runnerHost:auth:hostTokens:adopt",
  hostTokensForgetUser: "runnerHost:auth:hostTokens:forgetUser",
  // The signed-in person's held tokens, read once as a window's copy starts.
  hostTokensSnapshot: "runnerHost:auth:hostTokens:snapshot",
  // Remote Host Support (§7): `GET /api/v3/hosts` with the user bearer. Run in
  // main for the same CORS reason as the token validators — authn-v3's CORS
  // allow-list is the web dashboard origin, not the app renderer.
  listRegisteredHosts: "runnerHost:hosts:list",
  // Devices & Sessions account-security surface. These authn-v3 calls run in
  // main for the same renderer-origin CORS reason as token validation.
  listUserSessions: "runnerHost:auth:sessions:list",
  revokeUserSession: "runnerHost:auth:sessions:revoke",
  revokeAllSessions: "runnerHost:auth:sessions:revokeAll",
  claimWhatsNew: "runnerHost:auth:whatsNew:claim",
  // Delegated host-credential mint. Same main-process placement as the revoke
  // calls, with the added reason that the retained step-up bearer must never
  // reach the renderer.
  mintHostCredential: "runnerHost:auth:hosts:mintCredential",
  // Cross-window arbitration for the mint above. Each BrowserWindow is its own
  // module realm, so the renderer's "one prompt per host" memo does not span
  // them; main holds the single registry every window claims against.
  requestStepUpChallenge: "runnerHost:auth:stepUp:challenge",
  verifyStepUpChallenge: "runnerHost:auth:stepUp:verify",
  // Remote Host Support (§13, T16): `PATCH /api/v3/hosts/:hostId` — "Update
  // now" / auto-policy toggle / "Apply now — ends N sessions". Same CORS
  // reason as `listRegisteredHosts`.
  updateHostVersionPolicy: "runnerHost:hosts:updateVersionPolicy",
  // "Remove from account": `POST /api/v3/hosts/:hostId/deregister`. Same CORS
  // reason as the two above — and, like them, a registry-only write that needs
  // no route to the machine, which is why it does not live on the host-
  // management bridge next to the OS-service verbs it must not be confused with.
  readHostOwnership: "runnerHost:hosts:readOwnership",
  listTeamComputers: "runnerHost:teams:listComputers",
  mintTeamComputerInstallToken: "runnerHost:teams:mintComputerInstallToken",
  releaseTeamComputer: "runnerHost:hosts:releaseTeamComputer",
  deregisterHostFromAccount: "runnerHost:hosts:deregisterFromAccount",
  // The team's soundtrack set on a staging build, with its samples' links
  // signed: `electron-main/soundtrack/`. Only main holds the key.
  readSoundtrackSet: "runnerHost:soundtrack:readSet",
  // A recording of the music, on a build that is not production: main owns
  // the folder and the names (`electron-main/soundtrack/session-recordings.ts`).
  openSoundtrackRecording: "runnerHost:soundtrack:recording:open",
  appendSoundtrackRecording: "runnerHost:soundtrack:recording:append",
  closeSoundtrackRecording: "runnerHost:soundtrack:recording:close",
  revealSoundtrackRecording: "runnerHost:soundtrack:recording:reveal",
  // The sandbox control plane (traycer-server `/api/sandboxes`). Same CORS
  // reason as the registry calls above: traycer-server's allow-list is the web
  // dashboard origin, so the renderer cannot reach it directly.
  listSandboxSetupBuilds: "runnerHost:sandboxes:setup:builds",
  readSandboxSetupBuildLog: "runnerHost:sandboxes:setup:log",
  rebuildSandboxSetup: "runnerHost:sandboxes:setup:rebuild",
  cancelSandboxSetupBuild: "runnerHost:sandboxes:setup:cancel",
  useSandboxSetupBuild: "runnerHost:sandboxes:setup:use",
  listSandboxes: "runnerHost:sandboxes:list",
  prepareSandboxList: "runnerHost:sandboxes:list:prepare",
  sendSandboxList: "runnerHost:sandboxes:list:send",
  finishSandboxList: "runnerHost:sandboxes:list:finish",
  // The environment directory (`/api/environments`), same reason.
  listEnvironments: "runnerHost:environments:list",
  // The account's auto-approve policy (`/api/traycer/auto-policy`), same reason.
  saveAutoPolicy: "runnerHost:autoPolicy:save",
  // A task's team-environment attachment (`/api/tasks/environment-attachment`), same reason.
  attachTaskEnvironment: "runnerHost:tasks:attachEnvironment",
  // A bot's connector settings (`/api/connector-bindings/**`), same reason.
  botConnectorSettings: "runnerHost:bots:connectorSettings",
  // A task move route (`/api/tasks/move/*`), same reason.
  taskMove: "runnerHost:tasks:move",
  // The Skills settings page's calls to the skill store (`/api/skills/<route>`), same reason.
  skillsRequest: "runnerHost:skills:request",
  getSandboxCosts: "runnerHost:sandboxes:costs",
  getSandboxCost: "runnerHost:sandboxes:cost",
  getSandbox: "runnerHost:sandboxes:get",
  getSandboxCatalogue: "runnerHost:sandboxes:catalogue",
  // traycer-server's Traycer model catalog, for a sandbox's model picker.
  getTraycerModels: "runnerHost:traycer:models",
  // The voice session routes (traycer-server `/api/voice/sessions`): the SDP
  // exchange that opens a session, the match of a person's words to a card,
  // and the session's end. Same CORS reason as above.
  getVoiceAvailability: "runnerHost:voice:availability",
  mintVoiceSession: "runnerHost:voice:sessions:mint",
  answerVoiceCard: "runnerHost:voice:sessions:answer",
  endVoiceSession: "runnerHost:voice:sessions:end",
  // Whether the sender window holds a live voice session: such a window is
  // hidden, not destroyed, when the person closes it.
  setVoiceSessionLive: "runnerHost:voice:setLive",
  // What the sender window's live session is doing (listening or muted), for
  // the voice item shown while it is away.
  setVoiceSessionIndicator: "runnerHost:voice:setIndicator",
  createSandbox: "runnerHost:sandboxes:create",
  destroySandbox: "runnerHost:sandboxes:destroy",
  patchSandbox: "runnerHost:sandboxes:patch",
  updateSandboxVersionPolicy: "runnerHost:sandboxes:updateVersionPolicy",
  keepSandbox: "runnerHost:sandboxes:keep",
  runSandboxVerb: "runnerHost:sandboxes:verb",
  cancelSandboxWake: "runnerHost:sandboxes:cancelWake",
  getSandboxAutomation: "runnerHost:sandboxes:automation:get",
  openSandboxAutomation: "runnerHost:sandboxes:automation:open",
  // The secrets broker (authn), from Electron main for the same reason.
  getSandboxGrants: "runnerHost:sandboxSecrets:grants",
  getTeamEnvironment: "runnerHost:environments:team",
  replaceEnvironmentApiKey: "runnerHost:environments:replaceApiKey",
  getEnvironmentProviders: "runnerHost:environments:providers",
  remoteMcpLogin: "runnerHost:remoteMcpLogin",
  openExternalLink: "runnerHost:openExternalLink",
  getRegisteredUrlSchemes: "runnerHost:getRegisteredUrlSchemes",
  requestMicrophoneAccess: "runnerHost:requestMicrophoneAccess",
  openMicrophoneSettings: "runnerHost:openMicrophoneSettings",
  openFullDiskAccessSettings: "runnerHost:openFullDiskAccessSettings",
  notificationOpenSystemSettings: "runnerHost:notifications:openSystemSettings",
  notificationShow: "runnerHost:notifications:show",
  // PRELOAD-INTERNAL: whether this window's GUI hears `notificationClick`, so
  // main can hold a chat link until a window it started or reopened does.
  notificationClickListening: "runnerHost:notifications:clickListening",
  traySetEpics: "runnerHost:tray:setEpics",
  traySetIndicator: "runnerHost:tray:setIndicator",
  workspaceFoldersPick: "runnerHost:workspaceFolders:pick",
  fileDropWriteTemporary: "runnerHost:fileDrops:writeTemporary",
  fileDropCopyTemporary: "runnerHost:fileDrops:copyTemporary",
  fileDropReadNativeClipboardPaths:
    "runnerHost:fileDrops:readNativeClipboardPaths",
  fileSave: "runnerHost:file:save",
  // Opens a file `fileSave` wrote earlier in this process lifetime with the
  // OS default app (the "Open file" action on the saved toast). Main keeps
  // the allowlist of paths it saved, so the renderer can only ever open what
  // the user just chose in the native save dialog - never an arbitrary path.
  fileOpenSaved: "runnerHost:file:openSaved",
  // Downloads an https URL into a file the user names in the native save
  // dialog, through the session's own download manager, so the bytes go
  // network → disk and never through the renderer.
  fileDownloadUrl: "runnerHost:file:downloadUrl",
  clipboardWriteImage: "runnerHost:clipboard:writeImage",
  requestHostRespawn: "runnerHost:host:requestRespawn",
  // The `hostId` in `pid.json`, read as a pure structural parse with no
  // reachability requirement. `localHostChange` only ever emits a snapshot
  // for a host that is actually dialable, so while the host is down the
  // renderer has no way to recognise this machine's own registry entry.
  // This is that durable identity, and the renderer needs it precisely when
  // no snapshot exists.
  lastKnownLocalHostId: "runnerHost:host:lastKnownLocalHostId",
  // PULL for the same snapshot `localHostChange` pushes.
  //
  // The push side is edge-triggered onto a renderer-side cache that starts at
  // `null`, so every delivery hazard between the two processes - a window that
  // registers after the fan-out, a `webContents` reload that resets the preload
  // cache, a send dropped while the renderer navigates - is INDISTINGUISHABLE
  // in the renderer from "this machine has no host", and stays that way until
  // the main process happens to emit a change. On a steady-state host that
  // change may never come. This channel removes the whole class: a subscriber
  // asks for the current value instead of hoping it was told.
  localHostSnapshot: "runnerHost:host:localHostSnapshot",
  // PULL for the same state `localHostUnresponsiveChange` pushes, for the
  // same reason as `localHostSnapshot`: a window that subscribes after the
  // push asks instead of hoping it was told.
  localHostUnresponsive: "runnerHost:host:localHostUnresponsive",
  // The force restart offered for an unresponsive host, carrying that host's
  // pid: main restarts only while the same host is published and still not
  // answering, never whatever host has replaced it since.
  forceRestartUnresponsiveHost: "runnerHost:host:forceRestartUnresponsive",
  setUnsyncedEditsSnapshot: "runnerHost:appLifecycle:setUnsyncedEditsSnapshot",
  // Renderer-initiated app quit (the removed surface's "Quit Traycer" button).
  // Routes through the normal `before-quit` flow (unsynced-edits guard etc.).
  appLifecycleQuit: "runnerHost:appLifecycle:quit",
  acknowledgeQuitRequest: "runnerHost:appLifecycle:acknowledgeQuitRequest",
  respondToQuitRequest: "runnerHost:appLifecycle:respondToQuitRequest",
  freshUnsyncedSnapshotResponse:
    "runnerHost:appLifecycle:freshUnsyncedSnapshotResponse",
  // The CROSS-WINDOW unsyncable set, which no renderer can compute: each one
  // holds only its own Epic session registry, while `appUpdateInstall`
  // restarts the whole app and its quit path deliberately skips the
  // unsynced-edits interception. Asked before authorizing that install.
  unsyncableWorkAcrossWindows:
    "runnerHost:appLifecycle:unsyncableWorkAcrossWindows",
  windowsList: "runnerHost:windows:list",
  windowsRequestNew: "runnerHost:windows:requestNew",
  windowsRequestFocus: "runnerHost:windows:requestFocus",
  windowsRequestClose: "runnerHost:windows:requestClose",
  windowsRequestOpenEpicInNewWindow:
    "runnerHost:windows:requestOpenEpicInNewWindow",
  windowsRequestOpenDraftInNewWindow:
    "runnerHost:windows:requestOpenDraftInNewWindow",
  windowsFinishMarkedDraftMove: "runnerHost:windows:finishMarkedDraftMove",
  ownershipSnapshot: "runnerHost:windows:ownership:snapshot",
  ownershipClaim: "runnerHost:windows:ownership:claim",
  ownershipRelease: "runnerHost:windows:ownership:release",
  epicVisibilitySnapshot: "runnerHost:windows:epicVisibility:snapshot",
  epicVisibilityReport: "runnerHost:windows:epicVisibility:report",
  windowVisibilitySnapshot: "runnerHost:windows:windowVisibility:snapshot",
  backgroundRenderingSet: "runnerHost:windows:backgroundRendering:set",
  perWindowStateGet: "runnerHost:windows:perWindowState:get",
  perWindowStateCapabilities: "runnerHost:windows:perWindowState:capabilities",
  perWindowStateUpdate: "runnerHost:windows:perWindowState:update",
  perWindowStateRequestWrite: "runnerHost:windows:perWindowState:requestWrite",
  perWindowStateClear: "runnerHost:windows:perWindowState:clear",
  pendingLandingReturnPrepare: "runnerHost:pendingLandingReturn:prepare",
  draftImagesPut: "runnerHost:draftImages:put",
  draftImagesGet: "runnerHost:draftImages:get",
  draftImagesList: "runnerHost:draftImages:list",
  draftImagesClearCompleted: "runnerHost:draftImages:clearCompleted",
  draftImagesCollect: "runnerHost:draftImages:collect",
  draftImagesAnswer: "runnerHost:draftImages:answer",
  authSessionGet: "runnerHost:windows:authSession:get",
  authSessionSet: "runnerHost:windows:authSession:set",
  authSessionRestoreLocal: "runnerHost:windows:authSession:restoreLocal",
  authSessionRevoke: "runnerHost:windows:authSession:revoke",
  supportSnapshotGet: "runnerHost:support:snapshot:get",
  supportRevealLog: "runnerHost:support:log:reveal",
  supportSubmitReport: "runnerHost:support:report:submit",
  supportTailLog: "runnerHost:support:log:tail",
  supportFreezeEvidence: "runnerHost:support:evidence:freeze",
  supportDiscardFrozenEvidence: "runnerHost:support:evidence:discard",
  supportReadFrozenLogTail: "runnerHost:support:evidence:log:tail",
  supportFreezeOtherHostLogs:
    "runnerHost:support:evidence:otherHostLogs:freeze",
  supportSaveDiagnosticBundle: "runnerHost:support:diagnosticBundle:save",
  // Per-install report ledger. Read-only surface for the dialog's
  // "Nth time on this install" strip; sightings write via freezeEvidence,
  // filed reports write on delivered submit - neither is renderer-writable.
  supportGetFingerprintOccurrence:
    "runnerHost:support:ledger:fingerprintOccurrence:get",
  // Ticket 09 / T6: the sole main-process producer of public (GitHub-bound)
  // text, always behind the deep scrubber.
  supportBuildPublicDraft: "runnerHost:support:publicDraft:build",
  serviceInstall: "runnerHost:service:install",
  serviceUninstall: "runnerHost:service:uninstall",
  serviceStart: "runnerHost:service:start",
  serviceStop: "runnerHost:service:stop",
  serviceRestart: "runnerHost:service:restart",
  serviceUpgrade: "runnerHost:service:upgrade",
  serviceEnableLinger: "runnerHost:service:enableLinger",
  serviceGetLogTail: "runnerHost:service:getLogTail",
  migrationAnnounceRunning: "runnerHost:migration:announceRunning",
  migrationGetRunningSnapshot: "runnerHost:migration:getRunningSnapshot",
  // `traycer` CLI subprocess invocations. The renderer drives bootstrap-
  // config CRUD and host-status reads through these instead of hitting
  // SQLite or host RPC directly - single seam, host-down-tolerant.
  traycerHostStatus: "runnerHost:traycer:host:status",
  traycerConfigShellGet: "runnerHost:traycer:config:shell:get",
  traycerConfigShellSet: "runnerHost:traycer:config:shell:set",
  traycerConfigShellReset: "runnerHost:traycer:config:shell:reset",
  traycerConfigShellList: "runnerHost:traycer:config:shell:list",
  traycerConfigShellAdd: "runnerHost:traycer:config:shell:add",
  traycerConfigShellRemove: "runnerHost:traycer:config:shell:remove",
  traycerConfigShellRevertArgs: "runnerHost:traycer:config:shell:revert-args",
  // Native (non-CLI) helpers for the "Add a shell" picker section: a debounced
  // fs existence/executability probe and the native file dialog.
  traycerConfigShellProbe: "runnerHost:traycer:config:shell:probe",
  traycerConfigShellPickProgramFile:
    "runnerHost:traycer:config:shell:pickProgramFile",
  traycerConfigEnvList: "runnerHost:traycer:config:env:list",
  traycerConfigEnvSet: "runnerHost:traycer:config:env:set",
  traycerConfigEnvDelete: "runnerHost:traycer:config:env:delete",
  recentDocumentAdd: "runnerHost:recentDocuments:add",
  windowCaptureRegion: "runnerHost:window:captureRegion",
  windowFlashFrame: "runnerHost:window:flashFrame",
  windowSetProgressBar: "runnerHost:window:setProgressBar",
  appSetBadgeCount: "runnerHost:app:setBadgeCount",
  windowSetRepresentedFilename: "runnerHost:window:setRepresentedFilename",
  windowSetDocumentEdited: "runnerHost:window:setDocumentEdited",
  windowSetContentProtection: "runnerHost:window:setContentProtection",
  diagnosticsGetMetrics: "runnerHost:diagnostics:getMetrics",
  diagnosticsGetAppMetrics: "runnerHost:diagnostics:getAppMetrics",
  diagnosticsTakeHeapSnapshot: "runnerHost:diagnostics:takeHeapSnapshot",
  diagnosticsMeasureJsHeaps: "runnerHost:diagnostics:measureJsHeaps",
  diagnosticsTraceStart: "runnerHost:diagnostics:trace:start",
  diagnosticsTraceStop: "runnerHost:diagnostics:trace:stop",
  rendererCrashPersist: "runnerHost:rendererCrash:persist",
  appUpdateGetSnapshot: "runnerHost:appUpdate:getSnapshot",
  appUpdateCheck: "runnerHost:appUpdate:check",
  appUpdateSetAllowPrerelease: "runnerHost:appUpdate:setAllowPrerelease",
  appUpdateDownload: "runnerHost:appUpdate:download",
  appUpdateInstall: "runnerHost:appUpdate:install",
  appUpdateResolveCompatRecovery: "runnerHost:appUpdate:resolveCompatRecovery",
  globalShortcutsGetSnapshot: "runnerHost:globalShortcuts:getSnapshot",
  globalShortcutsSet: "runnerHost:globalShortcuts:set",
  // The person's choices kept in files by the main process
  // (`desktop-state-types.ts`): one invoke per operation. Each operation
  // that changes state runs whole, file work included, in arrival order.
  desktopStateOpen: "runnerHost:desktopState:open",
  desktopStateSetItem: "runnerHost:desktopState:setItem",
  desktopStateRemoveItem: "runnerHost:desktopState:removeItem",
  desktopStateSaveConfirmed: "runnerHost:desktopState:saveConfirmed",
  desktopStateSetPins: "runnerHost:desktopState:setPins",
  desktopStateSetClearTime: "runnerHost:desktopState:setClearTime",
  desktopStateMarkSeen: "runnerHost:desktopState:markSeen",
  desktopStateAwaitDurable: "runnerHost:desktopState:awaitDurable",
  desktopStateImportLegacy: "runnerHost:desktopState:importLegacy",
  desktopStateClear: "runnerHost:desktopState:clear",
  desktopStateAdmission: "runnerHost:desktopState:admission",
  desktopStateLoadAccount: "runnerHost:desktopState:loadAccount",
  systemPreferencesAccentColor: "runnerHost:systemPreferences:accentColor",
  systemPreferencesAppearance: "runnerHost:systemPreferences:appearance",
  systemPreferencesAccessibilityTheme:
    "runnerHost:systemPreferences:accessibilityTheme",
  touchIdAvailable: "runnerHost:touchId:available",
  touchIdPrompt: "runnerHost:touchId:prompt",
  windowSetVibrancy: "runnerHost:window:setVibrancy",
  windowSetBackgroundMaterial: "runnerHost:window:setBackgroundMaterial",
  windowSetVisibleOnAllWorkspaces:
    "runnerHost:window:setVisibleOnAllWorkspaces",
  proxyAuthList: "runnerHost:proxyAuth:list",
  proxyAuthSave: "runnerHost:proxyAuth:save",
  proxyAuthClear: "runnerHost:proxyAuth:clear",
  proxySetConfig: "runnerHost:proxy:setConfig",
  proxyResolve: "runnerHost:proxy:resolve",
  certTrustList: "runnerHost:cert:list",
  certTrustAdd: "runnerHost:cert:trust",
  certTrustRemove: "runnerHost:cert:untrust",
  certTrustListPending: "runnerHost:cert:listPending",
  certTrustDismissPending: "runnerHost:cert:dismissPending",
  certTrustSystemDialog: "runnerHost:cert:systemDialog",
  windowSetOverlayIcon: "runnerHost:window:setOverlayIcon",
  // Windows-only: repaints the native min/max/close controls (Chromium's
  // Window Controls Overlay) with the renderer's theme-derived colors.
  windowSetTitleBarOverlay: "runnerHost:window:setTitleBarOverlay",
  // Windows frameless title bars cannot display Electron's native menu row.
  // The renderer supplies the clicked top-level label's anchor point and main
  // opens the corresponding submenu from the canonical application Menu.
  menuGetSnapshot: "runnerHost:menu:getSnapshot",
  menuExecuteItem: "runnerHost:menu:executeItem",
  menuOpenTopLevel: "runnerHost:menu:openTopLevel",
  displayList: "runnerHost:display:list",
  gpuAccelerationGet: "runnerHost:gpu:get",
  gpuAccelerationSet: "runnerHost:gpu:set",
  logLevelsGet: "runnerHost:logLevels:get",
  logLevelsSet: "runnerHost:logLevels:set",
  // Host lifecycle mode (host-lifecycle-modes). A capability of its own,
  // independent of `hostManagement` and registered in `none` mode too, so a
  // machine that runs no local host can still switch back.
  hostLifecycleGet: "runnerHost:hostLifecycle:get",
  hostLifecycleSet: "runnerHost:hostLifecycle:set",
  // The quit transaction's renderer round-trip (host-lifecycle-modes):
  // the modal's answer to a `hostQuitRequest`. Main ignores an unknown or
  // stale `requestId`.
  hostQuitRespond: "runnerHost:hostQuit:respond",
  // PRELOAD-INTERNAL, never on the renderer surface. `listening` is this
  // window's readiness for a quit request (the preload reports its first
  // `onQuitRequest` subscriber and its last dispose), and `acknowledge` is the
  // servicing ack the preload sends once a request reached a handler that did
  // not throw - together the host-quit equivalent of the unsynced-edits path's
  // `appLifecycleReadyWindowIds` + `acknowledgeQuitRequest`. Without them a
  // window that never mounted the modal, or a frozen renderer, would hold a
  // quit open for ever.
  hostQuitListening: "runnerHost:hostQuit:listening",
  hostQuitAcknowledge: "runnerHost:hostQuit:acknowledge",
  featureSettingsGet: "runnerHost:featureSettings:get",
  agentFeedbackEnabledSet: "runnerHost:featureSettings:agentFeedback:set",
  // Enumerates fonts installed on this machine for the Appearance font
  // pickers (Settings → Appearance → UI/Code/Terminal font).
  fontsList: "runnerHost:fonts:list",
  // Renderer-driven sleep prevention. The renderer recomputes
  // `preventSleepWhileRunning && anyLocalAgentActive` and pushes the boolean
  // here; main holds a single `powerSaveBlocker` while any window wants it.
  powerSetSleepBlocked: "runnerHost:power:setSleepBlocked",
  // Host management - Settings → Host, Doctor failure card, registry
  // update notice. Each handler invokes a `traycer host …` subcommand
  // (NDJSON) and projects the terminal `result.data` payload to the
  // renderer. Long-running invokes also fan out progress on
  // `cliOperationProgress` keyed by `operationId`.
  // Two-lane canonical `HostController` status (Host Update Layer Redesign
  // Tech Plan). Read once on mount; live updates arrive on
  // `hostControllerStatusChange`.
  traycerHostControllerStatusGet:
    "runnerHost:traycer:host:controllerStatus:get",
  // Idempotent "converge the host to reachable" (post-auth provisioning,
  // manual retry, Force restart). Resolves a `MutationOutcome`.
  traycerHostReopenForUpdate: "runnerHost:traycer:host:reopenForUpdate",
  traycerHostConvergeReady: "runnerHost:traycer:host:convergeReady",
  // Applies the currently-staged version. Resolves a `MutationOutcome`.
  traycerHostApplyStaged: "runnerHost:traycer:host:applyStaged",
  // Activates an installed-but-not-activated record (packaged-macOS
  // post-commit activation, or clearing activation debt). Resolves a
  // `MutationOutcome`.
  traycerHostActivateInstalled: "runnerHost:traycer:host:activateInstalled",
  traycerHostDeferIdleActivation: "runnerHost:traycer:host:deferIdleActivation",
  // Pins an explicit version (incl. downgrades). Resolves a
  // `MutationOutcome`.
  traycerHostInstallVersion: "runnerHost:traycer:host:installVersion",
  traycerHostUninstall: "runnerHost:traycer:host:uninstall",
  // In-app "Remove Traycer" (Settings → General → Danger Zone). Orchestrates
  // the full background-component teardown (sentinel + login item + `host
  // uninstall --all`); distinct from the host-only `traycerHostUninstall`.
  traycerAppUninstall: "runnerHost:traycer:app:uninstall",
  // Read / clear the persisted "removed by user" sentinel that gates
  // auto-provisioning after an in-app removal.
  traycerHostRemovalGet: "runnerHost:traycer:host:removal:get",
  traycerHostRemovalClear: "runnerHost:traycer:host:removal:clear",
  traycerHostRestart: "runnerHost:traycer:host:restart",
  traycerHostLogs: "runnerHost:traycer:host:logs",
  traycerHostDoctor: "runnerHost:traycer:host:doctor",
  traycerHostAvailable: "runnerHost:traycer:host:available",
  traycerHostInstalled: "runnerHost:traycer:host:installed",
  traycerServiceRegister: "runnerHost:traycer:service:register",
  traycerServiceDeregister: "runnerHost:traycer:service:deregister",
  traycerRegistryCheck: "runnerHost:traycer:registry:check",
  traycerFreePortAndRestart: "runnerHost:traycer:freePortAndRestart",
  traycerFreePortAndRestartIfIdle:
    "runnerHost:traycer:freePortAndRestartIfIdle",
  traycerDoctorRepairQueued: "runnerHost:traycer:doctorRepairQueued",
  traycerCliManifestRead: "runnerHost:traycer:cli:manifestRead",
  traycerHostStartStatus: "runnerHost:traycer:host:startStatus",
  traycerHostStartStopped: "runnerHost:traycer:host:startStopped",
  traycerHostOpenLoginItems: "runnerHost:traycer:host:openLoginItems",
  // Separate from `host:restart` because the lane refusal must be ATOMIC with
  // the submission: main tests the exclusive mutation lane and enqueues in one
  // synchronous stretch, which a renderer reading status and then submitting
  // cannot do. `host:restart` keeps its queueing semantics for the tray/menu;
  // a Settings restart refuses instead of firing a kill against state the
  // person never saw.
  traycerHostRestartIfIdle: "runnerHost:traycer:host:restartIfIdle",
  // The lifecycle card's idle-gated SERVICE restart: fenced and refusing like
  // the one above, but the host's busy veto stands (no `--force`).
  traycerHostServiceRestartIfHostIdle:
    "runnerHost:traycer:host:serviceRestartIfHostIdle",
  traycerDoctorRepairIfIdle: "runnerHost:traycer:doctor:repairIfIdle",
  traycerHostNameGet: "runnerHost:traycer:host:name:get",
  traycerHostNameSet: "runnerHost:traycer:host:name:set",
  // Windows attach to the authority in main, report connection evidence and
  // request fleet refreshes. SelectionAuthorityChannels checks these names
  // against the maps in `selection-authority-ipc.ts`.
  selectionAttach: "runnerHost:selection:attach",
  selectionReportEvidence: "runnerHost:selection:reportEvidence",
  selectionRefreshFleet: "runnerHost:selection:refreshFleet",
  zoomGet: "runnerHost:zoom:get",
  zoomSet: "runnerHost:zoom:set",
  zoomStepIn: "runnerHost:zoom:stepIn",
  zoomStepOut: "runnerHost:zoom:stepOut",
  zoomReset: "runnerHost:zoom:reset",
  // The main-owned `browser.sessions` stream (browser-security-hardening H10).
  // The renderer says WHICH stream should exist and relays the three
  // user-initiated requests; the socket, and with it every cookie-bearing
  // frame on it, lives in main. `...Open` carries a host ID and no directory
  // row - main resolves the row itself, because the row carries the host's
  // static Noise key.
  browserViewSessionsOpen: "runnerHost:browserView:sessions:open",
  browserViewSessionsClose: "runnerHost:browserView:sessions:close",
  browserViewSessionsSend: "runnerHost:browserView:sessions:send",
  browserViewAttachSurface: "runnerHost:browserView:nativeTab:attachSurface",
  browserViewDetachSurface: "runnerHost:browserView:nativeTab:detachSurface",
  browserViewControlElectronTab: "runnerHost:browserView:nativeTab:control",
  browserViewGuestViewportResult: "runnerHost:browserView:guest:viewportResult",
  browserViewGuestDrawHoldApplied:
    "runnerHost:browserView:guest:drawHoldApplied",
  browserViewGuestFrameRehideResult:
    "runnerHost:browserView:guest:frameRehideResult",
  browserViewPagePromptAnswer: "runnerHost:browserView:pagePrompt:answer",
  browserViewPasskeyPickerAnswer: "runnerHost:browserView:passkeyPicker:answer",
  browserViewGuestHeldInputReport:
    "runnerHost:browserView:guest:heldInputReport",
  browserViewGuestPressReport: "runnerHost:browserView:guest:pressReport",
  browserViewAgentFocusReport: "runnerHost:browserView:agentFocus:report",
  browserViewSetReservedChords: "runnerHost:browserView:setReservedChords",
  browserViewFindInPage: "runnerHost:browserView:findInPage",
  browserViewStopFindInPage: "runnerHost:browserView:stopFindInPage",
  browserViewCancelDownload: "runnerHost:browserView:cancelDownload",
  browserViewTrustCertificate: "runnerHost:browserView:trustCertificate",
  browserViewCapturePage: "runnerHost:browserView:capturePage",
  // Clear cookies for one site (keychain refactor ticket 07): the user's
  // tile-menu action, which reports the emptied slice to the host. There is no
  // receiving half - universal-sign-in ticket 08 retired the host-driven
  // eviction along with the `primaryProfileEvict` frame that drove it.
  browserViewClearSite: "runnerHost:browserView:primaryProfile:clearSite",
  // Saved browser logins: on by default, off only if the user says so in
  // Settings. `...Set` switches the partition and brings the live tiles back.
  browserViewSaveLoginsGet: "runnerHost:browserView:saveLogins:get",
  browserViewSaveLoginsSet: "runnerHost:browserView:saveLogins:set",
  // "Forget all browser logins" (keychain refactor ticket 08). Driven by
  // Settings, alongside the `forgetLogins` frame that shreds each connected
  // host's slice: this half empties the local jars and records the forget in
  // the ledger, which is what reaches the hosts that were not connected
  // (universal-sign-in decision 6).
  browserViewDirectRemoval: "runnerHost:browserView:directRemoval",
  browserViewForgetLogins: "runnerHost:browserView:forgetLogins",
  // A task stopped being editable in this window: main closes that task's
  // real tabs in the sending window, and acts on nothing else in the message.
  browserViewCloseRealTabsOfTask:
    "runnerHost:browserView:realTabs:closeForTask",
  // "Clear" on one row of Settings > Browser. Main confirms it and main sends
  // the `clearSite` frames: it is forget-all one domain at a time as far as a
  // host's slice is concerned, so a renderer may ask for it and may not
  // perform it (H05's residual for H10).
  browserViewClearSavedLoginSite: "runnerHost:browserView:clearSavedLoginSite",
  // Import logins from another browser on this machine. `listSources` and
  // `scan` read metadata only; `pickFile` opens the native dialog from main
  // so the renderer never names a path; `run` is the one call that opens the
  // OS keystore and writes the durable jar, and the one that pushes it to the
  // hosts. None of the four rejects.
  browserViewLoginImportListSources:
    "runnerHost:browserView:loginImport:listSources",
  browserViewLoginImportPickFile: "runnerHost:browserView:loginImport:pickFile",
  browserViewLoginImportScan: "runnerHost:browserView:loginImport:scan",
  browserViewLoginImportRun: "runnerHost:browserView:loginImport:run",
  browserViewStartAnnotation: "runnerHost:browserView:annotation:start",
  browserViewCancelAnnotation: "runnerHost:browserView:annotation:cancel",
  browserViewSetAnnotationTargetChatLabel:
    "runnerHost:browserView:annotation:setTargetChatLabel",
  browserViewAnnotationAttachResult:
    "runnerHost:browserView:annotation:attachResult",
  // Native-tab PiP capture (agent-browser-pip ticket 02). Rides the existing
  // debugger attach; frames are pushed on `pipCaptureFrame`.
  pipCaptureStart: "runnerHost:pipCapture:start",
  pipCaptureStop: "runnerHost:pipCapture:stop",
} as const;

export const RunnerHostEvent = {
  sandboxArtifactCancel: "runnerHost:event:sandboxArtifact:cancel",
  sandboxArtifactRequest: "runnerHost:event:sandboxArtifact:request",
  authCallback: "runnerHost:event:authCallback",
  connectorReturnAvailable: "runnerHost:event:connectorReturnAvailable",
  connectorAppLinkAvailable: "runnerHost:event:connectorAppLinkAvailable",
  connectorLinkAvailable: "runnerHost:event:connectorLinkAvailable",
  webhookLinkAvailable: "runnerHost:event:webhookLinkAvailable",
  // Credentials-file change broadcast (tech plan §3/§4). Fired by the main
  // `FileTokenStore`'s owned watcher on every observed change (external writes
  // AND self-writes) so each renderer's reconcile worker re-reads the file. The
  // watcher itself lands in §4; the channel + preload subscription ship now.
  authTokenStoreChange: "runnerHost:event:auth:tokenStore:change",
  hostTokensChange: "runnerHost:event:auth:hostTokens:change",
  authSignInStorageLowChanged:
    "runnerHost:event:auth:sign-in-storage-low-changed",
  // Terminal outcome of a device-flow attempt, keyed by `attemptId` so a
  // superseded attempt's late result can't be mistaken for the live one.
  deviceFlowResult: "runnerHost:event:deviceFlowResult",
  localHostChange: "runnerHost:event:localHostChange",
  // The health monitor's verdict that the local host is alive but has not
  // answered past the busy window (`LocalHostUnresponsive`), or `null` once it
  // answers again or dies. The renderer offers a force restart; nothing is
  // killed on this signal.
  localHostUnresponsiveChange: "runnerHost:event:localHostUnresponsiveChange",
  // OS wake pulse (powerMonitor `resume` / `unlock-screen`) bridged to the
  // renderer so it force-reconnects its host streams - re-registering the
  // live request context within seconds of wake instead of waiting out the
  // ~60s heartbeat. Payload: `DesktopSystemWake`, which says whether the
  // screen is still locked.
  systemResumed: "runnerHost:event:systemResumed",
  // The person is leaving the machine (powerMonitor `suspend` /
  // `lock-screen`), bridged so a live voice session ends and its microphone
  // closes. No payload.
  systemSuspended: "runnerHost:event:systemSuspended",
  // The voice item's Mute, Unmute or End, sent to the one window whose live
  // session it shows. Payload: `VoiceTrayAction`.
  voiceTrayAction: "runnerHost:event:voiceTrayAction",
  notificationClick: "runnerHost:event:notificationClick",
  notificationForegroundDisplay:
    "runnerHost:event:notificationForegroundDisplay",
  trayEpicSelected: "runnerHost:event:trayEpicSelected",
  quitRequested: "runnerHost:event:quitRequested",
  quitRequestWithdrawn: "runnerHost:event:quitRequestWithdrawn",
  appUpdateInstallRequested: "runnerHost:event:appUpdateInstallRequested",
  getFreshUnsyncedSnapshot: "runnerHost:event:getFreshUnsyncedSnapshot",
  windowsChange: "runnerHost:event:windows:change",
  ownershipChange: "runnerHost:event:windows:ownership:change",
  epicVisibilityChange: "runnerHost:event:windows:epicVisibility:change",
  windowVisibilityChange: "runnerHost:event:windows:windowVisibility:change",
  perWindowStateChange: "runnerHost:event:windows:perWindowState:change",
  draftImagesPrepare: "runnerHost:event:draftImages:prepare",
  draftImagesSettled: "runnerHost:event:draftImages:settled",
  authSessionChange: "runnerHost:event:windows:authSession:change",
  /**
   * Display of an interactive attempt. Not a session change: main relays it
   * and does not store it as the committed session.
   */
  authPresentation: "runnerHost:event:windows:authPresentation",
  /** Main accepted retirement and names the account's renderer-local buckets. */
  authAccountRetired: "runnerHost:event:windows:authAccountRetired",
  /**
   * A terminal verdict loss, fanned to EVERY window.
   *
   * Its own channel because `authSessionChange` structurally cannot carry
   * this: main answers a revoke by dropping its verification and fanning the
   * session out UNCHANGED, so siblings see a byte-identical snapshot and
   * treat it as an echo - while their own auth stores still read `signed-in`
   * and keep spending the rejected bearer on cloud work. Flattening the
   * revoke into a status instead would sign every window out, which is the
   * outcome `unverified` exists to avoid.
   *
   * Carries the rejected bearer so each window can FENCE the demotion to that
   * session: windows' IPC is unordered, so a revoke can arrive after a
   * sibling's fresh sign-in, and one that names a bearer a window no longer
   * holds must leave it alone (`DesktopAuthSession.revokeVerification` fences
   * main's own copy by the same rule). Also carries the revocation scope
   * (`DesktopAuthVerificationRevoked`): a host refuses a "sign out
   * everywhere" bearer at once, so every window must know it, not only the
   * one that saw the refusal.
   */
  authVerificationRevoked: "runnerHost:event:windows:authSession:revoked",
  menuCommand: "runnerHost:event:menu:command",
  menuChanged: "runnerHost:event:menu:changed",
  migrationRunChange: "runnerHost:event:migration:runChange",
  accessibilityThemeChange: "runnerHost:event:accessibilityTheme:change",
  certificateErrorPending: "runnerHost:event:cert:errorPending",
  // A host answered the registry with a different Noise static key than the
  // one this client pinned on first sight (browser-security-hardening H11).
  // Same shape of channel as the certificate refusal above, and for the same
  // reason: the refusal has already happened in main, and this is how a
  // surface gets to say so.
  hostKeyPinMismatch: "runnerHost:event:hostKeyPin:mismatch",
  hostPqKeySignal: "runnerHost:event:hostKeyPin:pqSignal",
  appUpdateChange: "runnerHost:event:appUpdate:change",
  displayTopologyChange: "runnerHost:event:display:topologyChange",
  // Tray-driven host commands forwarded to the renderer's
  // `HostTrayCommandListener`. Payloads match the shared
  // `HostTrayCommand` union.
  hostTrayCommand: "runnerHost:event:host:trayCommand",
  // Canonical two-lane `HostController` status broadcast (Host Update Layer
  // Redesign Tech Plan). Fired on every mutation-lane progress/status
  // change (push) and on a download-lane poll tick while a download is
  // active (see `host-controller-status-broadcast.ts`), so every open
  // window's gate/banner/Settings/tray stay in lockstep.
  hostControllerStatusChange: "runnerHost:event:host:controllerStatusChange",
  // ONE registry read per app, fanned out to every window (redesign P4.1/F22,
  // connection registry §1b/§6). The 60s `GET /api/v3/hosts` cadence used to
  // be a per-window renderer timer, so N windows meant N timers and N fetches
  // against one endpoint; main owns the cadence now and pushes the rows it
  // already fetches for the selection authority's fleet port. The renderer
  // keeps its own timer ONLY where there is no main process to own one
  // (browser/dev, the single-window topology D16 names).
  registeredHostsChange: "runnerHost:event:host:registeredHostsChange",
  zoomChange: "runnerHost:event:zoom:change",
  // macOS trackpad finger-sequence transitions (NSEvent scroll phase) for the
  // history swipe gesture; see `trackpad-scroll-phase-types.ts`.
  trackpadScrollPhase: "runnerHost:event:trackpad:scrollPhase",
  browserViewGuestMountRequested:
    "runnerHost:event:browserView:guest:mountRequested",
  browserViewGuestReleaseRequested:
    "runnerHost:event:browserView:guest:releaseRequested",
  browserViewGuestViewportRequested:
    "runnerHost:event:browserView:guest:viewportRequested",
  browserViewGuestDrawHoldRequested:
    "runnerHost:event:browserView:guest:drawHoldRequested",
  browserViewGuestDrawHoldReleased:
    "runnerHost:event:browserView:guest:drawHoldReleased",
  browserViewGuestFrameRehideRequested:
    "runnerHost:event:browserView:guest:frameRehideRequested",
  browserViewPagePromptChange: "runnerHost:event:browserView:pagePrompt:change",
  browserViewPasskeyPickerChange:
    "runnerHost:event:browserView:passkeyPicker:change",
  browserViewGuestInputHeld: "runnerHost:event:browserView:guest:inputHeld",
  browserViewAgentFocusSignal: "runnerHost:event:browserView:agentFocus:signal",
  browserViewNativeTabStatusChange:
    "runnerHost:event:browserView:nativeTab:statusChange",
  browserViewFindChange: "runnerHost:event:browserView:findChange",
  browserViewDownloadChange: "runnerHost:event:browserView:downloadChange",
  browserViewCertificateError: "runnerHost:event:browserView:certificateError",
  browserViewOpenTileRequest: "runnerHost:event:browserView:openTileRequest",
  browserViewTileCommand: "runnerHost:event:browserView:tileCommand",
  browserViewTileFocused: "runnerHost:event:browserView:tileFocused",
  browserViewTileInteracted: "runnerHost:event:browserView:tileInteracted",
  browserViewSnapshotInvalidated:
    "runnerHost:event:browserView:snapshotInvalidated",
  // Ticket 04 exit-edge handshake: fired once the un-parked native view's
  // first composited frame lands, telling the renderer it may now drop the
  // stand-in it kept mounted since occlusion. Only for tiles that were
  // actually parked; a tile released without ever parking keeps answering
  // through `restoredTiles` on the occlude/release return value.
  browserViewOverlayRestored: "runnerHost:event:browserView:overlayRestored",
  browserViewAnnotationEvent: "runnerHost:event:browserView:annotation",
  browserViewAnnotationAttached:
    "runnerHost:event:browserView:annotationAttached",
  // Everything main forwards from a window's `browser.sessions` stream: the
  // UX frame projection, the stream's lifecycle, and the identity-only tab
  // bindings. No cookie array, storage state or key material can appear here -
  // the payload's frame type is the protocol's `BrowserSessionsUxServerFrame`.
  browserViewDirectRemoval: "runnerHost:event:browserView:directRemoval",
  browserViewSessionsEvent: "runnerHost:event:browserView:sessions:event",
  // Native-tab PiP capture frames (`started` / `frame` / `stalled`).
  pipCaptureFrame: "runnerHost:event:pipCapture:frame",
  globalShortcutsChange: "runnerHost:event:globalShortcuts:change",
  // Every applied desktop state change; an account's records only to the
  // windows bound to that account.
  desktopStateChange: "runnerHost:event:desktopState:change",
  desktopStateAdmission: "runnerHost:event:desktopState:admission",
  // Keys of the undelivered sends another window or main changed.
  undeliveredSendsChange: "runnerHost:event:undeliveredSends:change",
  // Every landing draft's Send in flight, after main changed them.
  landingDraftRetirementsChange:
    "runnerHost:event:landingDraftRetirements:change",
  landingSendsChange: "runnerHost:event:landingSends:change",
  // Selection-authority broadcasts. THREE kinds, each emission carrying its
  // own unique authority revision, so one high-water mark per client totally
  // orders all three (see `selection-authority-ipc.ts`).
  selectionChanged: "runnerHost:event:selection:selectionChanged",
  selectionLeasesChanged: "runnerHost:event:selection:leasesChanged",
  selectionReattachRequired: "runnerHost:event:selection:reattachRequired",
  // A fresh `HostLifecycleView` whenever it changed: a mode change from this
  // app, or a policy / supervisor record written by the CLI.
  hostLifecycleChange: "runnerHost:event:hostLifecycle:change",
  // The quit transaction asking the MRU window's host quit modal for a
  // decision (`HostQuitDecisionRequest`), and its progress after one
  // (`HostQuitStateEvent`, fanned to every window).
  hostQuitRequest: "runnerHost:event:hostQuit:request",
  hostQuitState: "runnerHost:event:hostQuit:state",
  // A quit asking each recording window to finish its recording while the
  // save channels are still up (`soundtrack-recording-ipc.ts`).
  soundtrackRecordingFinish: "runnerHost:event:soundtrack:recording:finish",
} as const;

/**
 * Synchronous preload -> main reads. The preload calls
 * `ipcRenderer.sendSync` at module load to snapshot values the renderer
 * exposes as plain `readonly` strings on its `IRunnerHost`.
 */
export const RunnerHostSync = {
  authnBaseUrl: "runnerHost:sync:authnBaseUrl",
  authRedirectUri: "runnerHost:sync:authRedirectUri",
  connectorReturnScheme: "runnerHost:sync:connectorReturnScheme",
  connectorReturnOwners: "runnerHost:sync:connectorReturnOwners",
  takeConnectorReturn: "runnerHost:sync:takeConnectorReturn",
  takeConnectorAppLink: "runnerHost:sync:takeConnectorAppLink",
  takeConnectorLink: "runnerHost:sync:takeConnectorLink",
  takeWebhookLink: "runnerHost:sync:takeWebhookLink",
  windowId: "runnerHost:sync:windowId",
  initialRoute: "runnerHost:sync:initialRoute",
  sentryRendererDsn: "runnerHost:sync:sentryRendererDsn",
  // The attach generation for this preload load, allocated ENGINE-side (the
  // same pattern that serves `windowId`). No preload-local counter exists, so
  // a reloaded preload can never repeat or reset the sequence.
  selectionAttachSeq: "runnerHost:sync:selectionAttachSeq",
  // A person's host-token era, held by main alone: the renderer reads it at
  // the moment work begins, so it never holds one main did not issue.
  hostTokensEra: "runnerHost:sync:hostTokensEra",
  // A SHA-256 digest of the sign-in main holds for a person, or null when main
  // holds none; never the token: a window keeps a refused mint's record only
  // under the sign-in main holds.
  hostTokensSignIn: "runnerHost:sync:hostTokensSignIn",
  // When the sign-in main holds for a person ends (wall-clock ms), or null.
  hostTokensSignInEndsAt: "runnerHost:sync:hostTokensSignInEndsAt",
  // `"managed"` or `"none"`: whether this app instance runs the local-host
  // lanes, pinned at boot from the lifecycle policy (restart-to-apply).
  localHostCapability: "runnerHost:sync:localHostCapability",
  // Whether this build can read the team's soundtrack set: the toggle is drawn
  // at render, before anything asynchronous could answer.
  soundtrackSourceAvailable: "runnerHost:sync:soundtrackSourceAvailable",
  // Whether this build can save a recording of the music: true only in
  // staging. Elsewhere the recording channels are not registered at all.
  soundtrackRecordingAvailable: "runnerHost:sync:soundtrackRecordingAvailable",
  // The desktop's only copy of a message sent before it was delivered
  // (`undelivered-sends-store.ts`): every read and write is one synchronous
  // call, answered once the change is on disk.
  pendingLandingReturn: "runnerHost:sync:pendingLandingReturn",
  undeliveredSends: "runnerHost:sync:undeliveredSends",
  // The landing drafts with a Send in flight (`landing-send-store.ts`): a
  // stamp or a settlement is answered once it is on disk.
  landingSends: "runnerHost:sync:landingSends",
  // The clear revision main had accepted when this document began, read once
  // by its preload: a clear above it happened during the document's life.
  desktopStateNoticeFrom: "runnerHost:sync:desktopStateNoticeFrom",
} as const;

type RunnerHostInvokeChannel =
  (typeof RunnerHostInvoke)[keyof typeof RunnerHostInvoke];
type RunnerHostEventChannel =
  (typeof RunnerHostEvent)[keyof typeof RunnerHostEvent];
type RunnerHostSyncChannel =
  (typeof RunnerHostSync)[keyof typeof RunnerHostSync];

/**
 * The selection-authority channel set, TYPE-LINKED to the binding maps in
 * `selection-authority-ipc.ts`: the `satisfies` clause below requires exactly
 * one channel constant per map member, so renaming or adding a member there
 * fails this module's compile instead of drifting into a channel that no
 * handler serves. Both the main registration and the preload bridge read the
 * names from here rather than from a second list.
 */
export const SelectionAuthorityChannels = {
  sync: {
    selectionAttachSeq: RunnerHostSync.selectionAttachSeq,
  },
  invoke: {
    attach: RunnerHostInvoke.selectionAttach,
    reportEvidence: RunnerHostInvoke.selectionReportEvidence,
    refreshFleet: RunnerHostInvoke.selectionRefreshFleet,
  },
  event: {
    selectionChanged: RunnerHostEvent.selectionChanged,
    leasesChanged: RunnerHostEvent.selectionLeasesChanged,
    reattachRequired: RunnerHostEvent.selectionReattachRequired,
  },
} as const satisfies {
  sync: Record<keyof SelectionAuthoritySyncMap, RunnerHostSyncChannel>;
  invoke: Record<keyof SelectionAuthorityInvokeMap, RunnerHostInvokeChannel>;
  event: Record<keyof SelectionAuthorityEventMap, RunnerHostEventChannel>;
};
