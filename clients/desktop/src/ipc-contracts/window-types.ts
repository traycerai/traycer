import type {
  LandingDraftProjectionEdit,
  LandingMirrorSave,
  LandingRecoveryUpgrade,
} from "@traycer-clients/shared/landing-draft-projection";
import type {
  LandingDraftLineage,
  LandingDraftLineageEdit,
} from "@traycer-clients/shared/landing-draft-lineage";
/**
 * Plain-data mirrors for desktop-only multi-window bridges. These types are
 * intentionally kept out of the shared `IRunnerHost` contract; desktop
 * renderers feature-detect `window.runnerHost.windows` before using them.
 */

import type { Layer0UnavailableCause } from "@traycer/protocol/host/lifecycle/layer0-frame";
import type { HostEnsureFailure } from "@traycer-clients/shared/platform/runner-host";

// One current edit and seven earlier projections of the same retired draft.
export const MAX_EARLIER_KEPT_EDITS = 7;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface WindowSummary {
  readonly windowId: string;
  readonly title: string;
  readonly isFocused: boolean;
  readonly isVisible: boolean;
}

export interface OwnershipEntry {
  readonly tabId: string;
  readonly epicId: string;
  readonly windowId: string;
}

export type OwnershipClaimResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly currentOwner: string }
  | { readonly ok: false; readonly unadmitted: true };

export type OwnershipReleaseResult = { readonly released: boolean };

/**
 * Which Epics one window currently has a VISIBLE pane of - the cross-window
 * half of renderer parking (plan C, decision C6).
 *
 * Deliberately not `OwnershipEntry`, which answers a different question.
 * Ownership is per TAB and says which window may serve an Epic at all; it
 * counts a hidden tab exactly like a shown one, so reading it as visibility
 * would disable parking for every multi-window case. This says only "a pane of
 * this Epic is on screen in that window right now", which is the fact the park
 * window measures.
 *
 * Live state, never persisted: a stale entry restored from a previous run
 * would suppress parking for an Epic no window is showing.
 */
export interface EpicVisibilityEntry {
  readonly windowId: string;
  readonly epicIds: readonly string[];
}

export interface PerWindowEpicViewTab {
  readonly id: string;
  readonly epicId: string;
  readonly name: string;
  /**
   * Persisted presentation mode for a tab. Older snapshots intentionally omit
   * this and the renderer restores them as the normal Epic surface.
   */
  readonly surfaceMode?:
    | { readonly kind: "epic" }
    | { readonly kind: "phase-migration"; readonly phaseId: string };
}

export type PerWindowStateFeature = "tab-strip-layout-v2" | "active-route-v1";

/** Main-owned feature declaration. Never infer support from bridge presence. */
export interface PerWindowStateCapabilities {
  readonly schemaVersion: number;
  readonly features: readonly PerWindowStateFeature[];
}

/** Returned only by a main process that durably accepted the patch. */
export interface PerWindowStateUpdateAcknowledgement {
  readonly capabilities: PerWindowStateCapabilities;
  readonly revision: number;
  readonly landingRejected?: true;
  readonly landingSiblingSaves?: readonly {
    readonly draftId: string;
    readonly successorId: string;
    readonly sequence: number;
    readonly editId: string;
  }[];
}

/**
 * Main applied the change and keeps it, but cannot write it while the window
 * state file cannot be read. The preload answers it as a rejection; main
 * answers it without throwing, so an unreadable file costs no error line per
 * change.
 */
export interface PerWindowStateUnwritten {
  readonly unwritten: true;
  readonly reason: string;
}

