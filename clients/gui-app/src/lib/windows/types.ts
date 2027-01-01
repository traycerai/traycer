import type {
  LandingDraftProjectionEdit,
  LandingMirrorSave,
  LandingRecoveryUpgrade,
} from "@traycer-clients/shared/landing-draft-projection";
import type {
  LandingDraftLineage,
  LandingDraftLineageEdit,
} from "@traycer-clients/shared/landing-draft-lineage";
import type {
  GlobalShortcutId,
  GlobalShortcutIntent,
  GlobalShortcutStatus,
} from "@traycer-clients/shared/keybindings/global-shortcuts";

export type {
  GlobalShortcutId,
  GlobalShortcutIntent,
  GlobalShortcutStatus,
} from "@traycer-clients/shared/keybindings/global-shortcuts";
import type { HostControllerStatus } from "@traycer-clients/shared/platform/runner-host";
import type { SupportEnvironmentSection } from "@/lib/support-environment-section";

export type DesktopJsonPrimitive = string | number | boolean | null;
export type DesktopJsonValue =
  | DesktopJsonPrimitive
  | readonly DesktopJsonValue[]
  | { readonly [key: string]: DesktopJsonValue };

export interface DesktopWindowSummary {
  readonly windowId: string;
  readonly title: string;
  readonly isFocused: boolean;
  readonly isVisible: boolean;
}

export interface DesktopOwnershipEntry {
  readonly tabId: string;
  readonly epicId: string;
  readonly windowId: string;
}

export type DesktopOwnershipClaimResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly currentOwner: string }
  | { readonly ok: false; readonly unadmitted: true };

export type DesktopOwnershipReleaseResult = { readonly released: boolean };

/**
 * One window's currently VISIBLE Epics. Distinct from
 * {@link DesktopOwnershipEntry}, which is per tab and counts hidden tabs too -
 * see the desktop-side `EpicVisibilityEntry` for why reading ownership as
 * visibility would disable parking for every multi-window case.
 */
export interface DesktopEpicVisibilityEntry {
  readonly windowId: string;
  readonly epicIds: readonly string[];
}

export interface DesktopPerWindowEpicViewTab {
  readonly id: string;
  readonly epicId: string;
  readonly name: string;
  readonly surfaceMode?:
    | { readonly kind: "epic" }
    | { readonly kind: "phase-migration"; readonly phaseId: string };
}

export type DesktopPerWindowStateFeature =
  | "tab-strip-layout-v2"
  | "active-route-v1";

export interface DesktopPerWindowStateCapabilities {
  readonly schemaVersion: number;
  readonly features: readonly DesktopPerWindowStateFeature[];
}

export interface LandingSiblingSave {
  readonly sequence: number;
  readonly draftId: string;
  readonly successorId: string;
  readonly editId: string;
}

export interface DesktopPerWindowStateUpdateAcknowledgement {
  readonly landingSiblingSaves?: readonly LandingSiblingSave[];
  readonly capabilities: DesktopPerWindowStateCapabilities;
  readonly revision: number;
  readonly landingRejected?: true;
}

export interface DesktopPerWindowLandingDraft {
  readonly id: string;
  readonly ownershipEpoch?: string;
  /**
   * Full editor JSON (hash-only image nodes, no base64). Crosses the IPC
   * boundary as opaque `DesktopJsonValue`; validated on parse, not via casts.
   */
  readonly content: DesktopJsonValue;
  /** Cursor position (from/to) as opaque JSON; parsed back to `{from,to}|null`. */
  readonly selection: DesktopJsonValue | null;
  /** Last content/selection edit time; drives LRU eviction on the renderer. */
  readonly lastTouchedAt: number;
  readonly settings: DesktopJsonValue | null;
  readonly workspace: DesktopJsonValue | null;
  /**
   * Tab-strip membership. Older snapshots omit it (`null` = open).
   * Closed drafts are persisted so reload can keep them out of the strip
   * without dropping their image-hash roots.
   */
  readonly closed: boolean | null;
  /** The sandbox a given-back message was going to; present only while set. */
  readonly returnedSandbox?: DesktopJsonValue;
  readonly workspaceSeedPending?: boolean;
  readonly runSettingsKey?: string;
  /** Present, as `true`, only while nobody chose the draft's account. */
  readonly accountFollowsDefault?: boolean;
  /** The host the draft was opened for; present only while set. */
  readonly namedHostId?: string;
  /**
   * The host the renderer's order for a new bot placed the draft on while no
   * computer served the app; present only while set.
   */
  readonly ruleHostId?: string;
  /** This draft's computer, local to the window even across restarts. */
  readonly heldComputerId?: string;
  /** A choice in the draft, distinct from the defaults it opened with. */
  readonly computerChoice?: "folder" | "model";
  /** The computer's folders, kept while the draft is on a sandbox. */
  readonly keptWorkspace?: DesktopJsonValue;
  /** Host that owns or is adopting the mirrored row. */
  readonly mirrorHostId?: string;
  readonly authoredDigest?: string;
  readonly mirrorBase?: LandingMirrorSave;
  readonly mirrorOutstanding?: LandingMirrorSave;
  readonly keepSubmittedContent?: true;
  /** Closed on this device only, never sent to a host; present only while set. */
  readonly closedOnThisDevice?: true;
  /** This window has edited content the owning host has not acknowledged. */
  readonly localContentEdit?: true;
  /** Identity of the current content edit, kept through a matching host ACK. */
  readonly localContentEditId?: string;
  /** A window edit saved under a new ID by delivery reconciliation. */
  readonly retainedEdit?: true;
  /** Source for rebuilding a setup log attachment on the receiving sandbox. */
  readonly sandboxSetupFixFile?: DesktopJsonValue;
  /**
   * A device-only draft (the task list's New task or New factory): its text
   * and marker, `{ content, intro }`, with `content` above null so every
   * reader that predates it drops the row.
   */
  readonly deviceOnly?: DesktopJsonValue;
  /** The offer that opened a setup draft; present only while set. */
  readonly sandboxSetupOrigin?: DesktopJsonValue;
  /** The new sandbox a setup draft was opened staged for; present only while set. */
  readonly sandboxSetupStage?: DesktopJsonValue;
}