export interface PerWindowLandingDraft {
  readonly id: string;
  /** Main-issued incarnation of a row that moved between windows. */
  readonly ownershipEpoch?: string;
  /**
   * Full editor JSON (hash-only image nodes, no base64), carried opaquely as
   * `JsonValue`. The renderer validates the doc shape on parse.
   */
  readonly content: JsonValue;
  /** Cursor position (from/to) as opaque JSON; renderer parses it back. */
  readonly selection: JsonValue | null;
  /** Last content/selection edit time; drives renderer-side LRU eviction. */
  readonly lastTouchedAt: number;
  readonly settings: JsonValue | null;
  readonly workspace: JsonValue | null;
  /**
   * Tab-strip membership. Older snapshots omit it (`null` = open).
   * Closed drafts are persisted so reload can keep them out of the strip
   * without dropping their image-hash roots.
   */
  readonly closed: boolean | null;
  /**
   * The sandbox a given-back message was going to, as opaque JSON the
   * renderer parses. Present only while the draft has one.
   */
  readonly returnedSandbox?: JsonValue;
  readonly workspaceSeedPending?: boolean;
  readonly runSettingsKey?: string;
  /** Present, as `true`, only while nobody chose the draft's account. */
  readonly accountFollowsDefault?: boolean;
  /**
   * The host the draft was opened for (a draft that names its machine).
   * Present only while the draft has one.
   */
  readonly namedHostId?: string;
  /**
   * The host the renderer's order for a new bot placed the draft on while no
   * computer served the app; present only while set.
   */
  readonly ruleHostId?: string;
  /** The computer's folders, kept while the draft is on a sandbox. */
  readonly keptWorkspace?: JsonValue;
  /** Host that owns or is adopting the mirrored row. */
  readonly mirrorHostId?: string;
  /** Acknowledged host revision, scoped to this account, draft and store. */
  readonly authoredDigest?: string;
  readonly keptSource?: {
    readonly draftId: string;
    readonly digest: string;
    readonly earlier?: string[];
  };
  readonly mirrorBase?: LandingMirrorSave;
  /** The host revision already represented by a returned sandbox draft. */
  readonly returnedMirror?: {
    readonly draftId: string;
    readonly hostId: string;
    readonly storeId: string;
    readonly revision: number;
    readonly submittedAt: number;
  };
  readonly mirrorOutstanding?: LandingMirrorSave;
  readonly keepSubmittedContent?: true;
  /** Closed on this device only, never sent to a host; present only while set. */
  readonly closedOnThisDevice?: true;
  /** This window has edited content the owning host has not acknowledged. */
  readonly localContentEdit?: true;
  /** Identity of the current content edit, kept through a matching host ACK. */
  readonly localContentEditId?: string;
  /** Set by main in the order it receives authored edits and Send stamps. */
  readonly sendDuringEdit?: number | undefined;
  /** A window edit saved under a new ID by delivery reconciliation. */
  readonly retainedEdit?: true;
  readonly sandboxSetupFixFile?: JsonValue;
  /**
   * A device-only draft (the task list's New task or New factory): its text
   * and marker, `{ content, intro }`, as opaque JSON the renderer parses. Its
   * `content` above is null, so a build that predates it drops the row and
   * never shows or mirrors the draft.
   */
  readonly deviceOnly?: JsonValue;
  /** The offer that opened a setup draft, as opaque JSON the renderer parses. */
  readonly sandboxSetupOrigin?: JsonValue;
  /** The new sandbox a setup draft was opened staged for, as opaque JSON. */
  readonly sandboxSetupStage?: JsonValue;
}

/** The renderer's identity for one marked move of a source incarnation. */
export interface MarkedDraftMoveRequest {
  readonly attemptId: string;
  readonly recoveryDraftId: string;
  readonly ownershipEpoch: string | null;
  readonly clearRevision: number;
}

/** Source-only evidence from the row main handed over, never a saved field. */
export interface MarkedDraftMove {
  readonly attemptId: string;
  readonly witnessId: string;
  readonly deviceOnly: JsonValue;
  readonly selection: JsonValue | null;
  readonly runSettingsKey: string;
}

export interface MarkedDraftMoveCompletion {
  readonly witnessId: string;
  readonly draft: PerWindowLandingDraft;
  /** A missing pick stays default-derived under the independent key. */
  readonly runSelection: JsonValue | null;
}

export interface PerWindowSnapshot {
  /** Monotonic, per-window persisted revision. Legacy snapshots begin at 0. */
  readonly revision?: number;
  /** The last clear of local app state main applied to the landing drafts. */
  readonly landingClearRevision?: number;
  readonly landingDraftLineage?: LandingDraftLineage;
  readonly landingDraftLineageOnly?: boolean;
  readonly landingAccountChanged?: boolean;
  readonly landingAdmissionId?: number;
  readonly landingRoutePending?: boolean;
  readonly landingDraftOwnershipChange?: string;
  readonly landingDraftMove?: MarkedDraftMove;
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
  readonly epicTabs: readonly PerWindowEpicViewTab[];
  readonly activeTabId: string | null;
  readonly canvasByTabId: Readonly<Record<string, JsonValue>>;
  readonly landingDrafts: readonly PerWindowLandingDraft[];
  readonly activeLandingDraftId: string | null;
  readonly landingPlacements?: readonly JsonValue[];
  /** Main's shared route while an account draft route is mounted. */
  readonly neutralActiveRoute?: string | null;
  /** Opaque renderer-owned JSON for the version-2 tab strip. */
  readonly tabStripLayout?: JsonValue | null;
  /** Last accepted app-relative route, paired atomically with tabStripLayout. */
  readonly activeRoute?: string | null;
}

export interface PerWindowStatePatch {
  readonly landingAdmissionId?: number;
  readonly epicTabs?: readonly PerWindowEpicViewTab[];
  readonly activeTabId?: string | null;
  readonly canvasByTabId?: Readonly<Record<string, JsonValue>>;
  readonly landingLineageEdits?: readonly LandingDraftLineageEdit[];
  readonly landingDraftEdits?: readonly LandingDraftProjectionEdit<PerWindowLandingDraft>[];
  readonly landingDrafts?: readonly PerWindowLandingDraft[];
  readonly activeLandingDraftId?: string | null;
  readonly tabStripLayout?: JsonValue | null;
  readonly activeRoute?: string | null;
}

export type DesktopAuthSessionStatus =
  | "signed-out"
  | "signing-in"
  | "signed-in"
  | "unverified";

/** Local restoration reads main's credentials file and grants no cloud verdict. */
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
  readonly credentialEnd?: DesktopCredentialEnd;
  readonly established: boolean;
  readonly attempt: DesktopAuthAttempt | null;
}

/** Local buckets to remove after main retires a credential. */
export interface DesktopAccountRetirement {
  readonly accountId: string;
  readonly legacyEmail: string | null;
}

/**
 * The payload of the verdict-loss fan-out (`authVerificationRevoked`): the
 * bearer the cloud refused, and whether the refusal was the user's own "sign
 * out everywhere" (`user-epoch`). A host refuses a revoked bearer at once,
 * not at its expiry, so every window holding it needs the scope, not only the
 * one that saw the refusal.
 */
export interface DesktopAuthVerificationRevoked {
  readonly token: string;
  readonly revocation: "user-epoch" | null;
}

/**
 * Why main refused to adopt a renderer-pushed auth session. Every value is a
 * statement about the TOKEN, never about who sent it, so it is safe to log and
 * safe to show. See `electron-main/auth/bearer-verifier.ts`.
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
  /**
   * Verified, but not installed: a set begun after this one had already
   * committed by the time this one's verification came back, so this one is
   * the older intent (`DesktopAuthSession.setVerified`). Nothing to retry -
   * the newer session has already fanned out to every window, this one's
   * sender included.
   */
  | { readonly outcome: "superseded" }
  | {
      readonly outcome: "refused";
      readonly reason: DesktopAuthSessionRefusalReason;
    };

export type OpenEpicInNewWindowResult =
  | { readonly result: "focused"; readonly windowId: string }
  | { readonly result: "moved"; readonly windowId: string }
  | { readonly result: "queued-discard"; readonly windowId: string };

/**
 * A not-found reply can follow a committed transfer if the initiating
 * document or admission expired. It cannot establish source ownership.
 */
export type OpenDraftInNewWindowResult =
  | {
      readonly result: "moved";
      readonly windowId: string;
      readonly landingDraftMove?: MarkedDraftMove;
    }
  | {
      /** Rollback assigns a fresh epoch. A closing destination returns the moved epoch. */
      readonly result: "rolled-back" | "returned";
      readonly windowId: string;
      readonly landingDraftMove: MarkedDraftMove;
      readonly ownershipEpoch: string;
    }
  | {
      readonly result: "not-found";
      readonly windowId: string;
      /** Only a positive refusal before transfer, scoped to this request. */
      readonly notTransferredAttemptId?: string;
    };

export type MenuCommandId =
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
  | "view.zoomIn"
  | "view.zoomOut"
  | "view.resetZoom"
  | "window.minimizeWindow"
  | "window.zoomWindow"
  | "window.closeWindow"
  | "view.findInPage"
  | "view.reload"
  | "view.forceReload"
  | "view.cancelReload"
  | "view.findNext"
  | "view.findPrevious";

/**
 * Top-level application menus rendered by the Windows frameless title bar.
 * The native Electron menu remains the command/state authority; the renderer
 * sends one of these ids only to ask main to open the matching submenu.
 */
export const DESKTOP_TOP_LEVEL_MENU_IDS = [
  "file",
  "edit",
  "view",
  "window",
  "help",
] as const;

export type DesktopTopLevelMenuId = (typeof DESKTOP_TOP_LEVEL_MENU_IDS)[number];