/** The renderer's identity for one marked move of a source incarnation. */
export interface DesktopMarkedDraftMoveRequest {
  readonly attemptId: string;
  readonly recoveryDraftId: string;
  readonly ownershipEpoch: string | null;
  readonly clearRevision: number;
}

/** Source-only evidence from the row main handed over, never a saved field. */
export interface DesktopMarkedDraftMove {
  readonly attemptId: string;
  readonly witnessId: string;
  readonly deviceOnly: DesktopJsonValue;
  readonly selection: DesktopJsonValue | null;
  readonly runSettingsKey: string;
}

export interface DesktopMarkedDraftMoveCompletion {
  readonly witnessId: string;
  readonly draft: DesktopPerWindowLandingDraft;
  /** A missing pick stays default-derived under the independent key. */
  readonly runSelection: DesktopJsonValue | null;
}

export interface DesktopPerWindowSnapshot {
  readonly revision?: number;
  /** The last clear of local app state main applied to the landing drafts. */
  readonly landingClearRevision?: number;
  readonly landingDraftLineage?: LandingDraftLineage;
  readonly landingDraftLineageOnly?: boolean;
  readonly landingAccountChanged?: boolean;
  readonly landingAdmissionId?: number;
  readonly landingRoutePending?: boolean;
  readonly landingDraftOwnershipChange?: string;
  readonly landingDraftMove?: DesktopMarkedDraftMove;
  readonly pendingLandingDraftId?: string;
  /**
   * The drafts main let back after holding them while the import ledger
   * could not be read: a window that already shows its drafts adds these
   * and changes nothing else.
   */
  readonly landingDraftsRestored?: readonly string[];
  /** The sole restored draft continues this editor. Only present on a live handoff. */
  readonly landingSiblingSourceId?: string;
  readonly landingDraftsRestoredIfMissing?: boolean;
  /** Content the existing fallback must still have for a recovery upgrade. */
  readonly landingRecoveryUpgrades?: Readonly<
    Record<string, LandingRecoveryUpgrade>
  >;
  /** Draft IDs consumed by a confirmed Send. */
  readonly landingDraftsRemoved?: readonly string[];
  readonly epicTabs: readonly DesktopPerWindowEpicViewTab[];
  readonly activeTabId: string | null;
  readonly canvasByTabId: Readonly<Record<string, DesktopJsonValue>>;
  readonly landingDrafts: readonly DesktopPerWindowLandingDraft[];
  readonly activeLandingDraftId: string | null;
  readonly landingPlacements?: readonly DesktopJsonValue[];
  readonly tabStripLayout?: DesktopJsonValue | null;
  readonly activeRoute?: string | null;
}

export interface DesktopPerWindowStatePatch {
  readonly landingAdmissionId?: number;
  readonly epicTabs?: readonly DesktopPerWindowEpicViewTab[];
  readonly activeTabId?: string | null;
  readonly canvasByTabId?: Readonly<Record<string, DesktopJsonValue>>;
  readonly landingLineageEdits?: readonly LandingDraftLineageEdit[];
  readonly landingDraftEdits?: readonly LandingDraftProjectionEdit<DesktopPerWindowLandingDraft>[];
  readonly landingDrafts?: readonly DesktopPerWindowLandingDraft[];
  readonly activeLandingDraftId?: string | null;
  readonly tabStripLayout?: DesktopJsonValue | null;
  readonly activeRoute?: string | null;
}

export type DesktopAuthSessionStatus =
  | "signed-out"
  | "signing-in"
  | "signed-in"
  | "unverified";

export type DesktopLocalAuthSessionRestoreResult =
  | "restored"
  | "superseded"
  | "unavailable";

export interface DesktopProvisionalAvatar {
  readonly userName: string;
  readonly avatarUrl: string | null;
}

export interface DesktopLocalAuthSessionExpected {
  readonly userId: string;
  readonly token: string;
  /** Null withdraws the cached presentation. Omission contributes no evidence. */
  readonly provisionalAvatar?: DesktopProvisionalAvatar | null;
}

export interface DesktopAuthSessionProfile {
  readonly userId: string;
  readonly userName: string;
  readonly email: string;
  readonly provisionalAvatar?: DesktopProvisionalAvatar | null;
}

export interface DesktopAuthSessionSnapshot {
  readonly status: DesktopAuthSessionStatus;
  readonly token: string | null;
  readonly profile: DesktopAuthSessionProfile | null;
  /**
   * The credential session this snapshot commits, assigned by main when the
   * set begins. `0` is no committed credential. A retirement names the version
   * it captured, so a later session of the same account is a different one.
   */
  readonly credentialVersion: number;
}

/** One device-flow presentation owned by the window that started it. */
export interface DesktopAuthAttempt {
  readonly ownerWindowId: string | null;
  readonly attemptId: string;
}

export type DesktopAuthPresentation = DesktopAuthAttempt & {
  readonly kind: "signing-in" | "idle";
};

export interface DesktopCredentialEnd {
  readonly accountId: string;
  readonly token: string;
  readonly committedToken: string | null;
  readonly retired: boolean;
}

/** Main's committed session and the attempt showing when a window joins. */
export interface DesktopAuthProjection extends DesktopAuthSessionSnapshot {
  /**
   * Main's own verdict on the bearer: a signed-in session whose verification
   * was revoked stays signed-in with this false. Absent from a shell that
   * predates it, which counts as unverified.
   */
  readonly verified?: boolean;
  readonly credentialEnd?: DesktopCredentialEnd;
  readonly established?: boolean;
  readonly attempt?: DesktopAuthAttempt | null;
}

/** Local buckets to remove after main retires a credential. */
export interface DesktopAccountRetirement {
  readonly accountId: string;
  readonly legacyEmail: string | null;
}

/**
 * Why main refused to adopt a renderer-pushed auth session. Every value is a
 * statement about the TOKEN, never about who sent it, so it is safe to log
 * and safe to show. See `electron-main/auth/bearer-verifier.ts`.
 */
export type DesktopAuthSessionRefusalReason =
  | "malformed-token"
  | "unsupported-algorithm"
  | "unknown-signing-key"
  | "key-source-unavailable"
  | "bad-signature"
  | "expired"
  | "issuer-mismatch"
  | "audience-mismatch"
  | "subject-mismatch";

export type DesktopAuthSessionSetResult =
  | { readonly outcome: "accepted"; readonly credentialVersion: number }
  | { readonly outcome: "superseded" }
  | {
      readonly outcome: "refused";
      readonly reason: DesktopAuthSessionRefusalReason;
    };

export type DesktopOpenEpicInNewWindowResult =
  | { readonly result: "focused"; readonly windowId: string }
  | { readonly result: "moved"; readonly windowId: string }
  | { readonly result: "queued-discard"; readonly windowId: string };

/**
 * A not-found reply can follow a committed transfer if the initiating
 * document or admission expired. It cannot establish source ownership.
 */
export type DesktopOpenDraftInNewWindowResult =
  | {
      readonly result: "moved";
      readonly windowId: string;
      readonly landingDraftMove?: DesktopMarkedDraftMove;
    }
  | {
      /** Rollback assigns a fresh epoch. A closing destination returns the moved epoch. */
      readonly result: "rolled-back" | "returned";
      readonly windowId: string;
      readonly landingDraftMove: DesktopMarkedDraftMove;
      readonly ownershipEpoch: string;
    }
  | {
      readonly result: "not-found";
      readonly windowId: string;
      /** Only a positive refusal before transfer, scoped to this request. */
      readonly notTransferredAttemptId?: string;
    };

export type DesktopMenuCommandId =
  | "app.openSettings"
  | "app.signIn"
  | "app.signOut"
  | "app.checkForUpdates"
  | "app.openLogs"
  | "app.about"
  | "app.aboutDetails"
  | "app.reportIssue"
  | "app.whatsNew"
  | "app.quit"
  | "host.restart"
  | "host.installUpdate"
  | "epic.newWindow"
  | "epic.openInNewWindow"
  | "epic.closeTab"
  | "window.closeWindow"
  | "view.findInPage"
  | "view.reload"
  | "view.forceReload"
  | "view.cancelReload"
  | "view.findNext"
  | "view.findPrevious";

export interface DesktopMenuCommandPayload {
  readonly reloadRequestId?: string;
  readonly command: DesktopMenuCommandId;
  readonly windowId: string;
}

export type DesktopTopLevelMenuId =
  | "file"
  | "edit"
  | "view"
  | "window"
  | "help";

export interface DesktopZoomBridge {
  readonly ladder: readonly number[];
  get(): Promise<number>;
  set(percent: number): Promise<number>;
  stepIn(): Promise<number>;
  stepOut(): Promise<number>;
  reset(): Promise<number>;
  onChange(handler: (percent: number) => void): { dispose: () => void };
}

/**
 * The macOS trackpad scroll stream from the shell's NSEvent monitor: phase and
 * deltas in one ordered sequence. Absent everywhere else (Windows, Linux,
 * browser, mobile), which is how the history swipe knows it has no lift
 * signal and stays off.
 */
export type DesktopTrackpadScrollKind =
  | "began"
  | "changed"
  | "ended"
  | "cancelled"
  | "momentum-began"
  | "momentum-changed"
  | "momentum-ended"
  | "momentum-cancelled";

export interface DesktopTrackpadScrollEvent {
  readonly kind: DesktopTrackpadScrollKind;
  /** `NSEvent.scrollingDeltaX` in pixels: positive reveals content to the left. */
  readonly scrollingDeltaX: number;
  /** `NSEvent.scrollingDeltaY` in pixels: positive reveals content above. */
  readonly scrollingDeltaY: number;
  /** Seconds, exact to the input event. */
  readonly timestamp: number;
  readonly modified: boolean;
}

export interface DesktopTrackpadScrollPhaseBridge {
  onEvent(handler: (event: DesktopTrackpadScrollEvent) => void): {
    dispose: () => void;
  };
}

// Field-for-field match with main's `SupportLogTarget`
// (`ipc-contracts/window-types.ts`). `browserTelemetry`/`browserTrace` name
// the two browser diagnostic files - absence of the trace file is the
// normal production state, so callers must go through the
// existence-filtered `DesktopSupportSnapshot.logs` manifest rather than
// assuming a browser target always resolves to a real file.
export type DesktopSupportLogTarget =
  | "desktop"
  | "host"
  | "browserTelemetry"
  | "browserTrace";

export type DesktopSupportLinkId =
  | "website"
  | "documentation"
  | "release-notes"
  | "discord"
  | "support";

export interface DesktopSupportLinkDescriptor {
  readonly id: DesktopSupportLinkId;
  readonly label: string;
  readonly url: string;
}

export interface DesktopSupportLogDescriptor {
  readonly target: DesktopSupportLogTarget;
  readonly label: string;
  readonly path: string;
}

export interface DesktopSupportSnapshot {
  readonly appName: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly user: {
    readonly status: DesktopAuthSessionStatus;
    readonly userName: string | null;
    readonly email: string | null;
  };
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
  readonly host: {
    readonly status: "ready" | "starting";
    readonly version: string | null;
    readonly pid: number | null;
    readonly hostId: string | null;
  };
  readonly logs: readonly DesktopSupportLogDescriptor[];
  readonly links: readonly DesktopSupportLinkDescriptor[];
  readonly supportEmail: string;
  readonly privateDeliveryAvailable: boolean;
}

export interface DesktopSupportRevealLogResult {
  readonly target: DesktopSupportLogTarget;
  readonly path: string;
}