export type DesktopRuntimePlatform = "darwin" | "win32" | "linux";

export function desktopTopLevelMenuItemId(
  menuId: DesktopTopLevelMenuId,
): string {
  return `traycer.top-level-menu.${menuId}`;
}

export function isDesktopTopLevelMenuId(
  value: unknown,
): value is DesktopTopLevelMenuId {
  return DESKTOP_TOP_LEVEL_MENU_IDS.some((menuId) => menuId === value);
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

export type WindowReloadDecision = "confirm" | "cancel" | "unavailable";

export interface MenuCommandPayload {
  readonly reloadRequestId?: string;
  readonly command: MenuCommandId;
  readonly windowId: string;
}

// `browserTelemetry`/`browserTrace` (plan D3, ticket 03): the always-on
// PII-free counter slice and the (env-gated) full self-verification trace,
// both JSONL, both beside `host.log` in the same `HostFsLayout.rootDir` -
// see `browserTelemetryFile`/`browserTraceFile` in `host-paths.ts`. Unlike
// `desktop`/`host`, absence of the trace file is the normal production
// state, so every consumer of this target must go through the
// existence-filtered `SupportSnapshot.logs` manifest rather than assuming a
// browser target always resolves to a real file.
export type SupportLogTarget =
  | "desktop"
  | "host"
  | "browserTelemetry"
  | "browserTrace";

export type SupportLinkId =
  | "website"
  | "documentation"
  | "release-notes"
  | "discord"
  | "support";

export interface SupportLinkDescriptor {
  readonly id: SupportLinkId;
  readonly label: string;
  readonly url: string;
}

export interface SupportLogDescriptor {
  readonly target: SupportLogTarget;
  readonly label: string;
  readonly path: string;
}

/**
 * Plain-data mirror of `DesktopHostLayer0Record`
 * (`electron-main/host/host-state.ts`). The record stays declared at the IPC
 * boundary, while its cause comes from the protocol owner so additions cannot
 * silently drift into a string-shaped desktop copy.
 */
export type SupportHostLayer0Snapshot =
  | { readonly status: "acquired"; readonly attemptId: string }
  | {
      readonly status: "degraded";
      readonly attemptId: string;
      readonly cause: Layer0UnavailableCause;
      readonly evidence: string;
    }
  | { readonly status: "unrecognized"; readonly raw: string };

export interface SupportHostSnapshot {
  readonly status: "ready" | "starting";
  readonly version: string | null;
  readonly pid: number | null;
  readonly hostId: string | null;
  /**
   * The host's Layer 0 single-writer verdict, or `null` when it is not
   * known - either no host is running, or its `pid.json` predates the
   * field. Absence must never render as "guaranteed".
   */
  readonly layer0: SupportHostLayer0Snapshot | null;
  /** The controller's last ensure failure; null once a host answers or none occurred. */
  readonly ensureFailure: HostEnsureFailure | null;
}

export interface SupportRuntimeVersions {
  readonly electron: string;
  readonly chrome: string;
  readonly node: string;
}

export interface SupportUserSnapshot {
  readonly status: DesktopAuthSessionStatus;
  readonly userName: string | null;
  readonly email: string | null;
}

export interface SupportSnapshot {
  readonly appName: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly user: SupportUserSnapshot;
  readonly versions: SupportRuntimeVersions;
  readonly host: SupportHostSnapshot;
  readonly logs: readonly SupportLogDescriptor[];
  readonly links: readonly SupportLinkDescriptor[];
  readonly supportEmail: string;
  // DSN presence, known at startup. `submitReport` can still resolve to
  // "unavailable" without this (e.g. Sentry client init failed), but this is
  // the preflight signal the dialog uses to set expectations before the user
  // invests effort writing a report.
  readonly privateDeliveryAvailable: boolean;
}

export interface SupportRevealLogResult {
  readonly target: SupportLogTarget;
  readonly path: string;
}

/**
 * Structured private cause, allowlisted onto the wire field by field so an
 * error boundary can never smuggle an arbitrary object past this contract.
 * Field-for-field match with ticket 05's `PrivateErrorCause`
 * (`clients/gui-app/src/lib/report-issue-draft-context.ts`).
 */
export interface SupportPrivateDiagnosticsCause {
  readonly type: string;
  readonly message: string;
  readonly stack: string | null;
  readonly componentStack: string | null;
  readonly errorCode: string | null;
  readonly sourceAction: string | null;
  /** When the cause was captured (renderer clock). */
  readonly timestamp: number;
  /** When a persisted row's failure happened (Host clock); `null` otherwise. */
  readonly hostTimestamp: number | null;
  /** The Host turn (`turn:<uuid>`) a persisted row belongs to; `null` otherwise. */
  readonly turnId: string | null;
}

/**
 * One captured field's availability. `known` is fresh; `stale` is a prior
 * value the write side no longer confirms live (e.g. provider state read
 * before the host went unreachable) - never silently reported as current;
 * `unavailable` means never observed this session. Mirrors ticket 05's
 * `CapturedField<T>` (`clients/gui-app/src/lib/support-context-registry.ts`).
 */
export type SupportCapturedField<T> =
  | { readonly status: "known"; readonly value: T }
  | { readonly status: "stale"; readonly value: T }
  | { readonly status: "unavailable" };

/**
 * Last-known session state (ticket 05's support-context registry). Every
 * field is opaque (ids, not full URLs/paths); `hostId` here is the app-wide
 * effective host and `tabHostId` the host the active chat tab is bound to -
 * neither is necessarily the host `submitReport` attaches logs from (see the
 * "local host" labeling in `support.ts` - D10).
 * Field-for-field match with ticket 05's `SupportContextSnapshot`.
 */
export interface SupportContextRegistrySnapshot {
  readonly routeTemplate: SupportCapturedField<string>;
  readonly hostId: SupportCapturedField<string>;
  readonly tabHostId: SupportCapturedField<string>;
  readonly epicId: SupportCapturedField<string>;
  readonly tabId: SupportCapturedField<string>;
  readonly artifactId: SupportCapturedField<string>;
  readonly chatId: SupportCapturedField<string>;
  readonly agentId: SupportCapturedField<string>;
  readonly harnessId: SupportCapturedField<string>;
  readonly model: SupportCapturedField<string>;
  /** `null` value = ambient/host login, distinct from `unavailable`. */
  readonly profileId: SupportCapturedField<string | null>;
  readonly providerSelectionClass: SupportCapturedField<
    "bundled" | "path" | "custom"
  >;
  /** `null` value = version not yet probed, distinct from `unavailable`. */
  readonly providerVersion: SupportCapturedField<string | null>;
}

/**
 * The selected host's environment section: the renderer's
 * `SupportEnvironmentSection`
 * (`clients/gui-app/src/lib/support-environment-section.ts`), record for
 * record. Closed: `support-ipc.ts` holds a `contractKeySet` per record and
 * refuses any other key, and `SUPPORT_ENVIRONMENT_TEXT_MAX` bounds every text
 * field. Never a key: pending uploads, local overrides, setup script or output,
 * any value, `snapshot.json`, the policy body, profile, cost, routes, private
 * agents, the team name or any owner's label, connector detail.
 */
export interface SupportEnvironmentSection {
  readonly hostId: string;
  readonly principal: "personal" | "team" | null;
  readonly reachability: string;
  readonly bindingGeneration: number | null;
  readonly desiredRevision: number | null;
  readonly receivedRevision: number | null;
  readonly appliedRevision: number | null;
  readonly receiptAgeMs: number | null;
  readonly items: readonly SupportEnvironmentItem[];
  readonly setupAttempts: readonly SupportEnvironmentSetupAttempt[] | null;
  readonly policy: SupportEnvironmentPolicy | null;
  readonly rotations: readonly SupportEnvironmentRotation[] | null;
  readonly reachDenials: readonly SupportEnvironmentReachDenial[] | null;
  readonly servedTask: SupportEnvironmentServedTask | null;
}

/**
 * One same-principal refusal: opaque host and task references and principal
 * categories, never a label or an owner's id.
 */
export interface SupportEnvironmentReachDenial {
  readonly denialId: string;
  readonly at: number;
  readonly sourceHostRef: string;
  readonly targetHostRef: string;
  readonly taskRef: string | null;
  readonly reason: string;
  readonly sourcePrincipal: string;
  readonly targetPrincipal: string;
  readonly count: number;
}

export interface SupportEnvironmentServedTask {
  readonly taskRef: string;
  readonly otherHostPrincipals: readonly string[];
}

export interface SupportEnvironmentItem {
  readonly kind: string;
  readonly key: string;
  readonly os: string;
  readonly status: string;
  readonly code: string;
  readonly args: SupportEnvironmentItemArgs;
}

export interface SupportEnvironmentItemArgs {
  readonly exitStatus: number | null;
  readonly stage: string | null;
  readonly durationMs: number | null;
  readonly kind: string | null;
}

export interface SupportEnvironmentSetupAttempt {
  readonly attemptId: string;
  readonly scriptHash: string;
  readonly trigger: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly exitStatus: number | null;
  readonly stageReached: string | null;
  readonly result: string | null;
}

export interface SupportEnvironmentPolicy {
  readonly source: string;
  readonly readState: string;
  /** A team host's policy state; null on a personal or an older host. */
  readonly teamState: string | null;
  readonly teamPolicyVersion: string | null;
}

export interface SupportEnvironmentRotation {
  readonly secretName: string;
  readonly state: string;
  readonly producers: readonly SupportEnvironmentRotationProducer[];
}

export interface SupportEnvironmentRotationProducer {
  readonly producer: string;
  readonly workerClass: string | null;
  readonly hostId: string | null;
  readonly hostName: null;
  readonly status: string;
  readonly evidence: readonly SupportEnvironmentRotationEvidence[] | null;
}

export interface SupportEnvironmentRotationEvidence {
  readonly kind: string;
  readonly count: number | null;
}

/**
 * Wire mirror of ticket 05's `SerializedReportIssuePrivateDiagnostics`
 * (`serializeReportIssuePrivateDiagnostics` in
 * `report-issue-draft-context.ts`) - same six keys, always all present when
 * this object is sent at all: `registry` is never itself absent (an "empty"
 * session is all-`unavailable` fields, not a missing registry),
 * `correlationId` is always a fresh id minted at draft-open, and
 * `environment` is `unavailable` when the selected host serves no
 * `environment.status`.
 */
export interface SupportPrivateDiagnostics {
  readonly cause: SupportPrivateDiagnosticsCause | null;
  readonly registry: SupportContextRegistrySnapshot;
  readonly fingerprint: string | null;
  /**
   * Normalized stack frame family, for maintainer-side sub-clustering ONLY -
   * deliberately NOT part of `fingerprint`'s identity, so a one-frame
   * refactor can't re-identify a defect.
   */
  readonly stackFamily: string | null;
  readonly correlationId: string;
  readonly environment: SupportCapturedField<SupportEnvironmentSection>;
}

// Ticket 07 (T4): "bug" routes to bug_report.yml, "idea" to
// feature_request.yml, "other" (Flow 2's "Something else") to general.yml -
// see `SupportBuildPublicDraftResult` and `issue-reporter.ts`.
export type SupportReportType = "bug" | "idea" | "other";

export type SupportReportFrequency =
  | "once"
  | "sometimes"
  | "every_time"
  | "not_sure";

/**
 * One attached screenshot, crossing IPC as a raw byte array (never base64 -
 * ticket 08 / T5) so no string-encoding step ever touches image content.
 * `mimeType` is the browser-reported `File.type` at attach time; Electron
 * main revalidates it against the actual bytes (magic-byte check) rather
 * than trusting it - see `support-ipc.ts`'s `parseSupportImageAttachments`.
 */
export interface SupportImageAttachmentInput {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: ArrayBuffer;
}

// What (if anything) actually reached the private channel for this draft, as
// known by the RENDERER at the moment it asks main to build a public draft -
// main has no memory of a prior `submitReport` call, so this travels on the
// wire each time. "none" covers both "never attempted" (no-DSN Case B) and a
// definite `failed` result: neither left anything on the Sentry side to
// reference, so both get the same honest "nothing to point at" treatment in
// `buildPublicDraftFields`.
export type SupportPrivateOutcome = "delivered" | "unconfirmed" | "none";

export interface SupportSubmitReportRequest {
  // Keys the frozen evidence (both log tails + the report id minted at
  // report-open) that `submitReport` and every retry must reuse.
  readonly draftId: number;
  readonly type: SupportReportType;
  // The single required question ("What were you trying to do?"). Replaces
  // the killed title/whatHappened/stepsToReproduce/expected/actual fields.
  readonly intent: string;
  // D9: null when left unselected (default) or hidden because the ledger
  // already knows the repeat count - never a synthesized default.
  readonly frequency: SupportReportFrequency | null;
  // D7: the "Where did this happen?" selector (manual bug opens only). Only
  // ever non-null when the user actively changed it away from its pre-filled
  // default - the untouched pre-filled value must never reach the wire, so
  // there is no separate "changed" flag to get out of sync with this.
  readonly location: string | null;
  // Retained for older clients. Signed-in email always accompanies private reports.
  readonly allowContact: boolean;
  // Consent panel's two log toggles (default on): whether each frozen tail
  // is attached to the private submission / included in the diagnostic
  // bundle. A toggle that visually turns "off" but keeps shipping the log
  // regardless would be exactly the dishonest-consent pattern this redesign
  // exists to remove.
  readonly includeDesktopLog: boolean;
  readonly includeHostLog: boolean;
  // One toggle covering both browser diagnostic files (plan D3, ticket 03):
  // `browser-telemetry.jsonl` (always-on PII-free counters) and
  // `browser-trace.jsonl` (env-gated full trace). Default on, same shape as
  // `includeDesktopLog`/`includeHostLog` - withholds both frozen tails from
  // the private submission / diagnostic bundle when false. A single flag
  // rather than two: the consent panel renders one "Browser diagnostics" row
  // for both files, and there is no scenario where a user wants one but not
  // the other.
  readonly includeBrowserDiagnostics: boolean;
  // Consent panel's "Other computers' log tails" row: whether the tails frozen
  // by `freezeOtherHostLogs` are attached to the private submission / included
  // in the diagnostic bundle. Default on, same shape as the log toggles above.
  readonly includeOtherHostLogs: boolean;
  // Consent panel's diagnostics toggle: gates layer-0, process metrics,
  // version/platform/host tags+contexts, and provider info on BOTH the
  // Sentry event and the diagnostic bundle's environment block - not just
  // whether `privateDiagnostics` happens to be attached below (main computes
  // layer0/processMetrics itself from its own snapshot, independent of what
  // the renderer sends, so gating had to live on this side too). The report's
  // own identity (reportId, fingerprint, correlationId) is never gated by
  // this - it is not "diagnostics" in the privacy sense.
  readonly includeDiagnostics: boolean;
  // Up to 3 screenshots (ticket 08 / T5), already gated by the renderer's
  // attach-time checks - always present (empty array when none attached),
  // matching `frequency`/`location`'s "always on the wire" contract so a
  // missing key is a parser violation, not an omitted optional.
  readonly images: readonly SupportImageAttachmentInput[];
  // `buildPublicDraft`-only (ignored by `submitReport`/`saveDiagnosticBundle`,
  // shared here per the one-contract rule). Null on the initial preview
  // fetch (title is derived normally); the user's as-typed preview-title
  // edit on every subsequent "Open GitHub draft" - main re-scrubs and
  // re-fits it through the same budget pipeline as a derived title, since
  // `issue-reporter.ts` is assembly-only and must never see raw user text.
  readonly overrideTitle: string | null;
  // `buildPublicDraft`-only (ignored by `submitReport`/`saveDiagnosticBundle`).
  // Lets the builder phrase the report-ID reference and the repro/proposal
  // placeholder honestly per route, and omit the screenshot-count line
  // entirely when nothing was ever privately uploaded.
  readonly privateOutcome: SupportPrivateOutcome;
  readonly privateDiagnostics?: SupportPrivateDiagnostics;
}

// Five states, not three: "no DSN" and "flush timed out" used to collapse
// onto the same `reportId: null`, which told users a report failed when it
// may have arrived, and let a retry mint a duplicate. `failed` is reserved
// for definite non-delivery (capture threw, DSN rejected); a flush timeout
// maps to `unconfirmed`, never `failed` - the transport may still deliver it.
//
// `queued` is the fifth, and it is the opposite mistake being corrected: the
// offline transport STORES an envelope it could not send and replays it from
// its own timer, so "we could not confirm" understates it and a resend
// against it is pure duplicate (the desktop reuses `event_id`). It is only
// ever returned when the store was observed holding this exact envelope.
//
// `rate-limited` is a second `failed` reason rather than a flavour of
// `error` because it is the one failure with a known remedy - waiting - and
// the dialog says how long. `retryAfterSeconds` is `null` when the response
// carried no `retry-after` and no window was in force to measure; the copy
// then says "later" instead of inventing a number.
//
// MIRRORED BY HAND in `clients/gui-app/src/lib/windows/types.ts`
// (`DesktopSubmitReportResult`). Not protocol; edit both.
export type SupportSubmitReportResult =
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

export interface SupportLogTailResult {
  readonly target: SupportLogTarget;
  readonly path: string;
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

export interface SupportFreezeEvidenceInput {
  readonly draftId: number;
  /**
   * Client-side defect fingerprint (`fp:v1:...`) when known at report-open.
   * A non-null value records an install-local *sighting* (distinct from a
   * filed report) so the dialog can show "Nth time on this install". Null
   * for manual opens with no error envelope.
   */
  readonly fingerprint: string | null;
}

export interface SupportFreezeEvidenceResult {
  // Minted once per draft, at freeze time - not per submit call. Every retry
  // (T2) and the GitHub fallback prefill reuse this same id.
  readonly reportId: string;
  readonly contactEmail: string | null;
}

/**
 * Install-local occurrence of a fingerprint from the per-install report
 * ledger. Powers the dialog's "Nth time on this install" strip - never a
 * cross-device / per-account count.
 */
export interface SupportFingerprintOccurrence {
  readonly firstSeen: number;
  readonly lastSeen: number;
  readonly count: number;
}

export interface SupportReadFrozenLogTailInput {
  readonly draftId: number;
  readonly target: SupportLogTarget;
}

/**
 * One other connected computer's host log tail, as the renderer read it from
 * that computer's `diagnostics.logs.tail`. Unscrubbed: main scrubs it at
 * freeze, like every other tail.
 */
export interface SupportOtherHostLogInput {
  readonly hostId: string;
  /** The version its directory row carries; null when the row has none. */
  readonly version: string | null;
  /** Null when the computer did not answer the read. */
  readonly lines: readonly string[] | null;
}

export interface SupportFreezeOtherHostLogsInput {
  readonly draftId: number;
  /**
   * The report these tails were read for. A draft frozen a second time mints
   * a new report, and tails read for the first must not land on it.
   */
  readonly reportId: string;
  readonly logs: readonly SupportOtherHostLogInput[];
}

/** A frozen other-computer tail: scrubbed and capped, exactly what ships. */
export interface SupportFrozenOtherHostLog {
  readonly hostId: string;
  /** Null when the computer did not answer the read. */
  readonly lines: readonly string[] | null;
}

export interface SupportFreezeOtherHostLogsResult {
  readonly logs: readonly SupportFrozenOtherHostLog[];
}

export interface SupportSaveDiagnosticBundleResult {
  readonly path: string;
}

/**
 * Per-field values for the GitHub issue form (ticket 01's mapping,
 * `.github/ISSUE_TEMPLATE/bug_report.yml`). Keys match the form's field ids
 * verbatim so `issue-reporter.ts` can assemble `URLSearchParams` straight
 * from this object with zero composition of its own.
 */
export interface SupportBugReportDraftFields {
  readonly "what-happened": string;
  readonly version: string;
  readonly os: string;
  readonly component: string;
  readonly repro: string;
}

/**
 * Per-field values for `.github/ISSUE_TEMPLATE/feature_request.yml`
 * ("idea" reports, ticket 07's type-chip routing). Field ids verbatim.
 */
export interface SupportFeatureRequestDraftFields {
  readonly problem: string;
  readonly proposal: string;
  readonly alternatives: string;
  readonly component: string;
}

/**
 * Per-field values for `.github/ISSUE_TEMPLATE/general.yml` ("something
 * else" reports, ticket 07's type-chip routing). Field id verbatim.
 */
export interface SupportGeneralDraftFields {
  readonly details: string;
}

/**
 * Response of `support:buildPublicDraft` (ticket 09 / T6, extended by
 * ticket 07's type-to-template routing): the single main-process producer of
 * all public text, always behind the deep scrubber, callable regardless of
 * delivery outcome (delivered/unconfirmed/unavailable/failed) since it
 * resolves its own frozen evidence rather than depending on a prior
 * `submitReport` result. `template` names the GitHub issue-form file the
 * fields target - a discriminated union rather than one fixed field shape,
 * since bug/idea/other route to forms with different field ids entirely.
 */
export type SupportBuildPublicDraftResult =
  | {
      readonly template: "bug_report.yml";
      readonly title: string;
      readonly fields: SupportBugReportDraftFields;
      // True if any field was shortened to fit the GitHub issue form URL's
      // 8 KiB budget (see `support-public-draft.ts`) - surfaced so the
      // preview can say so, alongside the inline truncation marker the
      // shortened field carries.
      readonly truncated: boolean;
    }
  | {
      readonly template: "feature_request.yml";
      readonly title: string;
      readonly fields: SupportFeatureRequestDraftFields;
      readonly truncated: boolean;
    }
  | {
      readonly template: "general.yml";
      readonly title: string;
      readonly fields: SupportGeneralDraftFields;
      readonly truncated: boolean;
    };