export interface DesktopSupportLogTailResult {
  readonly target: DesktopSupportLogTarget;
  readonly path: string;
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

export interface DesktopSupportFreezeEvidenceInput {
  readonly draftId: number;
  /**
   * Client-side defect fingerprint when known at report-open. Non-null
   * records an install-local sighting for "Nth time on this install".
   */
  readonly fingerprint: string | null;
}

export interface DesktopSupportFreezeEvidenceResult {
  readonly reportId: string;
  readonly contactEmail: string | null;
}

/**
 * Install-local occurrence of a fingerprint. Copy must say "on this install".
 */
export interface DesktopFingerprintOccurrence {
  readonly firstSeen: number;
  readonly lastSeen: number;
  readonly count: number;
}

export interface DesktopSupportReadFrozenLogTailInput {
  readonly draftId: number;
  readonly target: DesktopSupportLogTarget;
}

// The four types below match main's `SupportOtherHostLogInput`,
// `SupportFreezeOtherHostLogsInput`, `SupportFrozenOtherHostLog` and
// `SupportFreezeOtherHostLogsResult` (`ipc-contracts/window-types.ts`) field
// for field. Not protocol; edit both.
export interface DesktopSupportOtherHostLogInput {
  readonly hostId: string;
  readonly version: string | null;
  /** Null when the computer did not answer the read. */
  readonly lines: readonly string[] | null;
}

export interface DesktopSupportFreezeOtherHostLogsInput {
  readonly draftId: number;
  readonly reportId: string;
  readonly logs: readonly DesktopSupportOtherHostLogInput[];
}

export interface DesktopSupportFrozenOtherHostLog {
  readonly hostId: string;
  /** Null when the computer did not answer the read. */
  readonly lines: readonly string[] | null;
}

export interface DesktopSupportFreezeOtherHostLogsResult {
  readonly logs: readonly DesktopSupportFrozenOtherHostLog[];
}

export interface DesktopSupportSaveDiagnosticBundleResult {
  readonly path: string;
}

/**
 * Field-for-field match with `SupportBugReportDraftFields`
 * (`ipc-contracts/window-types.ts`). Keys match the GitHub issue form's field
 * ids verbatim so `buildGitHubIssueUrl` (`@traycer-clients/shared/support/
 * issue-reporter`) can assemble `URLSearchParams` straight from this object.
 */
export interface DesktopSupportBugReportDraftFields {
  readonly "what-happened": string;
  readonly version: string;
  readonly os: string;
  readonly component: string;
  readonly repro: string;
}

/** Field-for-field match with `SupportFeatureRequestDraftFields`. */
export interface DesktopSupportFeatureRequestDraftFields {
  readonly problem: string;
  readonly proposal: string;
  readonly alternatives: string;
  readonly component: string;
}

/** Field-for-field match with `SupportGeneralDraftFields`. */
export interface DesktopSupportGeneralDraftFields {
  readonly details: string;
}

/**
 * Result of `support.buildPublicDraft`: the single main-process producer of
 * all public text, always behind the deep scrubber. Field-for-field match
 * with `SupportBuildPublicDraftResult` - a discriminated union
 * since bug/idea/other route to GitHub issue forms with different field ids.
 */
export type DesktopSupportBuildPublicDraftResult =
  | {
      readonly template: "bug_report.yml";
      readonly title: string;
      readonly fields: DesktopSupportBugReportDraftFields;
      readonly truncated: boolean;
    }
  | {
      readonly template: "feature_request.yml";
      readonly title: string;
      readonly fields: DesktopSupportFeatureRequestDraftFields;
      readonly truncated: boolean;
    }
  | {
      readonly template: "general.yml";
      readonly title: string;
      readonly fields: DesktopSupportGeneralDraftFields;
      readonly truncated: boolean;
    };

/**
 * Field-for-field match with `PrivateErrorCause`
 * (`@/lib/report-issue-draft-context`).
 */
export interface DesktopPrivateDiagnosticsCause {
  readonly type: string;
  readonly message: string;
  readonly stack: string | null;
  readonly componentStack: string | null;
  readonly errorCode: string | null;
  readonly sourceAction: string | null;
  readonly timestamp: number;
  readonly hostTimestamp: number | null;
  readonly turnId: string | null;
}

/**
 * Mirrors `CapturedField<T>` (`@/lib/support-context-registry`):
 * `known` is fresh, `stale` is a prior value no longer confirmed live,
 * `unavailable` means never observed this session.
 */
export type DesktopCapturedField<T> =
  | { readonly status: "known"; readonly value: T }
  | { readonly status: "stale"; readonly value: T }
  | { readonly status: "unavailable" };

/**
 * Field-for-field match with `SupportContextSnapshot`
 * (`@/lib/support-context-registry`). `hostId` here is the app-wide effective
 * host; `tabHostId` is the host the active chat tab is bound to. Neither is
 * necessarily the "local host" Electron main attaches logs from.
 */
export interface DesktopContextRegistrySnapshot {
  readonly routeTemplate: DesktopCapturedField<string>;
  readonly hostId: DesktopCapturedField<string>;
  readonly tabHostId: DesktopCapturedField<string>;
  readonly epicId: DesktopCapturedField<string>;
  readonly tabId: DesktopCapturedField<string>;
  readonly artifactId: DesktopCapturedField<string>;
  readonly chatId: DesktopCapturedField<string>;
  readonly agentId: DesktopCapturedField<string>;
  readonly harnessId: DesktopCapturedField<string>;
  readonly model: DesktopCapturedField<string>;
  readonly profileId: DesktopCapturedField<string | null>;
  readonly providerSelectionClass: DesktopCapturedField<
    "bundled" | "path" | "custom"
  >;
  readonly providerVersion: DesktopCapturedField<string | null>;
}

/**
 * Wire mirror of `SerializedReportIssuePrivateDiagnostics`
 * (`serializeReportIssuePrivateDiagnostics` in
 * `@/lib/report-issue-draft-context`) - same six keys, always all present:
 * `registry` is never itself absent, `correlationId` is always a fresh id,
 * `environment` is the renderer's own closed section, which Electron main
 * parses record by record.
 */
export interface DesktopPrivateDiagnostics {
  readonly cause: DesktopPrivateDiagnosticsCause | null;
  readonly registry: DesktopContextRegistrySnapshot;
  readonly fingerprint: string | null;
  /**
   * Normalized stack frame family, for maintainer-side sub-clustering ONLY -
   * deliberately NOT part of `fingerprint`'s identity.
   */
  readonly stackFamily: string | null;
  readonly correlationId: string;
  readonly environment: DesktopCapturedField<SupportEnvironmentSection>;
}

export interface DesktopMenuBridge {
  requestWindowReload?(ignoreCache: boolean): Promise<void>;
  setWindowReloadDialogAvailable?(available: boolean): void;
  onWindowReloadCommand?(
    handler: (payload: DesktopMenuCommandPayload) => void,
  ): {
    dispose(): void;
  };
  respondToWindowReload?(
    requestId: string,
    decision: "confirm" | "cancel",
  ): Promise<void>;
  onCommand(handler: (payload: DesktopMenuCommandPayload) => void): {
    dispose(): void;
  };
}

export interface DesktopMenuEntry {
  readonly id: string;
  readonly type: "normal" | "separator" | "checkbox" | "radio" | "submenu";
  readonly label: string;
  readonly enabled: boolean;
  readonly checked: boolean;
  readonly accelerator: string | null;
  readonly children: readonly DesktopMenuEntry[];
}

export interface DesktopMenuSection {
  readonly id: DesktopTopLevelMenuId;
  readonly label: string;
  readonly items: readonly DesktopMenuEntry[];
}

export interface DesktopMenuSnapshot {
  readonly revision: number;
  readonly menus: readonly DesktopMenuSection[];
}

export interface DesktopMenuPopupBridge {
  onChange(handler: () => void): { dispose(): void };
  getSnapshot(): Promise<DesktopMenuSnapshot>;
  executeItem(
    revision: number,
    itemId: string,
    modality: "mouse" | "keyboard",
  ): Promise<void>;
  reportMenuSession?: (
    phase: "open" | "close",
    modality: "mouse" | "keyboard",
  ) => void;

  openTopLevel(
    menuId: DesktopTopLevelMenuId,
    anchorX: number,
    anchorY: number,
  ): Promise<void>;
}

export type DesktopAppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "error"
  | "up-to-date"
  | "unavailable";

export type DesktopAppUpdateCheckIntent = "automatic" | "manual";

// Linux deb/rpm only: shown when a privileged install can't be applied for
// the user automatically (WSL, or an install the package manager doesn't own
// at the path we're running from) and the renderer needs actual steps to
// follow, not just a tooltip label. `command` is the exact shell command to
// run against the file already downloaded to `installerPath`-equivalent
// storage; null only if guidance is somehow requested before a download
// completed.
export interface DesktopAppUpdateGuidance {
  readonly summary: string;
  readonly steps: readonly string[];
  readonly command: string | null;
  readonly releaseUrl: string;
}

export interface DesktopAppUpdateSnapshot {
  readonly sequence: number;
  readonly status: DesktopAppUpdateStatus;
  readonly currentVersion: string;
  readonly allowPrerelease: boolean;
  readonly latestVersion: string | null;
  /**
   * The client-compatibility EPOCH the resolved candidate declares, stamped
   * into the updater feed alongside its version. Same lifecycle as
   * {@link latestVersion}: set when a candidate is found, carried through
   * downloading and ready, cleared when there is no candidate.
   *
   * `null` means "this candidate declares no epoch we could read", and that is
   * NOT the same as "epoch 1". A feed published before stamping existed, a
   * feed that failed to parse, a candidate resolved by electron-updater's
   * deep-validation fallback rather than the one the release gate proved - all
   * arrive here as `null`, and all of them are cases where offering the update
   * as a remedy for a compatibility rejection would restart the app straight
   * back into the same rejection.
   *
   * So every consumer must treat `null` as INSUFFICIENT. The mapping of "no
   * declared epoch" to the legacy generation is honest only for a client the
   * host observed on the wire; here it would be a guess about a build nobody
   * has run.
   */
  readonly latestCompatibilityEpoch: number | null;
  // Whole-percent download progress (0-100) while `status` is "downloading";
  // null in every other state (including before a user-initiated download).
  readonly downloadProgress: number | null;
  // Non-null when updates can't be installed from the current location (macOS
  // app running outside /Applications). Carries the user-facing reason; the
  // renderer disables the download affordance and shows it as a tooltip.
  readonly installBlockedReason: string | null;
  // Non-null when a Linux deb/rpm install needs a manual step to finish
  // (see `DesktopAppUpdateGuidance`). Unlike `installBlockedReason`, the
  // renderer keeps the download/restart affordance clickable and opens a
  // dialog with the steps instead of disabling it - the update can still be
  // applied, just not fully automatically.
  readonly installGuidance: DesktopAppUpdateGuidance | null;
  // True from the moment the main process hands off to `quitAndInstall` until
  // the install either ends the process or fails back to "error". The quit is
  // not instant, so this is what every restart affordance reads to go pending -
  // it's broadcast, so a second window can't fire a duplicate install either.
  readonly installInFlight: boolean;
  readonly errorMessage: string | null;
  readonly lastCheckedAt: string | null;
  readonly lastCheckIntent: DesktopAppUpdateCheckIntent | null;
}

/**
 * Outcome of a channel-preference mutation.
 *
 *   - `changed`   - persisted durably; the new channel is live.
 *   - `unchanged` - the requested channel was already selected.
 *   - `refused-update-pending` - a download is in flight, or a staged artifact
 *     could not be discarded on this platform. On macOS this is a STANDING
 *     outcome, not a transient one: a natively staged update cannot be
 *     withdrawn, so RC opt-in stays refused until it has applied and the app has
 *     relaunched. The recovery surface must sequence that rather than retry.
 *
 * Mirrored from `desktop/src/ipc-contracts/app-update-types.ts`.
 */
export type DesktopAppUpdateChannelChangeOutcome =
  | "changed"
  | "unchanged"
  | "refused-update-pending";

export interface DesktopAppUpdateChannelChange {
  readonly outcome: DesktopAppUpdateChannelChangeOutcome;
  readonly snapshot: DesktopAppUpdateSnapshot;
}

/**
 * Where a compatibility-rejected app should send the user, decided in the main
 * process because the platform, the staged-artifact state, and the RC feed all
 * live there.
 *
 *   - `update-available`        the selected feed already holds a build that
 *                               clears the floor; the ordinary affordances
 *                               apply and no channel change is offered.
 *   - `enable-rc`               stable cannot help, the rejecting host is on the
 *                               RC line, and a bounded read-only probe found a
 *                               sufficient RC build.
 *   - `restart-to-clear-staged` macOS with an insufficient update natively
 *                               staged. It applies at the next quit whatever the
 *                               user does; recovery re-evaluates after that hop.
 *   - `manual`                  everything else, including the corner where the
 *                               only sufficient build is a stable release the
 *                               updater cannot resolve.
 *
 * Mirrored from `desktop/src/ipc-contracts/app-update-types.ts`.
 */
export type DesktopCompatRecoveryRoute =
  | "update-available"
  | "enable-rc"
  | "restart-to-clear-staged"
  | "manual";

export interface DesktopCompatRecoveryPlan {
  readonly route: DesktopCompatRecoveryRoute;
  /** The RC build the probe found, on the `enable-rc` route only. */
  readonly rcCandidateVersion: string | null;
  /**
   * The insufficient artifact still staged for install, on the
   * `restart-to-clear-staged` route only - the build that WILL apply at the
   * next quit whatever the user does.
   */
  readonly stagedVersion: string | null;
  // No snapshot: the discard a plan may perform is published through the
  // ordinary change event the renderer already subscribes to. Mirrored from
  // `desktop/src/ipc-contracts/app-update-types.ts`.
}

export interface DesktopAppUpdatesBridge {
  getSnapshot(): Promise<DesktopAppUpdateSnapshot>;
  checkForUpdates(
    intent: DesktopAppUpdateCheckIntent,
  ): Promise<DesktopAppUpdateSnapshot>;
  setAllowPrerelease(
    allowPrerelease: boolean,
  ): Promise<DesktopAppUpdateChannelChange>;
  downloadUpdate(): Promise<DesktopAppUpdateSnapshot>;
  installUpdate(): Promise<DesktopAppUpdateSnapshot>;
  /**
   * Asks main where recovery from an epoch rejection should send this user.
   *
   * `hostAllowsRcRecovery` is the CALLER's interpretation of the rejection's
   * `hostReleaseChannel`, via `hostReleaseChannelAllowsRcRecovery` in the
   * protocol package - main is told the verdict, never the channel string, so
   * there is exactly one place that decides whether an unknown future line
   * authorizes an RC hop.
   */
  resolveCompatRecovery(request: {
    readonly minimumEpoch: number;
    readonly hostAllowsRcRecovery: boolean;
  }): Promise<DesktopCompatRecoveryPlan>;
  onChange(handler: (snapshot: DesktopAppUpdateSnapshot) => void): {
    dispose(): void;
  };
}

/**
 * Wire snapshot pushed on `globalShortcutsChange` and returned by
 * `getSnapshot`. `sequence` guards against an out-of-order frame overwriting
 * a newer one in the renderer's store, the same monotonic pattern
 * `DesktopAppUpdateSnapshot` uses.
 */
export interface DesktopGlobalShortcutsSnapshot {
  readonly sequence: number;
  readonly statuses: Readonly<Record<GlobalShortcutId, GlobalShortcutStatus>>;
}

export interface DesktopGlobalShortcutsBridge {
  getSnapshot(): Promise<DesktopGlobalShortcutsSnapshot>;
  set(
    id: GlobalShortcutId,
    intent: GlobalShortcutIntent,
  ): Promise<GlobalShortcutStatus>;
  onChange(handler: (snapshot: DesktopGlobalShortcutsSnapshot) => void): {
    dispose(): void;
  };
}

export interface DesktopHostControllerStatusBridge {
  onChange(handler: (status: HostControllerStatus) => void): {
    dispose(): void;
  };
}

// "bug" routes to bug_report.yml, "idea" to feature_request.yml,
// and "other" to general.yml.
export type DesktopReportType = "bug" | "idea" | "other";

export type DesktopReportFrequency =
  | "once"
  | "sometimes"
  | "every_time"
  | "not_sure";

/**
 * Field-for-field match with `SupportImageAttachmentInput`
 * (`ipc-contracts/window-types.ts`). Bytes cross IPC as a raw `ArrayBuffer`,
 * never base64.
 */
export interface DesktopImageAttachmentInput {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: ArrayBuffer;
}

// What (if anything) actually reached the private channel for this draft, as
// known by the renderer at the moment it asks main to build a public draft.
// "none" covers both "never attempted" (no-DSN) and a definite `failed`
// result - neither left anything on the Sentry side to reference.
export type DesktopPrivateOutcome = "delivered" | "unconfirmed" | "none";

export interface DesktopReportIssueForm {
  readonly draftId: number;
  readonly type: DesktopReportType;
  // The single required question ("What were you trying to do?").
  readonly intent: string;
  // Null when unselected or hidden. Only errors with a completed
  // occurrence check and no known repeat offer frequency choices.
  readonly frequency: DesktopReportFrequency | null;
  // Only non-null when the user actively changed the pre-filled
  // "Where did this happen?" selector away from its default.
  readonly location: string | null;
  // Retained for older clients. Signed-in email always accompanies private reports.
  readonly allowContact: boolean;
  // Consent panel's two log toggles (default on): withholds the tail from
  // the private submission / diagnostic bundle when false.
  readonly includeDesktopLog: boolean;
  readonly includeHostLog: boolean;
  // One toggle covers both browser diagnostic files,
  // `browser-telemetry.jsonl` and `browser-trace.jsonl`. Default on, same
  // shape as `includeDesktopLog`/`includeHostLog` - withholds both frozen
  // tails when false. Field-for-field match with main's
  // `SupportSubmitReportRequest.includeBrowserDiagnostics`.
  readonly includeBrowserDiagnostics: boolean;
  // Consent panel's "Other computers' log tails" row. Field-for-field match
  // with main's `SupportSubmitReportRequest.includeOtherHostLogs`.
  readonly includeOtherHostLogs: boolean;
  // Consent panel's diagnostics toggle: gates layer-0/process-metrics/
  // version-platform-host tags+contexts on both the Sentry event and the
  // bundle's environment block. Never gates the report's own identity
  // (reportId/fingerprint/correlationId).
  readonly includeDiagnostics: boolean;
  // Up to 3 screenshots, always present and empty when none are attached.
  readonly images: readonly DesktopImageAttachmentInput[];
  // `buildPublicDraft`-only (ignored by submit/bundle). The user's as-typed
  // preview-title edit, re-scrubbed and re-fit through the same budget
  // pipeline as a derived title on every "Open GitHub draft" re-invocation;
  // null on the initial preview fetch.
  readonly overrideTitle: string | null;
  // `buildPublicDraft`-only (ignored by submit/bundle).
  readonly privateOutcome: DesktopPrivateOutcome;
  readonly privateDiagnostics?: DesktopPrivateDiagnostics;
}

// Five states, not a nullable id: "no DSN" and "flush timed out" used to
// collapse onto the same `reportId: null`, which claimed failure for reports
// that may have arrived. `failed` is reserved for definite non-delivery;
// `unconfirmed` never claims failure and never claims delivery.
//
// `queued` means the desktop's offline transport is holding the envelope and
// will replay it on its own - so the dialog says that and offers NO resend
// (the report id is reused, so a resend would collapse at ingest against the
// replay). `rate-limited` is the one failure with a remedy: `retryAfterSeconds`
// is when to try again, or `null` when nothing said when.
//
// MIRRORED BY HAND from `clients/desktop/src/ipc-contracts/window-types.ts`
// (`SupportSubmitReportResult`). Not protocol; edit both.
export type DesktopSubmitReportResult =
  | { readonly status: "delivered"; readonly reportId: string }
  | { readonly status: "queued"; readonly reportId: string }
  | { readonly status: "unconfirmed"; readonly reportId: string }
  | { readonly status: "unavailable" }
  | { readonly status: "failed"; readonly reason: "error" }
  | {
      readonly status: "failed";
      readonly reason: "rate-limited";
      readonly retryAfterSeconds: number | null;
    };

export interface DesktopSupportBridge {
  getSnapshot(): Promise<DesktopSupportSnapshot>;
  revealLog(
    target: DesktopSupportLogTarget,
  ): Promise<DesktopSupportRevealLogResult>;
  submitReport(
    form: DesktopReportIssueForm,
  ): Promise<DesktopSubmitReportResult>;
  tailLog(input: {
    readonly target: DesktopSupportLogTarget;
    readonly tailLines: number;
  }): Promise<DesktopSupportLogTailResult>;
  freezeEvidence(
    input: DesktopSupportFreezeEvidenceInput,
  ): Promise<DesktopSupportFreezeEvidenceResult>;
  discardFrozenEvidence(draftId: number): Promise<void>;
  readFrozenLogTail(
    input: DesktopSupportReadFrozenLogTailInput,
  ): Promise<DesktopSupportLogTailResult>;
  freezeOtherHostLogs(
    input: DesktopSupportFreezeOtherHostLogsInput,
  ): Promise<DesktopSupportFreezeOtherHostLogsResult>;
  saveDiagnosticBundle(
    form: DesktopReportIssueForm,
  ): Promise<DesktopSupportSaveDiagnosticBundleResult>;
  getFingerprintOccurrence(
    fingerprint: string,
  ): Promise<DesktopFingerprintOccurrence | null>;
  buildPublicDraft(
    form: DesktopReportIssueForm,
  ): Promise<DesktopSupportBuildPublicDraftResult>;
}

export interface DesktopPowerBridge {
  setSleepBlocked(blocked: boolean): Promise<void>;
}

export interface DesktopWindowsBridge {
  readonly windowId: string;
  list(): Promise<readonly DesktopWindowSummary[]>;
  onChange(handler: (windows: readonly DesktopWindowSummary[]) => void): {
    dispose(): void;
  };
  requestNew(initialRoute: string | null): Promise<void>;
  requestFocus(windowId: string): Promise<void>;
  requestClose(windowId: string): Promise<void>;
  requestOpenEpicInNewWindow(
    epicId: string,
    title: string,
    tabId: string,
  ): Promise<DesktopOpenEpicInNewWindowResult>;
  /**
   * Optional + capability-probed, like `perWindowState.clear`: an older
   * preload (built before draft moves existed) has no such method, and
   * requiring it in `isDesktopWindowsBridge` would fail the WHOLE bridge on a
   * renderer/preload version skew. Probe `typeof === "function"` at the call
   * site (`use-draft-open-in-new-window`).
   */
  requestOpenDraftInNewWindow?(
    draftId: string,
    admissionId: number | undefined,
    marked: DesktopMarkedDraftMoveRequest | undefined,
  ): Promise<DesktopOpenDraftInNewWindowResult>;
  finishMarkedDraftMove?(
    attemptId: string,
    completion: DesktopMarkedDraftMoveCompletion | null,
  ): Promise<boolean>;
  ownership: {
    /** `null` when the window is not bound to the account it asks under. */
    snapshot(
      admission: number | undefined,
    ): Promise<readonly DesktopOwnershipEntry[] | null>;
    claim(
      tabId: string,
      epicId: string,
      admission: number | undefined,
    ): Promise<DesktopOwnershipClaimResult>;
    /** An older desktop answers nothing: the release counts as done. */
    release(
      tabId: string,
      admission: number | undefined,
    ): Promise<DesktopOwnershipReleaseResult | void>;
    onChange(handler: (entries: readonly DesktopOwnershipEntry[]) => void): {
      dispose(): void;
    };
  };
  /**
   * Which Epics each window currently SHOWS - renderer parking's cross-window
   * answer. Each window reports its own roll-up and main
   * fans the whole per-window map back so a window can ask about the others.
   *
   * Optional + capability-probed, like `perWindowState.clear`: a preload built
   * before this channel existed has no `epicVisibility`, and requiring it in
   * `isDesktopWindowsBridge` would fail the WHOLE bridge on a renderer/preload
   * skew - costing canvas persistence to fix a parking heuristic. Absent, the
   * decider degrades to this window's own panes, which is exactly the browser
   * behaviour (where there is no second window) and the pre-channel desktop
   * behaviour. Probed at the install site
   * (`lib/epics/cross-window-epic-visibility.ts`).
   */
  epicVisibility?: {
    snapshot(): Promise<readonly DesktopEpicVisibilityEntry[]>;
    report(epicIds: readonly string[]): Promise<void>;
    onChange(
      handler: (entries: readonly DesktopEpicVisibilityEntry[]) => void,
    ): {
      dispose(): void;
    };
  };
  /**
   * Main's shown/not-minimised signal, AND-ed with Page Visibility, which
   * stays visible through minimise and hide while a WebRTC video plane keeps
   * background throttling off (see `backgroundRendering`). Optional for older
   * preloads.
   */
  windowVisibility?: {
    snapshot(): Promise<boolean>;
    onChange(handler: (onScreen: boolean) => void): {
      dispose(): void;
    };
  };
  /**
   * Turns background throttling off for THIS window while a browser tile's
   * WebRTC video plane needs its timers and `requestVideoFrameCallback` to
   * keep running unseen, and back on afterwards. Each document re-asserts its
   * demand at install, and main also restores throttling once a main-frame
   * navigation commits or the renderer process is gone, so a reload never
   * inherits a stale demand.
   *
   * Optional + capability-probed: a preload built before this channel has no
   * `backgroundRendering`, and its main never throttles a GUI window at all,
   * so there is nothing to ask for. Installed by
   * `lib/browser-view/tiles/desktop-background-rendering.ts`.
   */
  backgroundRendering?: {
    setRequired(required: boolean): Promise<void>;
  };
  perWindowState: {
    get(): Promise<DesktopPerWindowSnapshot>;
    capabilities?(): Promise<DesktopPerWindowStateCapabilities>;
    update(
      patch: DesktopPerWindowStatePatch,
    ): Promise<DesktopPerWindowStateUpdateAcknowledgement | void>;
    project?(
      patch: DesktopPerWindowStatePatch,
    ): Promise<DesktopPerWindowStateUpdateAcknowledgement | void>;
    requestWrite?(): Promise<void>;
    // Optional + capability-probed: a desktop shell built before the per-window
    // `clear` RPC was added has no `clear`. Keeping it optional lets the wipe
    // site probe `typeof clear === "function"` and degrade gracefully without
    // forcing an older preload to fail the `isDesktopWindowsBridge` guard.
    clear?(): Promise<void>;
    onChange(handler: (snapshot: DesktopPerWindowSnapshot) => void): {
      dispose(): void;
    };
  };
  authSession: {
    get(): Promise<DesktopAuthProjection>;
    /** Absent on older shells; only main's stored pair can establish local identity. */
    restoreLocal?(
      expected: DesktopLocalAuthSessionExpected,
    ): Promise<DesktopLocalAuthSessionRestoreResult>;
    set(
      snapshot: DesktopAuthSessionSnapshot,
    ): Promise<DesktopAuthSessionSetResult>;
    /**
     * Withdraws main's verification of the session it holds - the renderer's
     * TERMINAL verdict loss. Local restoration preserves an existing signed-in
     * session, so it cannot carry that loss. Optional +
     * capability-probed like `perWindowState.clear`: a desktop shell built
     * before the channel existed has no `revoke`, and the bridge degrades to
     * the pre-channel behaviour (main keeps its verification until the
     * bearer expires) rather than failing the `isDesktopWindowsBridge` guard.
     * Names the rejected bearer: main applies it only while that is still
     * the session it holds, so a revoke racing a sibling window's fresh
     * sign-in cannot strip the new session. `revocation` is passed on to the
     * other windows (`onVerificationRevoked`).
     */
    revoke?(
      rejectedToken: string,
      revocation: "user-epoch" | null,
    ): Promise<void>;
    onChange(handler: (snapshot: DesktopAuthSessionSnapshot) => void): {
      dispose(): void;
    };
    /**
     * The verdict-loss edge fanned to EVERY window, including the one that
     * raised it.
     *
     * `onChange` structurally cannot deliver this: main answers a revoke by
     * dropping its own verification and republishing the SAME snapshot, which
     * every window's latch discards as an echo - so a sibling never learned
     * its bearer had been refused and kept spending it on cloud work until it
     * revalidated on its own schedule.
     *
     * Optional and capability-probed for the same reason as `revoke`: a
     * desktop shell built before the channel existed does not have it, and
     * the bridge degrades to the pre-channel behaviour rather than failing
     * the `isDesktopWindowsBridge` guard. Carries the rejected bearer so each
     * window fences the demotion to the session it actually holds, and the
     * revocation scope so a "sign out everywhere" reaches every window as one.
     * A shell built before the scope existed passes no second argument, which
     * reads as no revocation.
     */
    onVerificationRevoked?(
      handler: (rejectedToken: string, revocation: "user-epoch" | null) => void,
    ): {
      dispose(): void;
    };
    onPresentation?(handler: (presentation: DesktopAuthPresentation) => void): {
      dispose(): void;
    };
    /**
     * Named retirement fan-out. The payload is the account id. Optional for
     * the same reason as `onVerificationRevoked`.
     */
    onAccountRetired?(
      handler: (retirement: DesktopAccountRetirement) => void,
    ): {
      dispose(): void;
    };
  };
}
