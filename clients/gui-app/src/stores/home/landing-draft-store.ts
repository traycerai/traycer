import { decideLandingWrite } from "@/lib/drafts/landing-write-decision";
import { landingSaveScope } from "@/lib/drafts/landing-save-scope";
import {
  getNegotiatedHostMethods,
  getNegotiatedHostMethodVersion,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  landingSaveDigest,
  installedLandingBase,
  supersededLandingView,
} from "@/lib/drafts/landing-save-evidence";
import {
  landingAuthoredDigest,
  localLandingAuthoredDigest,
} from "@/lib/drafts/landing-authored-digest";
import {
  allocateLandingDraftId,
  currentDesktopLandingDelivery,
  desktopLandingDraftIsDelivered,
  desktopLandingSibling,
  useLandingDraftRetirements,
  desktopLandingSends,
  landingDraftClearApplied,
  recordConfirmedLandingDraftDelivery,
  retireDesktopLandingDraft,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  closingDraftCopyId,
  landingDraftContentFingerprint,
  landingSiblingFingerprint,
  type ConfirmedLandingDraftSource,
  type DisplacedDraftRecovery,
  type LandingReturn,
  type SentLanding,
} from "@traycer-clients/shared/landing-send-operations";
import {
  applyLandingDraftLineageEdits,
  lineageKey,
  type LandingDraftLineage,
  type LandingDraftLineageEdit,
} from "@traycer-clients/shared/landing-draft-lineage";
import {
  chatRunSettingsSchemaPreUltracode,
  type ChatRunSettingsPreUltracode,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  captureGuardedRecoveryDraftPrune,
  pruneGuardedRecoveryDraft,
  pruneRecoveryDraft,
  recoveryDraftIds,
  tabRecoveryWindowId,
} from "@/lib/tab-recovery/history";
import { create } from "zustand";

import { useShallow } from "zustand/react/shallow";
import { shallow } from "zustand/shallow";
import {
  createJSONStorage,
  persist,
  type StateStorage,
} from "zustand/middleware";
import type { StateCreator, StoreMutatorIdentifier } from "zustand/vanilla";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { v4 as uuidv4 } from "uuid";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftDocument, DraftPublication } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { DraftComposerPortable } from "@traycer/protocol/persistence/draft/schemas";
import {
  adoptDraftImageHandoff,
  draftImageHashes,
  draftHasIngestingImages,
} from "@/lib/composer/landing-image-move";
import { appLogger, describeLogError } from "@/lib/logger";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
  WORKSPACE_FOLDERS_KEY,
} from "@/stores/workspace/workspace-folders-store";
import {
  readComposerPickSnapshot,
  readComposerPlacementSnapshot,
} from "@/lib/composer/composer-host-snapshot";
import { isSandboxHostId } from "@/lib/sandboxes/sandbox-host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  landingDraftIntroShown,
  parseLandingDraftIntro,
  type LandingDraftIntro,
} from "./landing-draft-intro";
import {
  selectLandingDraftRunSelection,
  selectLastRunSettingsBeforeAccountPick,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import {
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  type AccountWriteLifetime,
  boundAccountPreferences,
  captureAccountWriteLifetime,
  isPreferenceServed,
  subscribeDraftsClear,
} from "@/lib/persist/preference-storage";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";
import {
  hasLandingEditorEdit,
  landingMetadataEditId,
  parseLandingMirrorSaves,
  type LandingRecoveryUpgrade,
} from "@traycer-clients/shared/landing-draft-projection";
import type {
  DesktopJsonValue,
  DesktopMarkedDraftMove,
  DesktopPerWindowLandingDraft,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import type { DesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
  landingDraftKey,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import {
  setRefusedTexts,
  type RefusedText,
} from "@/lib/persist/phone-draft-commits";
import { availablePhoneDraftLifetime } from "@/lib/persist/phone-draft-journal";
import {
  completeLandingDraftDelete,
  sentLandingVersion,
  isLandingDraftRetirementKey,
  landingDraftIsRetired,
  landingDraftIsRetiredByList,
  landingDraftMayRestore,
  landingDraftPresentation,
  listedDraftsAllowedToRestore,
  placePhoneLandingSend,
  readLandingAdmission,
  readListedDraftsAllowedToRestore,
  recordDesktopLandingDraftRetirement,
  retireLandingDraft,
  retirePhoneLandingSend,
} from "@/lib/drafts/landing-draft-retirement";
import {
  resolvePrimaryPath,
  trimFoldersPreservingPrimary,
} from "@/lib/worktree/resolve-primary-path";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  sameDraftHostContent,
  sameJsonContent,
} from "./landing-draft-content";
import {
  markLandingDraftsReady,
  markLandingDraftsAuthoritativeNonEmpty,
  scheduleLandingImageReconcile,
} from "@/lib/composer/landing-image-gc";
import { registerLandingDraftRootSource } from "@/lib/composer/landing-image-budget";
import { stripBase64ImageNodesWithSelection } from "@/lib/composer/strip-base64-image-nodes";
import {
  landingDraftRowKey,
  deviceOnlyDraftsKey,
  landingDraftRowId,
  LandingDraftRows,
  type IncomingLandingRow,
  type LandingDraftRow,
} from "./landing-draft-rows";
import {
  draftRuntimeRegistry,
  DraftRuntimeGuardedFlushHeld,
  type DraftRuntime,
  type DraftRuntimeState,
  type DraftSubmissionAttempt,
  type DraftRuntimeConsumeClaim,
} from "./draft-runtime-registry";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  parseSandboxSetupStage,
  sameSandboxSetupStage,
  sandboxSetupStageAfterPick,
  sandboxSetupStageToJson,
  type SandboxSetupDraftStage,
} from "@/lib/sandboxes/sandbox-setup-draft-stage";
import {
  parseReturnedSandbox,
  returnedSandboxToJson,
  sameStoredReturnedSandbox,
  storeReturnedSandbox,
  type ReturnedSandbox,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import {
  landingPlacementHostId,
  notifyDraftLocalDelete,
  notifyDraftLocalEdit,
  notifyDraftLocalFlush,
} from "@/lib/drafts/draft-local-edits";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { startPageTextWaits } from "@/stores/sandboxes/opening-send-store";
import { landingDraftHeldBySend } from "@/lib/sandboxes/pending-landing-source-ref";
import { isWindowComposerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import {
  finishCloudDraftCopiesOf,
  isUntouchedCloudText,
  leaveOverwrittenCloudText,
} from "@/lib/drafts/cloud-draft-copies";
import {
  CLOUD_DRAFT_STORE_ID,
  continuesDraftNumbering,
  heldCloudRevision,
  parseDraftNumbering,
  parseSupersedesRevision,
  renumberedDraftFields,
  sameDraftNumbering,
  type DraftNumbering,
  type DraftNumberingLine,
  type DraftRenumbering,
} from "@/lib/drafts/draft-numbering";
import {
  coveredDraftState,
  isCoveringText,
  isLeftDraftCopy,
  moveCoveredDraft,
  noteDraftCovered,
} from "@/lib/drafts/covered-drafts";
import { runSettingsFromDraftEcho } from "@/lib/drafts/draft-write-codec";
import {
  sandboxSetupFixFileSchema,
  type SandboxSetupFixFile,
} from "@/lib/sandboxes/sandbox-setup-fix-file";
import {
  parseSetupOriginField,
  type SandboxSetupDraftOrigin,
} from "@/lib/sandboxes/sandbox-setup-origin";

export type { SandboxSetupDraftOrigin } from "@/lib/sandboxes/sandbox-setup-origin";

/**
 * In-flight "new epic" draft shown in the global tab strip. Multiple drafts
 * may coexist. `activeDraftId` tracks which one the landing-page composer
 * is currently editing.
 */
export interface LandingDraftTab {
  readonly id: string;
  readonly ownershipEpoch?: string;
  /**
   * Full editor JSON - the persisted source of truth for the draft. Replaces
   * the former lossy `prompt: string`; the tab title is derived from it and the
   * composer seeds the editor from it on mount.
   */
  readonly content: JsonContent;
  /** Cursor position (from/to), mirroring the in-epic composer draft. */
  readonly selection: DraftSelection | null;
  /** Bumped on every content/selection edit; drives LRU eviction. */
  readonly lastTouchedAt: number;
  readonly settings: ChatRunSettings | null;
  readonly workspace: LandingDraftWorkspaceSnapshot;
  /** A new draft can take the device's folder memory until the workspace is edited. */
  readonly workspaceSeedPending?: boolean;
  /** First local ID of a draft whose row was replaced. Account picks follow it. */
  readonly runSettingsKey?: string;
  readonly adoption: LandingDraftAdoption;
  readonly hostRevision: number;
  /** Only an unredacted replica can prove the original folders without a revision. */
  readonly replicaAuthoredDigest?: string;
  readonly mirrorBase?: DesktopPerWindowLandingDraft["mirrorBase"];
  readonly mirrorOutstanding?: DesktopPerWindowLandingDraft["mirrorOutstanding"];
  /** Who counts `hostRevision` ({@link DraftNumbering}). */
  readonly numberedBy?: "cloud" | undefined;
  /** The last content edit made locally, compared with the host's write ACK. */
  readonly localContentGeneration?: number | undefined;
  readonly localContentEditId?: string | undefined;
  readonly keepSubmittedContent?: true | undefined;
  /** The edit received from main before this replacement was edited locally. */
  readonly retainedContentEditId?: string | null | undefined;
  readonly generation: number;
  readonly syncedGeneration: number;
  readonly ownerHostId: string | null;
  readonly origin: "own" | "replica" | null;
  /**
   * Ancestor draft id this row was forked from, carried until the fork's
   * first host write is acknowledged. The write plane sends it once
   * (`DraftWrite.supersedes`) and the host retracts the ancestor's cloud
   * row; the pointer is cleared on that ACK so no later write repeats it.
   */
  readonly supersedes: string | null;
  /** The cloud's revision of `supersedes` that was copied, if known. */
  readonly supersedesRevision?: number | undefined;
  readonly publication: DraftPublication | null;
  /**
   * Explicit tab-strip membership. Existence in the store no longer implies
   * the draft is open: closing a non-empty start-task draft retains the row
   * and sets this true. Reloads and other devices read the same bit from the
   * draft/v1 portable payload (`closed`), not from a host SQLite column.
   */
  readonly closed: boolean;
  /**
   * Closed on this device only: the draft is in the Drafts control and has no
   * tab here. Set on a draft that arrives open from a host and is not open
   * here (`landingRowFromHostDocument`), and by the phone's one-draft-tab rule
   * (`closeExtraOpenDrafts`). Never in a host payload; the host and other
   * devices keep `closed`. Cleared when the person opens the draft.
   */
  readonly closedOnThisDevice?: true;
  /** A cached view whose host authority can only be decided once placement binds. */
  readonly pendingView?: PendingLandingView | undefined;
  /**
   * The sandbox the message given back into this draft was going to. Local
   * to this device: the landing composer stages it again while it holds no
   * pick of its own, so the draft's Send goes there even after a reload.
   */
  readonly returnedSandbox: StoredReturnedSandbox | null;
  /** Local to this device: a row that arrives without it counts as chosen and never moves. */
  readonly accountFollowsDefault: boolean;
  /**
   * The machine this draft was opened FOR, when the gesture that opened it
   * named one (Settings ▸ Mobile simulators' "Set up with an agent"); null
   * for every other draft. Its composer passes it to `useComposerPlacement`
   * as a caller-named host - picker fixed, Send refused while it is offline -
   * and never places it on the window's pin or the effective host. Local to
   * this device like `returnedSandbox`, and the mirror never adopts a named
   * row (`collectUnadoptedLandingDrafts`), so no other device can open it as
   * an ordinary draft.
   */
  readonly namedHostId: string | null;
  /**
   * The host `newBotHost` placed this draft on while no computer served the
   * app; absent otherwise. Local to this device.
   */
  readonly ruleHostId?: string;
  /**
   * Local to this device: the computer's folders, set aside while the draft
   * is on a sandbox it was moved to by itself, which has none of them.
   */
  readonly keptWorkspace?: LandingDraftWorkspaceSnapshot;
  /**
   * The offer that opened this draft. Its send records the setup task there
   * (`useRecordSandboxSetupTask`) when the signed-in account owns the
   * environment, so it is saved with the draft.
   */
  readonly sandboxSetupOrigin?: SandboxSetupDraftOrigin;
  /**
   * Set when the app opened this draft staged for a new sandbox to set up an
   * environment. Saved with the draft: whenever the draft is shown with no
   * stage of its own, its composer stages it again with a fresh create key
   * (`useLandingReturnedSandbox`), so it never sends as an ordinary task.
   * Follows the person's pick of another sandbox; dropped once a pick of a
   * computer, a send or a handoff takes the stage off the draft, and a send
   * carries it to the draft a given-back message returns to.
   */
  readonly sandboxSetupStage?: SandboxSetupDraftStage;
  readonly sandboxSetupFixFile?: SandboxSetupFixFile;
  /**
   * The list's New task or New factory this draft is: present only on such a
   * draft. The marker stays on this device; the draft syncs without it. Stored,
   * restored and projected with the draft's text, by the same writes.
   */
  readonly intro?: LandingDraftIntro;
}

export type LandingDraftAdoption =
  | { readonly state: "unadopted" }
  | { readonly state: "adopted"; readonly hostId: string };

export const UNADOPTED_LANDING_DRAFT: LandingDraftAdoption = {
  state: "unadopted",
};

/**
 * Whether `draft` is open on this device: not closed, and not closed on this
 * device alone. Every reader of a draft's open state goes through this; only
 * publishing and the host merge read `closed` alone.
 */
export function landingDraftOpenHere(draft: {
  readonly closed: boolean | "requested";
  readonly closedOnThisDevice?: boolean;
}): boolean {
  return draft.closed === false && draft.closedOnThisDevice !== true;
}

/** `closedOnThisDevice` as an optional field: absent unless set. */
function closedOnThisDeviceField(
  value: unknown,
): Pick<LandingDraftTab, "closedOnThisDevice"> {
  return value === true ? { closedOnThisDevice: true } : {};
}

export function isOpenLandingDraft(draft: LandingDraftTab): boolean {
  return (
    landingDraftOpenHere(draft) &&
    landingEditorAvailable(draft.id) &&
    landingDraftShownNow(draft)
  );
}

/**
 * Whether the signed-in account is shown `draft` at all: a New task or New
 * factory draft of another account is hidden, and kept, until that account
 * is back (`landingDraftIntroShown`).
 */
export function landingDraftShownNow(draft: {
  readonly id?: string;
  readonly intro?: LandingDraftIntro;
}): boolean {
  if (draft.id && pendingSiblingDestination(draft.id)) return false;
  return landingDraftIntroShown(
    draft.intro,
    useAuthStore.getState().profile?.userId ?? null,
  );
}

/** The localStorage tier trims only empty synced mirrors beyond this count. */
export const MAX_LOCAL_ADOPTED_LANDING_MIRRORS = 30;

// Defined outside the store to avoid an import cycle; re-exported for callers.
export { EMPTY_LANDING_DRAFT_CONTENT };

export interface LandingDraftWorkspaceSnapshot {
  readonly folders: ReadonlyArray<string>;
  readonly folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>;
  readonly primaryPath: string | null;
}

/**
 * What an install must be to count, when storage refuses its row. `"saved"`:
 * the row is taken back out and the install throws - for a caller that keeps
 * a saved source to retry from until the row is saved. `"in-memory"`: the row
 * stays, readable until the window closes, and the install throws - for a
 * caller whose source is already gone, so that row is the last copy there is.
 */
export type LandingDraftDurability = "saved" | "in-memory";

/** The row {@link LandingDraftStoreState.installLandingDraft} writes. */
export interface InstallLandingDraftInput {
  readonly id: string;
  readonly runSettingsKey?: string;
  readonly workspaceSeedPending?: boolean;
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly lastTouchedAt: number;
  readonly settings: ChatRunSettings | null;
  readonly accountFollowsDefault?: true;
  readonly workspace: LandingDraftWorkspaceSnapshot;
  readonly closed: boolean;
  /**
   * Where the draft's message goes, created with the draft in the same
   * write. Stamped with the signed-in account as `setDraftReturnedSandbox`
   * stamps it; a stored record keeps its own.
   */
  readonly returnedSandbox: ReturnedSandbox | StoredReturnedSandbox | null;
  /** As {@link LandingDraftTab.namedHostId}. */
  readonly namedHostId: string | null;
  /** As {@link LandingDraftTab.ruleHostId}. */
  readonly ruleHostId?: string;
  /** As {@link LandingDraftTab.keptWorkspace}. */
  readonly keptWorkspace?: LandingDraftWorkspaceSnapshot;
  readonly sandboxSetupOrigin?: SandboxSetupDraftOrigin;
  readonly sandboxSetupStage?: SandboxSetupDraftStage;
  readonly sandboxSetupFixFile?: SandboxSetupFixFile;
  /** As {@link LandingDraftTab.intro}: a message given back keeps its draft's marker. */
  readonly intro?: LandingDraftIntro;
  /** An Undo can expire while draft admission is checked. */
  readonly undoStillCurrent?: () => boolean;
  readonly durability: LandingDraftDurability;
  readonly displacedRecovery?: {
    readonly authority: DisplacedDraftRecovery;
    readonly clearRevision: number;
  };
}

interface OmittedLandingDraft {
  readonly id: string;
  readonly adoptionHostId: string;
  readonly closed: boolean | "requested";
  readonly closedOnThisDevice: boolean;
}

type PendingLandingView =
  | { readonly kind: "cached" }
  | { readonly kind: "host-closed"; readonly closed: boolean }
  | { readonly kind: "close-requested" };

function pendingViewAfterTabGesture(
  pendingView: PendingLandingView | undefined,
  local: boolean,
): PendingLandingView | undefined {
  // A device-local gesture can supersede a queued close while leaving the
  // owner's flag available to any unsent body edit.
  return local && pendingView?.kind !== "close-requested"
    ? pendingView
    : undefined;
}

export type GuardedLandingDraftWrite =
  | {
      readonly kind: "document";
      readonly content: JsonContent;
      readonly selection: DraftSelection | null;
    }
  | { readonly kind: "selection"; readonly selection: DraftSelection | null }
  | {
      readonly kind: "check";
      readonly content: JsonContent;
      readonly selection: DraftSelection | null;
    };

export interface GuardedLandingDraftWriteWitness {
  row: LandingDraftTab | null;
}

interface LandingDraftStoreState {
  readonly drafts: ReadonlyArray<LandingDraftTab>;
  /** Views whose bodies were outside the browser cache's offline budget. */
  readonly omittedDrafts: ReadonlyMap<string, OmittedLandingDraft>;
  readonly pendingLandingDraftId: string | null;
  readonly activeDraftId: string | null;
  /**
   * The draft THIS device's "New task" comes back to: the one it last minted
   * there or opened by hand. Never moved by a mirrored row, so a draft open
   * on another device is not it. Read only by the installed mobile app
   * (`resumableLandingDraftId`), whose one composer has no tab strip to pick
   * a draft from. Closing the draft here clears it; it may still name a row
   * closed or removed elsewhere, which reads as none.
   */
  readonly resumeDraftId: string | null;
  /**
   * Mints a fresh draft, sets it active and returns its id, on every shell:
   * its callers fill the draft they are handed, so it is never an existing
   * one. The mobile app's "New task" resumes a draft through
   * `resumableLandingDraftId` instead.
   */
  createDraft: (settings: ChatRunSettings | null) => string;
  /** Name `id` as the draft this device's "New task" comes back to. */
  setResumeDraft: (id: string) => void;
  /**
   * Coordinator-only stable-id source creation (restore/sync, landing
   * null-draft mount key stability) - explicit ids always mint, on every
   * shell. A new draft reads the composer's placement once for its workspace
   * and default settings; non-null settings are an explicit caller override.
   */
  createDraftWithId: (id: string, settings: ChatRunSettings | null) => string;
  /**
   * Give an unseeded draft (`isUnseededLandingDraft`) what `createDraftWithId`
   * would have given it had `hostId` been resolved at mint: that host's
   * last-run settings and folder bucket. True when it wrote. A host that
   * remembers nothing writes nothing, so the draft stays unseeded and nothing
   * is published for it.
   */
  seedUnseededDraft: (id: string, hostId: string | null) => boolean;
  /**
   * Mint `nextId` as a fresh, unadopted draft carrying `sourceId`'s content,
   * caret, settings, mode and workspace. A conflict copy keeps its source
   * independent. A foreign copy sets `supersedes` naming the
   * source. The fork rule for a foreign row: the copy adopts and publishes
   * through the normal path as this host's own row, and the source is
   * retired locally afterwards. False when the source is missing or
   * `nextId` already exists.
   */
  forkDraft: (
    source: string | { readonly preserve: string },
    nextId: string,
  ) => boolean;
  /**
   * Insert a start-task row for `id` carrying the given snapshot verbatim,
   * dirty (so the mirror adopts and publishes it) and unadopted, WITHOUT
   * touching `activeDraftId` - the stash migration installs many rows at
   * once and Undo restores one the user is not looking at, so neither may
   * hijack the composer. False when `id` is retired or already present.
   * When storage refuses the row, `durability` says whether it stays in memory;
   * a saved install is then false on the website, and throws elsewhere.
   *
   * Deliberately not `createDraftWithId` + `closeDraft`: that pair sets and
   * then clears the active draft, and fires an image reconcile between the
   * empty content and the real content.
   */
  installLandingDraft: (input: InstallLandingDraftInput) => boolean;
  /**
   * Put a start-task draft away. A non-empty draft is retained (`closed:
   * true`) and leaves the tab strip; an empty one is deleted so stray Cmd-N
   * tabs do not accumulate. If it was the active draft, clears
   * `activeDraftId`; strip-neighbor navigation in the close-flow handles
   * where the user lands.
   */
  closeDraft: (request: string | { readonly detachedDraftId: string }) => void;
  /**
   * Explicit destroy — local row plus host delete when adopted.
   * Submit/replace-with-epic also uses it. Close does not.
   */
  deleteDraft: (draft: string | { readonly pendingLaunchId: string }) => void;
  /**
   * Destroy the local row for a delete the HOST already performed. Same
   * removal as `deleteDraft` minus the outbound `drafts.delete`: routing one
   * back for a tombstone we are applying is a redundant request whose only
   * possible outcome is `deleted: false`.
   */
  applyHostDelete: (id: string) => void;
  /**
   * Ends the draft an edit made a copy of. One that the cloud's text covered
   * only leaves this browser, until its computer answers.
   */
  endForkedDraft: (id: string) => void;
  /**
   * A draft that the cloud's text covers leaves this browser without ending on
   * its computer. `false`, and nothing done, for any other.
   */
  leaveCoveredDraft: (id: string) => boolean;
  /**
   * Restore a retained draft to the tab strip (`closed: false`) and make
   * it active. The "open" action. No-op if id is not in the store.
   */
  openDraft: (id: string) => void;
  /**
   * Drop the local mirror of an adopted draft without deleting the host
   * row. LRU eviction uses this; user close uses `closeDraft`.
   */
  dropLocalMirror: (id: string) => void;
  /** Set the active draft without creating a new one. No-op if id not found or closed. */
  setActiveDraft: (id: string) => void;
  /** Clear the active draft when focus leaves the landing draft surface. */
  clearActiveDraft: () => void;
  /**
   * Replace a draft's full editor content + selection, bumping `lastTouchedAt`.
   * No-op when both content (by value) and selection are unchanged.
   */
  setDraftContent: (
    id: string,
    content: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  /**
   * Persists a caret move alone, bumping `lastTouchedAt` without touching or
   * comparing `content` - a selection-only echo must never re-serialize a
   * (possibly multi-megabyte inline-image) document the way `setDraftContent`
   * does.
   */
  setDraftSelection: (id: string, selection: DraftSelection | null) => void;
  /** The sourceCurrent callback is synchronous, cheap and free of notifications. */
  writeDraftForConsume: (
    expected: LandingDraftTab,
    write: GuardedLandingDraftWrite,
    sourceCurrent: () => boolean,
    witness: GuardedLandingDraftWriteWitness,
  ) => boolean;
  /** `current` must be synchronous, cheap and free of notifications. */
  consumeDraftForHandoff: (
    expected: LandingDraftTab,
    current: () => boolean,
    claim: DraftRuntimeConsumeClaim,
    witness: { consumed: boolean },
  ) => "consumed" | "veto";
  /** Update the run settings of a specific draft. No-op when id not found. */
  setDraftRunSelection: (
    id: string,
    settings: ChatRunSettings,
    followsDefault: boolean,
  ) => void;
  setDraftSettings: (id: string, settings: ChatRunSettings) => void;
  /** Local: nothing is published. */
  setDraftAccountFollowsDefault: (id: string, follows: boolean) => void;
  /**
   * Local: the draft stops naming the machine it was opened for
   * (`namedHostId`) and composes wherever the window places it, like any
   * other draft.
   */
  releaseDraftNamedHost: (id: string) => void;
  /**
   * Records, under the signed-in account, or forgets where the draft's
   * given-back message was going. Not an edit: nothing is published, and the
   * draft's place in the LRU stays.
   */
  setDraftReturnedSandbox: (
    id: string,
    returned: ReturnedSandbox | StoredReturnedSandbox | null,
  ) => void;
  /**
   * Marks the draft as the list's New task or New factory, or (`null`) makes
   * it a plain draft again. One write, so the marker is stored with the text.
   */
  setDraftIntro: (id: string, intro: LandingDraftIntro | null) => void;
  // Returns the paths EVICTED by the 50-folder cap (empty when nothing was
  // evicted) so callers can unstage any in-flight worktree intent for them.
  addDraftResolvedFolders: (
    id: string,
    folders: ReadonlyArray<WorkspaceFolderInfo>,
  ) => ReadonlyArray<string>;
  removeDraftFolder: (id: string, folderPath: string) => void;
  setDraftWorkspacePrimary: (id: string, folderPath: string) => void;
  /** Replace the draft workspace with one host's remembered folder bucket. */
  restoreDraftWorkspaceForHost: (id: string, hostId: string | null) => void;
  /**
   * Records where the draft's composer resolved to. A draft the rule moves to
   * a sandbox takes that sandbox's folders and keeps its own aside until it
   * is on a computer again.
   */
  settleDraftPlacement: (
    id: string,
    placement: {
      readonly hostId: string;
      /** `newBotHost` chose it, and it does not serve the app. */
      readonly byRule: boolean;
    },
  ) => void;
}

export const LANDING_DRAFT_PERSIST_KEY = persistKey(STORE_KEYS.landingDraft);
let browserOwner = useAuthStore.getState().contextMetadata?.userId ?? null;
let browserLifetime = availablePhoneDraftLifetime();
let failedWriteOwner: string | null = null;
const MAX_DRAFT_WORKSPACE_FOLDERS = 50;

let projectedLandingLineage: LandingDraftLineage = {};
let pendingLandingLineage: LandingDraftLineageEdit[] = [];

function publishLandingLineage(edit: LandingDraftLineageEdit): void {
  projectedLandingLineage = applyLandingDraftLineageEdits(
    projectedLandingLineage,
    [edit],
  );
  pendingLandingLineage.push(edit);
  sendLandingLineageEdits();
}

function sendLandingLineageEdits(): void {
  if (desktopProjectionBridge === null || pendingLandingLineage.length === 0)
    return;
  const edits = pendingLandingLineage.splice(0);
  void desktopProjectionBridge.update({ landingLineageEdits: edits });
}

export function offerDesktopLandingUndo(
  draft: Pick<LandingDraftTab, "id" | "ownershipEpoch">,
): {
  readonly cancel: () => void;
  readonly restore: (restoredId: string) => void;
  readonly finish: () => void;
} {
  const undoOfferId = uuidv4();
  const lifetime = captureAccountWriteLifetime();
  const owner = useAuthStore.getState().contextMetadata?.userId ?? null;
  const publish = (change: LandingDraftLineageEdit): void => {
    if (
      accountWriteLifetimeCurrent(lifetime) &&
      (useAuthStore.getState().contextMetadata?.userId ?? null) === owner
    )
      publishLandingLineage(change);
  };
  const ownershipEpoch = draft.ownershipEpoch ?? null;
  const edit = { draftId: draft.id, ownershipEpoch, undoOfferId };
  publishLandingLineage({ kind: "offer-undo", ...edit });
  return {
    cancel: () => publish({ kind: "cancel-undo", ...edit }),
    restore: (restoredId) =>
      publish({
        kind: "link",
        predecessor: draft.id,
        draftId: restoredId,
        ownershipEpoch,
        undoOfferId,
      }),
    // finish-undo only retires the offer it names, so it cannot write into another account.
    finish: () => publishLandingLineage({ kind: "finish-undo", ...edit }),
  };
}

let localPersistenceEnabled = true;
let desktopProjectionBridge: DesktopPerWindowProjectionBridge | null = null;
let applyingDesktopProjection = false;
// A guarded handoff leaves its one source removal to main's verified update.
const stagedProjectionRemovals = new Set<LandingDraftTab>();
let hasAppliedDesktopProjection = false;
/**
 * The last clear of local app state this window's landing drafts went
 * through, as main's projections or a clear heard here name it.
 */
let landingClearFence = 0;
type LandingDraftEdit = NonNullable<
  DesktopPerWindowStatePatch["landingDraftEdits"]
>[number];
const appliedLandingRecoveries = new Map<
  string,
  Extract<LandingDraftEdit, { kind: "confirm-recovery" }>
>();
/**
 * Draft ids whose image-handoff adoption has been attempted this session.
 * Deliberately NOT "first projection only": adoption must run for whichever
 * projection first carries a given draft, and nothing guarantees that is the
 * first projection overall (subscription order vs the seeded snapshot is an
 * ordering fact, not an invariant). Adoption is already self-gating on
 * locally-missing hashes; this set only stops per-draft re-probing.
 */
const imageAdoptionAttemptedDraftIds = new Set<string>();

/**
 * Whether `draft` may be the New task a press opens: one already marked,
 * synced or not, or one the mirror never took. An unmarked mirrored draft may
 * be open on another device as well, so a New task opened over it takes a
 * fresh draft instead.
 */
export function landingDraftMayTakeMarker(draft: {
  readonly intro?: LandingDraftIntro;
  readonly adoption: LandingDraftAdoption;
  readonly origin: "own" | "replica" | null;
}): boolean {
  return (
    draft.intro !== undefined ||
    (draft.adoption.state === "unadopted" && draft.origin !== "replica")
  );
}

/**
 * A draft the installed mobile app's New task or New factory does not take
 * over: nothing of the person's in it or on its way into it (an unwritten
 * edit, an upload, a send), and held by the mirror. The press opens a fresh
 * draft instead (`landingDraftMayTakeMarker`). One with the person's work in
 * it is resumed as it is and not marked.
 */
export function landingDraftLeftToMirror(draft: LandingDraftTab): boolean {
  return (
    !landingDraftMayTakeMarker(draft) &&
    isLandingDraftEmpty(draft) &&
    !draftRuntimeRegistry.workInFlight(draft.id)
  );
}

function parseIntroField(value: unknown): Pick<LandingDraftTab, "intro"> {
  return introFieldOf(parseLandingDraftIntro(value) ?? undefined);
}

type SandboxSetupFields = Pick<
  LandingDraftTab,
  "sandboxSetupOrigin" | "sandboxSetupStage" | "sandboxSetupFixFile"
>;

/** The sandbox setup fields a draft carries, each absent when it has none. */
function sandboxSetupFieldsOf(source: SandboxSetupFields): SandboxSetupFields {
  return {
    ...(source.sandboxSetupOrigin === undefined
      ? {}
      : { sandboxSetupOrigin: source.sandboxSetupOrigin }),
    ...(source.sandboxSetupStage === undefined
      ? {}
      : { sandboxSetupStage: source.sandboxSetupStage }),
    ...(source.sandboxSetupFixFile === undefined
      ? {}
      : { sandboxSetupFixFile: source.sandboxSetupFixFile }),
  };
}

type PlacementFields = Pick<LandingDraftTab, "ruleHostId" | "keptWorkspace">;

/** Where the rule put a draft, each field absent when it has none. */
function placementFieldsOf(source: PlacementFields): PlacementFields {
  return {
    ...(source.ruleHostId === undefined
      ? {}
      : { ruleHostId: source.ruleHostId }),
    ...(source.keptWorkspace === undefined
      ? {}
      : { keptWorkspace: source.keptWorkspace }),
  };
}

function parsePlacementFields(raw: {
  readonly ruleHostId?: unknown;
  readonly keptWorkspace?: unknown;
}): PlacementFields {
  const ruleHostId = parseNamedHostId(raw.ruleHostId);
  return {
    ...(ruleHostId === null ? {} : { ruleHostId }),
    ...(isRecord(raw.keptWorkspace)
      ? {
          keptWorkspace: parseLandingDraftWorkspaceSnapshot(raw.keptWorkspace),
        }
      : {}),
  };
}

function projectPlacementFields(
  draft: PlacementFields,
): Pick<DesktopPerWindowLandingDraft, "ruleHostId" | "keptWorkspace"> {
  const { keptWorkspace, ...rest } = placementFieldsOf(draft);
  return keptWorkspace === undefined
    ? rest
    : {
        ...rest,
        keptWorkspace: landingDraftWorkspaceToDesktopValue(keptWorkspace),
      };
}

/** `intro` as a draft's field: absent when the draft has none. */
function introFieldOf(
  intro: LandingDraftIntro | undefined,
): Pick<LandingDraftTab, "intro"> {
  return intro === undefined ? {} : { intro };
}

/**
 * The persisted payload `value` split in two: its rows with a marker
 * (`intro`) go under {@link deviceOnlyDraftsKey}, the rest stay. `null` for
 * the device-only half when there are none. A payload that does not read as
 * one is left whole.
 */
function splitDeviceOnlyDrafts(value: string): {
  readonly shared: string;
  readonly deviceOnly: string | null;
} {
  const parsed: unknown = JSON.parse(value);
  if (
    !isRecord(parsed) ||
    !isRecord(parsed.state) ||
    !Array.isArray(parsed.state.drafts)
  ) {
    return { shared: value, deviceOnly: null };
  }
  const rows: readonly unknown[] = parsed.state.drafts;
  const deviceOnly = rows.filter(
    (row) => isRecord(row) && row.intro !== undefined,
  );
  return {
    shared: JSON.stringify({
      ...parsed,
      state: {
        ...parsed.state,
        drafts: rows.filter((row) => !deviceOnly.includes(row)),
      },
    }),
    deviceOnly: deviceOnly.length === 0 ? null : JSON.stringify(deviceOnly),
  };
}

function rowId(row: unknown): string | null {
  return isRecord(row) && typeof row.id === "string" ? row.id : null;
}

/**
 * The drafts' payload with the device-only rows put back in its list. A draft
 * in both keys (a write that stopped half way) is a marked one: its private
 * copy wins and the shared copy is dropped, so it keeps its marker.
 */
function joinDeviceOnlyDrafts(
  shared: string | null,
  deviceOnly: string | null,
): string | null {
  if (deviceOnly === null) return shared;
  const parsedRows: unknown = JSON.parse(deviceOnly);
  if (!Array.isArray(parsedRows)) return shared;
  const rows: readonly unknown[] = parsedRows;
  const privateIds = new Set(rows.map(rowId));
  const parsed: unknown = shared === null ? null : JSON.parse(shared);
  const payload = isRecord(parsed)
    ? parsed
    : { state: {}, version: CURRENT_PERSIST_VERSION };
  const state = isRecord(payload.state) ? payload.state : {};
  const held: readonly unknown[] = Array.isArray(state.drafts)
    ? state.drafts
    : [];
  return JSON.stringify({
    ...payload,
    state: {
      ...state,
      drafts: [
        ...held.filter((row) => {
          const id = rowId(row);
          return id === null || !privateIds.has(id);
        }),
        ...rows,
      ],
    },
  });
}

function ownsBrowserBucket(name: string): boolean {
  return (
    localPersistenceEnabled &&
    !applyingDesktopProjection &&
    browserOwner !== null &&
    (!isWebApp() ||
      (browserLifetime !== null &&
        browserLifetime === availablePhoneDraftLifetime())) &&
    name === landingDraftKey(browserOwner) &&
    !accountPreferencesServedByMainProcess()
  );
}

function readDraftEntry(name: string): string | null {
  return joinDeviceOnlyDrafts(
    window.localStorage.getItem(name),
    window.localStorage.getItem(deviceOnlyDraftsKey(name)),
  );
}

function entryRows(value: string | null): readonly unknown[] {
  const parsed: unknown = value === null ? null : JSON.parse(value);
  return isRecord(parsed) &&
    isRecord(parsed.state) &&
    Array.isArray(parsed.state.drafts)
    ? parsed.state.drafts
    : [];
}

function entryState(value: string | null): Record<string, unknown> {
  const parsed: unknown = value === null ? null : JSON.parse(value);
  return isRecord(parsed) && isRecord(parsed.state) ? parsed.state : {};
}

/**
 * `own` with what the shared entry kept beside its rows: the host drafts it
 * listed without a cached row, and its selection when that draft is adopted.
 */
function withSharedView(
  own: string | null,
  shared: string | null,
  adopted: ReadonlySet<string | null>,
): { readonly value: string; readonly carried: boolean } {
  const into = entryState(own);
  const from = entryState(shared);
  const listed = (state: Record<string, unknown>): readonly unknown[] =>
    Array.isArray(state.omittedDrafts) ? state.omittedDrafts : [];
  const known = new Set([...entryRows(own), ...listed(into)].map(rowId));
  const added = listed(from).filter((row) => !known.has(rowId(row)));
  const pick = (key: string): unknown =>
    into[key] ?? (adopted.has(rowId({ id: from[key] })) ? from[key] : null);
  return {
    value: JSON.stringify({
      version: CURRENT_PERSIST_VERSION,
      state: {
        ...into,
        omittedDrafts: [...listed(into), ...added],
        activeDraftId: pick("activeDraftId"),
        resumeDraftId: pick("resumeDraftId"),
        // Nothing says the adopted rows are tabs the person opened, so the
        // load keeps one draft open (`keepingOneDraftOpen`).
        severalDraftTabs:
          adopted.size === 0 ? into.severalDraftTabs : undefined,
      },
    }),
    carried: added.length > 0,
  };
}

/** The account a row names: its New task mark, else its returned sandbox's. */
function rowAccount(row: unknown): unknown {
  if (!isRecord(row)) return null;
  const intro = isRecord(row.intro) ? row.intro.accountId : null;
  const returned = isRecord(row.returnedSandbox)
    ? row.returnedSandbox.userId
    : null;
  return intro ?? returned ?? null;
}

function writeDraftEntry(name: string, value: string): void {
  const { shared, deviceOnly } = splitDeviceOnlyDrafts(value);
  if (deviceOnly !== null) {
    window.localStorage.setItem(deviceOnlyDraftsKey(name), deviceOnly);
    window.localStorage.setItem(name, shared);
    return;
  }
  window.localStorage.setItem(name, shared);
  window.localStorage.removeItem(deviceOnlyDraftsKey(name));
}

function remainingSharedEntry(
  sharedState: Record<string, unknown>,
  left: readonly unknown[],
): string {
  const leftIds = new Set(left.map(rowId));
  const keepId = (key: string): unknown => {
    const id = rowId({ id: sharedState[key] });
    return id !== null && leftIds.has(id) ? sharedState[key] : null;
  };
  return JSON.stringify({
    version: CURRENT_PERSIST_VERSION,
    state: {
      ...sharedState,
      drafts: left,
      omittedDrafts: [],
      activeDraftId: keepId("activeDraftId"),
      resumeDraftId: keepId("resumeDraftId"),
    },
  });
}

function restoreStorageSlot(key: string, raw: string | null): void {
  try {
    if (raw === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, raw);
  } catch {
    // Best-effort rollback under full storage; throw the primary error below.
  }
}

function rollbackOwnBucket(name: string, own: string | null): void {
  try {
    if (own !== null) {
      writeDraftEntry(name, own);
    } else {
      window.localStorage.removeItem(name);
      window.localStorage.removeItem(deviceOnlyDraftsKey(name));
    }
  } catch {
    // Best-effort rollback under full storage; throw the primary error below.
  }
}

function pendingCloseOmittedIds(
  state: Record<string, unknown>,
): readonly string[] {
  if (!Array.isArray(state.omittedDrafts)) return [];
  const ids: string[] = [];
  for (const row of state.omittedDrafts) {
    if (isRecord(row) && row.closed === "requested") {
      const id = rowId(row);
      if (id !== null) ids.push(id);
    }
  }
  return ids;
}

// Every account shared one entry before entries were per account. Its rows
// with this account's mark or none land here by id before they leave it, so a
// pass repeated or cut short between the writes makes no second copy.
function adoptSharedLandingDrafts(name: string): void {
  const shared = LANDING_DRAFT_PERSIST_KEY;
  const sharedDeviceKey = deviceOnlyDraftsKey(shared);
  const rawShared = window.localStorage.getItem(shared);
  const rawSharedDevice = window.localStorage.getItem(sharedDeviceKey);
  const sharedEntry = joinDeviceOnlyDrafts(rawShared, rawSharedDevice);
  if (sharedEntry === null) return;
  const rows = entryRows(sharedEntry);
  const sharedState = entryState(sharedEntry);
  const sharedOmitted = sharedState.omittedDrafts;
  if (
    rows.length === 0 &&
    (!Array.isArray(sharedOmitted) || sharedOmitted.length === 0)
  )
    return;
  const own = readDraftEntry(name);
  const closingOmitted = pendingCloseOmittedIds(entryState(own));
  const closingOmittedIds = new Set<string | null>(closingOmitted);
  const held = new Set([...entryRows(own).map(rowId), ...closingOmitted]);
  const taken = rows.filter((row) =>
    [null, browserOwner].some((account) => account === rowAccount(row)),
  );
  const fresh = taken.filter((row) => !held.has(rowId(row)));
  const adoptedIds = new Set(
    taken.filter((row) => !closingOmittedIds.has(rowId(row))).map(rowId),
  );
  const view = withSharedView(own, sharedEntry, adoptedIds);
  const merged = joinDeviceOnlyDrafts(view.value, JSON.stringify(fresh));
  let wroteOwn = false;
  if ((fresh.length > 0 || view.carried) && merged !== null) {
    writeDraftEntry(name, merged);
    wroteOwn = true;
  }
  const takenRows = new Set(taken);
  const left = rows.filter((row) => !takenRows.has(row));
  try {
    if (left.length > 0) {
      writeDraftEntry(shared, remainingSharedEntry(sharedState, left));
    } else {
      window.localStorage.removeItem(shared);
      window.localStorage.removeItem(sharedDeviceKey);
    }
  } catch (error) {
    if (wroteOwn) rollbackOwnBucket(name, own);
    restoreStorageSlot(sharedDeviceKey, rawSharedDevice);
    restoreStorageSlot(shared, rawShared);
    throw error;
  }
}

/** `draft` as it is written: no base64, and nothing about this tab. */
function landingDraftRow({
  closedOnThisDevice: _closedOnThisDevice,
  ...draft
}: LandingDraftTab): LandingDraftRow {
  return {
    ...draft,
    localContentGeneration: persistedContentGeneration(draft),
    ...persistedLandingFields(draft),
  };
}

function persistedLandingFields(
  draft: LandingDraftRow,
): Pick<LandingDraftRow, "settings" | "content" | "selection"> {
  return {
    settings:
      draft.settings === null
        ? null
        : chatRunSettingsSchemaPreUltracode.parse(draft.settings),
    ...stripBase64ImageNodesWithSelection(draft.content, draft.selection),
  };
}

/** The website's saved drafts: an entry each, shared by its browser tabs. */
const landingDraftRows = new LandingDraftRows(landingDraftRow, (row) => {
  const draft = parsePersistedLandingDrafts([row]).at(0);
  if (draft !== undefined && browserOwner !== null)
    leaveOverwrittenCloudText(browserOwner, draft);
});
/** Another tab's row is going into the store, which must not save it back. */
let takingInRow = false;

/** The website's entries as one payload. Which of them is open is the window's. */
function readLandingRows(name: string): string {
  return JSON.stringify({
    version: CURRENT_PERSIST_VERSION,
    state: {
      drafts: landingDraftRows
        .read(name)
        .map(({ row }) => ({ ...row, closedOnThisDevice: true })),
    },
  });
}

/**
 * The one place that writes the website's start-page drafts. It never throws:
 * a draft that does not fit stays in this tab, its person is told, and it is
 * tried again with the next change. {@link landingDraftIsSaved} tells a step
 * that ends another copy of the text whether it may.
 */
function writeLandingRows(name: string, owner: string): void {
  const { drafts } = useLandingDraftStore.getState();
  let refused: ReadonlyArray<LandingDraftTab> = [];
  try {
    landingDraftRows.save(name, drafts);
    failedWriteOwner = null;
  } catch (error) {
    failedWriteOwner = owner;
    refused = drafts.filter(holdsRefusedText);
    for (const { id } of drafts.filter(computerHasRefused))
      landingDraftRows.dropOutdated(name, id);
    appLogger.warn("[landing-draft] storage refused a draft", {
      error: describeLogError(error),
    });
  }
  setRefusedTexts({
    source: "start-page",
    owner,
    texts: refused.flatMap((draft) => refusedText(name, draft)),
    save: () => {
      if (browserOwner !== owner) return false;
      useLandingDraftStore.setState((state) => state);
      return true;
    },
  });
}

function refusedText(
  name: string,
  draft: LandingDraftTab,
): readonly RefusedText[] {
  const unsaved = landingDraftRows.unsaved(draft);
  if (unsaved === null) return [];
  const key = landingDraftRowKey(name, draft.id, draft.intro !== undefined);
  return [
    {
      key,
      text: unsaved.text,
      box: { id: key, content: draft.content, annotations: 0 },
    },
  ];
}

/** Nothing here is newer than what the draft's computer has confirmed. */
function computerHas(draft: LandingDraftTab): boolean {
  return (
    draft.adoption.state === "adopted" &&
    draft.generation <= draft.syncedGeneration
  );
}

function computerHasRefused(draft: LandingDraftTab): boolean {
  return computerHas(draft) && landingDraftRows.unsaved(draft) !== null;
}

/** Text that is only in this page: no saved row and no computer has it. */
function holdsRefusedText(draft: LandingDraftTab): boolean {
  return (
    !isEmptyLandingDraftContent(draft.content) &&
    !computerHas(draft) &&
    landingDraftRows.unsaved(draft) !== null
  );
}

/** A saved install is only kept once storage has it. */
function installIsKept({
  id,
  durability,
}: Pick<InstallLandingDraftInput, "id" | "durability">): boolean {
  return durability !== "saved" || landingDraftIsSaved(id);
}

/**
 * Whether storage has the text that the store holds of draft `id`. Asked before
 * another copy of it goes. Off the website a refused write throws instead.
 */
export function landingDraftIsSaved(id: string): boolean {
  if (!isWebApp()) return true;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  return draft !== undefined && landingDraftRows.unsaved(draft) === null;
}

const landingDraftStorage: StateStorage = {
  getItem: (name) => {
    if (!ownsBrowserBucket(name)) return null;
    if (isWebApp()) return readLandingRows(name);
    try {
      adoptSharedLandingDrafts(name);
    } catch (error) {
      // An unreadable shared entry must not keep this account's drafts away.
      appLogger.warn("[landing-draft] shared drafts were not adopted", {
        error: describeLogError(error),
      });
    }
    return readDraftEntry(name);
  },
  // Ordered to fail toward privacy and toward keeping text. Device-only rows
  // are written to their own key FIRST, and only then the shared key without
  // them: a failed private write leaves both keys as they were, so nothing
  // typed under a marker reaches the shared key. As every failed persist
  // write does, it throws out of the store's `set`, whose state is already in
  // memory, and the next change writes the whole payload again. With none
  // left, the shared key is written first and the private key removed after;
  // a failed removal leaves rows that `joinDeviceOnlyDrafts` still reads as
  // private. A row leaves the private key only as its task lands, and that
  // landing deletes the row next.
  setItem: (name, value) => {
    if (!ownsBrowserBucket(name) || takingInRow) return;
    if (isWebApp() && browserOwner !== null) {
      writeLandingRows(name, browserOwner);
      return;
    }
    try {
      writeDraftEntry(name, value);
      if (failedWriteOwner === browserOwner) failedWriteOwner = null;
    } catch (error) {
      failedWriteOwner = browserOwner;
      throw error;
    }
  },
  removeItem: (name) => {
    if (!ownsBrowserBucket(name)) return;
    window.localStorage.removeItem(name);
    window.localStorage.removeItem(deviceOnlyDraftsKey(name));
  },
};

// A failed localStorage write can leave the new body in memory without the
// matching mirror notification. The pending runtime write holds this key.
const failedLandingDraftWrites = new WeakMap<JsonContent, Set<string>>();

function recordFailedLandingDraftWrite(
  content: JsonContent,
  draftId: string,
): void {
  const failed = failedLandingDraftWrites.get(content) ?? new Set<string>();
  failed.add(draftId);
  failedLandingDraftWrites.set(content, failed);
}

/** `row` is the only row with its ID in `drafts`. */
function holdsExactLandingRow(
  drafts: ReadonlyArray<LandingDraftTab>,
  row: LandingDraftTab,
): boolean {
  const matches = drafts.filter((draft) => draft.id === row.id);
  return matches.length === 1 && matches[0] === row;
}

/**
 * A guarded consume write may go: neither body has a failed write pending,
 * and a check finds the row's body and selection unchanged.
 */
function consumeWriteAdmitted(
  expected: LandingDraftTab,
  write: GuardedLandingDraftWrite,
  content: JsonContent,
  changedSelection: boolean,
): boolean {
  if (
    failedLandingDraftWrites.get(content)?.has(expected.id) === true ||
    failedLandingDraftWrites.get(expected.content)?.has(expected.id) === true
  )
    return false;
  return (
    write.kind !== "check" ||
    (sameJsonContent(expected.content, write.content) && !changedSelection)
  );
}

/** Mark the write failed when the edit notice throws while the row still stands. */
function notifyConsumedContentEdit(
  draftId: string,
  content: JsonContent,
  stillWritten: () => boolean,
): void {
  try {
    notifyDraftLocalEdit(draftId);
  } catch (error) {
    if (stillWritten()) recordFailedLandingDraftWrite(content, draftId);
    throw error;
  }
}

function retryFailedLandingDraftWrite(
  draft: LandingDraftTab,
  content: JsonContent,
  selection: DraftSelection | null,
  failedWrites: Set<string>,
): void {
  const { id } = draft;
  if (landingDraftIsRetired(id)) {
    failedWrites.delete(id);
    return;
  }
  if (draft.content !== content) {
    // A newer body has replaced this write. If it also failed, retry that body;
    // otherwise its own successful write already won.
    if (failedLandingDraftWrites.get(draft.content)?.has(id))
      useLandingDraftStore
        .getState()
        .setDraftContent(id, draft.content, draft.selection);
    failedWrites.delete(id);
    return;
  }
  if (!sameDraftSelection(draft.selection, selection))
    useLandingDraftStore.getState().setDraftSelection(id, selection);
  else useLandingDraftStore.setState((state) => state);
  failedWrites.delete(id);
  const current = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === id);
  if (
    current?.content === content &&
    current.generation > current.syncedGeneration
  )
    notifyDraftLocalEdit(id);
}

function setLandingDraftLocalPersistenceEnabled(enabled: boolean): void {
  localPersistenceEnabled = enabled;
}

export function setLandingDraftDesktopProjectionBridge(
  bridge: DesktopPerWindowProjectionBridge | null,
): void {
  if (desktopProjectionBridge !== bridge) {
    appliedLandingRecoveries.clear();
    forgetSiblingDeliveries();
    stopRetirements?.();
    stopRetirements =
      bridge === null
        ? null
        : useLandingDraftRetirements.subscribe(({ retiredIds }) => {
            if (!retiredIds) return;
            for (const { id } of useLandingDraftStore.getState().drafts)
              if (retiredIds.has(id)) holdDeliveredSibling(id);
          });
  }
  desktopProjectionBridge = bridge;
  if (bridge === null) {
    projectedLandingLineage = {};
    pendingLandingLineage = [];
  } else {
    sendLandingLineageEdits();
  }
  hasAppliedDesktopProjection = false;
  imageAdoptionAttemptedDraftIds.clear();
  setLandingDraftLocalPersistenceEnabled(bridge === null);
  if (bridge !== null && useLandingDraftStore.getState().omittedDrafts.size > 0)
    useLandingDraftStore.setState({ omittedDrafts: new Map() });
}

/** Main's copy of this window's landing drafts, brought up to date. */
export function flushLandingDraftProjection(): Promise<void> {
  if (desktopProjectionBridge !== null) return desktopProjectionBridge.flush();
  return accountPreferencesServedByMainProcess()
    ? Promise.reject(new Error("The desktop draft projection is unavailable"))
    : Promise.resolve();
}

export function landingDraftsUseDesktopProjection(): boolean {
  return desktopProjectionBridge !== null;
}

function projectionClearRevision(snapshot: DesktopPerWindowSnapshot): number {
  return snapshot.landingAccountChanged === true &&
    snapshot.landingAdmissionId === undefined &&
    snapshot.landingDrafts.length === 0
    ? Math.max(snapshot.landingClearRevision ?? 0, landingClearFence)
    : (snapshot.landingClearRevision ?? 0);
}

function resetLandingDraftsForAccountChange(): void {
  forgetSiblingDeliveries();
  applyingDesktopProjection = true;
  try {
    projectedLandingLineage = {};
    pendingLandingLineage = [];
    appliedLandingRecoveries.clear();
    imageAdoptionAttemptedDraftIds.clear();
    draftRuntimeRegistry.clearAll();
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
    hasAppliedDesktopProjection = false;
  } finally {
    applyingDesktopProjection = false;
  }
}

/**
 * Apply a projection that names only what changed: removed, restored or
 * re-owned drafts. Returns false for a full projection, which hydrates.
 */
function applyLandingDraftProjectionDelta(
  snapshot: DesktopPerWindowSnapshot,
): boolean {
  if (snapshot.landingAccountChanged === true) return false;
  const {
    landingDraftsRemoved: removed,
    landingDraftsRestored: restored,
    landingRecoveryUpgrades: upgrades,
  } = snapshot;
  if (
    removed !== undefined ||
    (hasAppliedDesktopProjection &&
      (restored !== undefined || upgrades !== undefined))
  ) {
    // A delivery notice may be the only projection carrying another draft's upgrade.
    for (const draftId of removed ?? [])
      removeProjectedLandingDraftCopy(draftId);
    noteSiblingHandoff(snapshot);
    const ids = new Set(restored);
    if (hasAppliedDesktopProjection && upgrades !== undefined) {
      for (const draftId of Object.keys(upgrades)) ids.add(draftId);
    }
    if (ids.size > 0)
      applyRestoredLandingDrafts(
        snapshot,
        ids,
        snapshot.landingDraftsRestoredIfMissing === true,
      );
    return true;
  }
  if (snapshot.landingDraftOwnershipChange !== undefined) {
    applyLandingDraftOwnershipChange(
      snapshot,
      snapshot.landingDraftOwnershipChange,
    );
    return true;
  }
  return false;
}

export function applyLandingDraftDesktopProjection(
  snapshot: DesktopPerWindowSnapshot,
): void {
  const clearRevision = projectionClearRevision(snapshot);
  // Made before a clear this window has already emptied its drafts for.
  if (clearRevision < landingClearFence) return;
  if (snapshot.landingAccountChanged === true)
    resetLandingDraftsForAccountChange();
  if (clearRevision > landingClearFence) {
    // Main names a clear only once every landing draft from before it is
    // gone from its copy, so this window empties its own drafts here, as the
    // clear's notice would, and that notice finds the clear applied.
    applyingDesktopProjection = true;
    try {
      emptyForClear(clearRevision);
    } finally {
      applyingDesktopProjection = false;
    }
  }
  if (snapshot.landingDraftLineage !== undefined) {
    projectedLandingLineage = {
      ...projectedLandingLineage,
      ...snapshot.landingDraftLineage,
    };
  }
  if (snapshot.landingDraftLineageOnly === true) return;
  useLandingDraftStore.setState((state) => {
    const pendingLandingDraftId = snapshot.pendingLandingDraftId ?? null;
    return state.pendingLandingDraftId === pendingLandingDraftId
      ? state
      : { pendingLandingDraftId };
  });
  if (applyLandingDraftProjectionDelta(snapshot)) return;
  hydrateLandingDraftDesktopProjection(snapshot, clearRevision);
}

function hydrateLandingDraftDesktopProjection(
  snapshot: DesktopPerWindowSnapshot,
  clearRevision: number,
): void {
  const drafts = uniqueLandingDrafts(readProjectedDrafts(snapshot));
  const currentState = useLandingDraftStore.getState();
  const activeDraftId = readProjectedActiveDraftId(snapshot, drafts);
  // [B1] Empty-inbound clobber guard. The FIRST desktop projection is always
  // authoritative, even when empty: pre-hydration in-memory drafts may be stale
  // localStorage state from an earlier web-mode run. After that hydrate, landing
  // drafts are per-window and this window's live in-memory state is authoritative,
  // so a later EMPTY inbound snapshot must not replace NON-EMPTY live drafts.
  // Left unguarded, a spurious clear (registry churn) would wipe an alive draft
  // AND — via `markLandingDraftsReady` → reconcile with now-empty roots — reap
  // its persisted image bytes. Re-project the in-memory truth outbound so disk
  // reconverges, and do NOT flip the ready gate on this bad later inbound (its
  // roots are wrong).
  if (
    hasAppliedDesktopProjection &&
    drafts.length === 0 &&
    currentState.drafts.length > 0
  ) {
    projectLandingDraftsToDesktop(currentState, null);
    return;
  }
  applyingDesktopProjection = true;
  // try/finally so a throw in setState/equality can never leave the flag stuck
  // `true` — which would permanently suppress all outbound projections.
  try {
    useLandingDraftStore.setState((state) => {
      if (
        state.activeDraftId === activeDraftId &&
        areLandingDraftsEqual(state.drafts, drafts)
      ) {
        return state;
      }
      return {
        drafts,
        activeDraftId,
      };
    });
  } finally {
    applyingDesktopProjection = false;
  }
  if (!hasAppliedDesktopProjection) reconcileKeptLandingCopies();
  hasAppliedDesktopProjection = true;
  // A draft MOVED here from another window arrives with hash-only content
  // whose bytes live in the SOURCE window's partition; the source staged them
  // in a per-draft handoff DB before the move. Adoption is self-gating (it
  // only opens the handoff when a hash is actually missing locally), so this
  // is a no-op for ordinary restores; the attempted-set just keeps it to one
  // probe per draft per session. A FAILED probe releases its entry: an
  // IndexedDB read that lost to a transient error must be retried on the next
  // projection, otherwise a moved draft's images stay unavailable for the rest
  // of the session even though the handoff is still sitting there.
  for (const draft of drafts) {
    adoptProjectedLandingImages(draft);
    const upgrade = snapshot.landingRecoveryUpgrades?.[draft.id];
    if (
      upgrade !== undefined &&
      landingDraftContentFingerprint(draft.content) === upgrade.fingerprint
    ) {
      if (snapshot.landingAccountChanged === true) {
        const lifetime = captureAccountWriteLifetime();
        queueMicrotask(() => {
          const current = useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === draft.id);
          if (
            accountWriteLifetimeCurrent(lifetime) &&
            current !== undefined &&
            landingDraftContentFingerprint(current.content) ===
              upgrade.fingerprint
          )
            confirmLandingRecovery(draft.id, upgrade.token, clearRevision);
        });
      } else confirmLandingRecovery(draft.id, upgrade.token, clearRevision);
    }
  }
  // [B2] A non-empty authoritative snapshot confirms the landing roots are real,
  // so the GC's deleting sweep may run (reaping genuine orphans) without risking
  // freshly-restored bytes.
  if (drafts.length > 0) markLandingDraftsAuthoritativeNonEmpty();
  // [C1] Desktop drafts arrive asynchronously over IPC, so the orphan sweep is
  // gated until they do: the FIRST projection means the draft set is now known.
  markLandingDraftsReady();
}

function adoptProjectedLandingImages(draft: LandingDraftTab): void {
  if (imageAdoptionAttemptedDraftIds.has(draft.id)) return;
  imageAdoptionAttemptedDraftIds.add(draft.id);
  void adoptDraftImageHandoff(draft.id, draftImageHashes(draft.content)).catch(
    (error: unknown) => {
      imageAdoptionAttemptedDraftIds.delete(draft.id);
      appLogger.warn("[landing-draft] draft-move image adoption failed", {
        draftId: draft.id,
        error: loggableDesktopStateIpcError(error),
      });
    },
  );
}

/**
 * Drafts main let back into a window that already shows its own: they are
 * added, and what the window shows and edits stays as it is.
 */
function confirmLandingRecovery(
  draftId: string,
  token: string,
  clearRevision: number,
): void {
  if (desktopProjectionBridge === null || clearRevision !== landingClearFence)
    return;
  const confirmation = {
    kind: "confirm-recovery",
    draftId,
    token,
    clearRevision,
  } as const;
  appliedLandingRecoveries.set(draftId, confirmation);
  void desktopProjectionBridge.update({ landingDraftEdits: [confirmation] });
}

/**
 * The live fallback still holds the content the upgrade replaces, and the
 * draft's runtime took the upgrade.
 */
function recoveryUpgradeApplies(
  current: LandingDraftTab | undefined,
  draft: LandingDraftTab,
  upgrade: LandingRecoveryUpgrade,
  clearRevision: number,
): current is LandingDraftTab {
  return (
    current !== undefined &&
    !hasLandingEditorEdit(current.localContentEditId) &&
    landingDraftContentFingerprint(current.content) ===
      upgrade.previousFingerprint &&
    draftRuntimeRegistry.applyRecoveryUpgrade(
      draft.id,
      upgrade.previousFingerprint,
      draft.content,
      () => confirmLandingRecovery(draft.id, upgrade.token, clearRevision),
    )
  );
}

/**
 * A restored row replaces a live draft only when it carries the edit this
 * window retained for it.
 */
function keepsLiveDraft(
  current: LandingDraftTab | undefined,
  restoredEdit: boolean,
  onlyIfMissing: boolean,
): boolean {
  if (current === undefined) return false;
  return (
    onlyIfMissing ||
    !restoredEdit ||
    current.retainedContentEditId !== (current.localContentEditId ?? null)
  );
}

// Closing the destination can return a moved row before the forward notice.
// Keep the old writer on its own epoch until the reply settles it.
function deferClosedDraftRestore(
  snapshot: DesktopPerWindowSnapshot,
  draft: LandingDraftTab,
  current: LandingDraftTab | undefined,
  onlyIfMissing: boolean,
): boolean {
  return (
    !onlyIfMissing &&
    draft.closedOnThisDevice === true &&
    draft.ownershipEpoch !== undefined &&
    current?.ownershipEpoch !== draft.ownershipEpoch &&
    movingDrafts.get(draft.id)?.delayRestore(draft.ownershipEpoch, () => {
      applyLandingDraftOwnershipChange(snapshot, draft.id);
    }) === true
  );
}

function noteSiblingHandoff(snapshot: DesktopPerWindowSnapshot) {
  const restored = snapshot.landingDraftsRestored;
  // A saved copy may arrive while the synchronous lookup is unavailable.
  // Associate it before publishing any rows to the picker.
  const sourceId = snapshot.landingSiblingSourceId;
  if (sourceId && restored?.length === 1 && holdDeliveredSibling(sourceId)) {
    const pending = siblingDeliveries().get(sourceId);
    if (pending) pending.successorId = restored[0];
  }
}

function applyRestoredLandingDrafts(
  snapshot: DesktopPerWindowSnapshot,
  ids: ReadonlySet<string>,
  onlyIfMissing: boolean,
): void {
  const rows = snapshot.landingDrafts.filter(({ id }) => ids.has(id));
  const edits = new Set(
    rows
      .filter(({ retainedEdit }) => retainedEdit === true)
      .map(({ id }) => id),
  );
  const restored = uniqueLandingDrafts(
    readProjectedDrafts({ ...snapshot, landingDrafts: rows }),
  );
  const acceptedEdits = new Set<string>();
  const handed: LandingDraftTab[] = [];
  applyingDesktopProjection = true;
  try {
    useLandingDraftStore.setState((state) => {
      const drafts = new Map(state.drafts.map((draft) => [draft.id, draft]));
      let changed = false;
      for (const draft of restored) {
        const current = drafts.get(draft.id);
        if (deferClosedDraftRestore(snapshot, draft, current, onlyIfMissing))
          continue;
        const upgrade = snapshot.landingRecoveryUpgrades?.[draft.id];
        if (upgrade !== undefined) {
          if (
            !recoveryUpgradeApplies(
              current,
              draft,
              upgrade,
              snapshot.landingClearRevision ?? 0,
            )
          )
            continue;
          drafts.set(draft.id, {
            ...current,
            content: draft.content,
            generation: current.generation + 1,
            localContentGeneration: current.generation + 1,
          });
          acceptedEdits.add(draft.id);
          changed = true;
          continue;
        }
        if (keepsLiveDraft(current, edits.has(draft.id), onlyIfMissing))
          continue;
        drafts.set(draft.id, draft);
        if (draft.closedOnThisDevice === true) handed.push(draft);
        changed = true;
        if (draft.generation > draft.syncedGeneration)
          acceptedEdits.add(draft.id);
      }
      return changed ? { drafts: [...drafts.values()] } : state;
    });
  } finally {
    applyingDesktopProjection = false;
  }
  for (const draft of handed) adoptProjectedLandingImages(draft);
  for (const id of acceptedEdits) notifyDraftLocalEdit(id);
}

let siblingSequence = 0;
let stopRetirements: (() => void) | null = null;
interface SiblingDelivery {
  successorId: string | undefined;
  readonly finished: PromiseWithResolvers<void>;
  readonly epoch: string | undefined;
  readonly bridge: DesktopPerWindowProjectionBridge;
  readonly lifetime: AccountWriteLifetime;
  version: { row: LandingDraftTab; sequence: number } | null;
  writing: Promise<void> | null;
  retry: number | null;
}

const useSiblingDeliveries = create<ReadonlyMap<string, SiblingDelivery>>(
  () => new Map(),
);
const siblingDeliveries = useSiblingDeliveries.getState;

export function useLandingSiblingPending(id: string | null): boolean {
  return useSiblingDeliveries((pending) => id !== null && pending.has(id));
}

export function landingEditorAvailable(id: string): boolean {
  return (
    landingSiblingPending(id) ||
    landingDraftPresentation(id, undefined) === "allowed"
  );
}

export function landingSiblingPending(id: string | null): boolean {
  return id !== null && siblingDeliveries().has(id);
}

// The durable copy must survive a reload. In this window only the original
// editor may change it until the matching save has been acknowledged.
function pendingSiblingDestination(id: string): boolean {
  for (const delivery of siblingDeliveries().values())
    if (delivery.successorId === id) return true;
  return false;
}

function forgetSibling(id: string): void {
  const delivery = siblingDeliveries().get(id);
  if (delivery && delivery.retry !== null) window.clearTimeout(delivery.retry);
  if (delivery) {
    const remaining = new Map(siblingDeliveries());
    remaining.delete(id);
    useSiblingDeliveries.setState(remaining, true);
  }
  delivery?.finished.resolve();
}

function forgetSiblingDeliveries(): void {
  for (const id of siblingDeliveries().keys()) forgetSibling(id);
}

function siblingRow(
  id: string,
  delivery: SiblingDelivery,
): LandingDraftTab | undefined {
  if (
    siblingDeliveries().get(id) !== delivery ||
    desktopProjectionBridge !== delivery.bridge ||
    !accountWriteLifetimeCurrent(delivery.lifetime)
  )
    return undefined;
  return useLandingDraftStore
    .getState()
    .drafts.find(
      (row) => row.id === id && row.ownershipEpoch === delivery.epoch,
    );
}

/** A held row remains the editor's source until main has persisted this exact edit. */
function holdDeliveredSibling(id: string): boolean {
  if (!desktopLandingSends() || desktopProjectionBridge === null) return false;
  if (landingSiblingPending(id)) return true;
  const row = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === id);
  if (!row || confirmingDrafts.has(id)) return false;
  const decision = desktopLandingSibling(id);
  if (decision === null) return false;
  const delivery: SiblingDelivery = {
    successorId: decision?.successorId,
    finished: Promise.withResolvers<void>(),
    bridge: desktopProjectionBridge,
    lifetime: captureAccountWriteLifetime(),
    epoch: row.ownershipEpoch,
    version: null,
    writing: null,
    retry: null,
  };
  useSiblingDeliveries.setState(
    new Map(siblingDeliveries()).set(id, delivery),
    true,
  );
  // Leave the originating store notification before flushing the live editor.
  queueMicrotask(() => settleSibling(id, delivery));
  return true;
}

function settleSibling(id: string, delivery: SiblingDelivery): void {
  if (siblingDeliveries().get(id) !== delivery || delivery.writing !== null)
    return;
  if (delivery.retry !== null) window.clearTimeout(delivery.retry);
  delivery.retry = null;
  const finish = () => {
    delivery.writing = null;
    if (siblingDeliveries().get(id) !== delivery) return;
    if (!siblingRow(id, delivery)) {
      forgetSibling(id);
      return;
    }
    // Lost IPC replies and refused projections leave the editor and image roots intact.
    delivery.retry = window.setTimeout(() => settleSibling(id, delivery), 300);
  };
  delivery.writing = Promise.resolve()
    .then(() => saveSibling(id, delivery))
    .then(finish, finish);
}

async function saveSibling(
  id: string,
  delivery: SiblingDelivery,
): Promise<void> {
  if (!siblingRow(id, delivery)) return;
  draftRuntimeRegistry.flush(id);
  const decision = desktopLandingSibling(id);
  if (decision) delivery.successorId = decision.successorId;
  if (decision === undefined || draftRuntimeRegistry.workInFlight(id)) return;
  const row = siblingRow(id, delivery);
  if (!row) return;
  if (draftHasIngestingImages(row.content)) return;
  // A host refresh can change the entire document before our projection reaches
  // main. Only an edit made here has an edit ID after flushing the editor.
  const editId = row.localContentEditId;
  if (
    decision === null ||
    editId === undefined ||
    (!decision.kept && decision.savedEditId === editId) ||
    (decision.displaced &&
      decision.savedFingerprint ===
        landingSiblingFingerprint(projectLandingDraftForDesktop(row)))
  ) {
    forgetSibling(id);
    discardProjectedDraft(id);
    return;
  }
  await writeSiblingVersion(delivery, row, editId, decision.successorId);
}

async function writeSiblingVersion(
  delivery: SiblingDelivery,
  row: LandingDraftTab,
  editId: string,
  successorId: string,
): Promise<void> {
  const projected = projectLandingDraftForDesktop(row);
  const { id, settings: _settings, ownershipEpoch, ...fields } = projected;
  if (delivery.version?.row !== row)
    delivery.version = { row, sequence: ++siblingSequence };
  const { sequence } = delivery.version;
  const siblingDraft = {
    ...projected,
    localContentEdit: true as const,
    localContentEditId: editId,
  };
  const { bridge } = delivery;
  if (!bridge.saveSibling) return;
  await bridge.saveSibling(
    {
      landingDraftEdits: [
        {
          kind: "set",
          draftId: id,
          ownershipEpoch: ownershipEpoch ?? null,
          clearRevision: landingClearFence,
          siblingSequence: sequence,
          siblingDraft,
          fields: {
            ...fields,
            localContentEdit: true,
            localContentEditId: editId,
          },
        },
      ],
    },
    { draftId: id, successorId, editId, sequence },
  );
  if (!siblingRow(id, delivery)) return;
  draftRuntimeRegistry.flush(id);
  if (siblingRow(id, delivery) !== row || draftRuntimeRegistry.workInFlight(id))
    return;
  // The save reply can arrive after a move, deletion or another edit.
  const current = desktopLandingSibling(id);
  if (
    !current ||
    current.displaced ||
    current.successorId !== successorId ||
    current.savedEditId !== editId ||
    !landingDraftMayRestore(successorId)
  )
    return;
  reopenSibling(row, successorId, editId, bridge);
}

// Give the tab coordinator the exact replacement during source reconciliation.
// This association is local to the restored row and never persisted.
const replacedSiblingIds = new WeakMap<LandingDraftTab, string>();

export function replacedSiblingId(row: LandingDraftTab): string | undefined {
  return replacedSiblingIds.get(row);
}

function reopenSibling(
  row: LandingDraftTab,
  id: string,
  editId: string,
  bridge: DesktopPerWindowProjectionBridge,
): void {
  const { returnedSandbox } = row;
  const open = landingDraftOpenHere(row);
  const next: LandingDraftTab = {
    id,
    content: row.content,
    selection: row.selection,
    lastTouchedAt: row.lastTouchedAt,
    settings: row.settings,
    workspace: row.workspace,
    ...(row.workspaceSeedPending === undefined
      ? {}
      : { workspaceSeedPending: row.workspaceSeedPending }),
    ...freshLandingMirrorState(),
    ...installedLandingContent(),
    localContentEditId: editId,
    ...closedOnThisDeviceField(!open),
    runSettingsKey: row.runSettingsKey ?? row.id,
    accountFollowsDefault: row.accountFollowsDefault,
    namedHostId: row.namedHostId,
    ...placementFieldsOf(row),
    ...introFieldOf(row.intro),
    ...sandboxSetupFieldsOf(row),
    returnedSandbox:
      returnedSandbox === null
        ? null
        : {
            target: returnedSandbox.target,
            userId: returnedSandbox.userId,
            clientRequestId: null,
          },
  };
  if (open) replacedSiblingIds.set(next, row.id);
  forgetSibling(row.id);
  pruneRecoveryDraft(row.id);
  draftRuntimeRegistry.close(row.id);
  const previous = applyingDesktopProjection;
  applyingDesktopProjection = true;
  try {
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts
        .filter((d) => d.id !== id)
        .map((d) => (d === row ? next : d)),
      activeDraftId: state.activeDraftId === row.id ? id : state.activeDraftId,
      resumeDraftId: state.resumeDraftId === row.id ? id : state.resumeDraftId,
    }));
  } finally {
    applyingDesktopProjection = previous;
  }
  if (open)
    void bridge.update({
      landingDraftEdits: [
        {
          kind: "set",
          draftId: id,
          ownershipEpoch: null,
          clearRevision: landingClearFence,
          fields: { closedOnThisDevice: null, closed: false },
        },
      ],
      activeLandingDraftId: useLandingDraftStore.getState().activeDraftId,
    });
  notifyDraftLocalEdit(id);
  scheduleLandingImageReconcile();
}

export async function drainLandingSiblingSaves(): Promise<void> {
  if (siblingDeliveries().size === 0) return;
  // Teardown already has a deadline in main. A stale ACK must not end the drain.
  for (const [id, delivery] of siblingDeliveries()) settleSibling(id, delivery);
  await Promise.all(
    [...siblingDeliveries().values()].map((item) => item.finished.promise),
  );
  await flushLandingDraftProjection();
}

function removeProjectedLandingDraftCopy(id: string): void {
  if (!holdDeliveredSibling(id)) discardProjectedDraft(id);
}

function discardProjectedDraft(id: string): void {
  const { drafts, activeDraftId } = useLandingDraftStore.getState();
  if (!drafts.some((draft) => draft.id === id)) return;
  draftRuntimeRegistry.flush(id);
  pruneRecoveryDraft(id);
  draftRuntimeRegistry.close(id);
  useLandingDraftStore.setState({
    drafts: drafts.filter((d) => d.id !== id),
    activeDraftId: activeDraftId === id ? null : activeDraftId,
  });
  scheduleLandingImageReconcile();
}

// A notice can arrive before the move promise resolves or rolls back.
interface DraftMoveReceiver {
  readonly forward: (receipt: DesktopMarkedDraftMove) => void;
  readonly delayRestore: (epoch: string, restore: () => void) => boolean;
}
const movingDrafts = new Map<string, DraftMoveReceiver>();

export function receiveLandingDraftMove(
  id: string,
  receive: DraftMoveReceiver,
): (() => void) | null {
  if (movingDrafts.has(id)) return null;
  movingDrafts.set(id, receive);
  return () => {
    if (movingDrafts.get(id) === receive) movingDrafts.delete(id);
  };
}

/** The source row and runtime snapshot main moved, and the late edit's recovery ID. */
export interface MarkedDraftTransfer {
  readonly row: LandingDraftTab;
  readonly runtime: DraftRuntime;
  readonly snapshot: DraftRuntimeState;
  readonly accountId: string;
  readonly recoveryId: string | null;
  readonly current: () => boolean;
}

/** Consume exactly the transferred source. A later edit gets its own closed row. */
export function applyMarkedDraftTransfer(
  transfer: MarkedDraftTransfer,
): { readonly recovery: LandingDraftTab | null } | null {
  const { row, runtime, snapshot, accountId, recoveryId, current } = transfer;
  const bridge = desktopProjectionBridge;
  const history = captureGuardedRecoveryDraftPrune(
    accountId,
    tabRecoveryWindowId(),
    row.id,
  );
  const exact = (state: LandingDraftStoreState): boolean =>
    bridge !== null &&
    bridge === desktopProjectionBridge &&
    !applyingDesktopProjection &&
    current() &&
    draftRuntimeRegistry.isCurrentRuntime(runtime) &&
    runtime.store.getState() === snapshot &&
    state.drafts.includes(row) &&
    state.drafts.every(
      (draft) =>
        draft === row ||
        (draft.id !== row.id &&
          (recoveryId === null ||
            (draft.id !== recoveryId && draft.runSettingsKey !== recoveryId))),
    );
  if (
    row.intro === undefined ||
    runtime.draftId !== row.id ||
    history === null ||
    (recoveryId !== null &&
      (!landingDraftMayRestore(recoveryId) ||
        draftRuntimeRegistry.hasRuntime(recoveryId))) ||
    !exact(useLandingDraftStore.getState())
  )
    return null;
  const recovery: LandingDraftTab | null =
    recoveryId === null
      ? null
      : {
          id: recoveryId,
          content: snapshot.content,
          selection: snapshot.selection,
          lastTouchedAt: Date.now(),
          settings: null,
          workspace: row.workspace,
          workspaceSeedPending: row.workspaceSeedPending ?? false,
          ...freshLandingMirrorState(),
          ...installedLandingContent(),
          closed: true,
          returnedSandbox: null,
          namedHostId: row.namedHostId,
          ...placementFieldsOf(row),
          ...introFieldOf(row.intro),
          ...sandboxSetupFieldsOf(row),
        };
  if (!pruneGuardedRecoveryDraft(history)) return null;
  // Set inside the store update, which can decline the transfer.
  const outcome = { transferred: false };
  stagedProjectionRemovals.add(row);
  try {
    useLandingDraftStore.setState((state) => {
      if (!exact(state)) return state;
      const drafts = state.drafts.filter((item) => item !== row);
      if (recovery !== null) drafts.push(recovery);
      if (!draftRuntimeRegistry.transferSource(runtime, snapshot)) return state;
      outcome.transferred = true;
      return {
        drafts,
        activeDraftId:
          state.activeDraftId === row.id ? null : state.activeDraftId,
      };
    });
  } finally {
    stagedProjectionRemovals.delete(row);
    if (outcome.transferred) {
      try {
        draftRuntimeRegistry.finishTransfer(runtime);
      } finally {
        scheduleLandingImageReconcile();
      }
    }
  }
  return outcome.transferred ? { recovery } : null;
}

function applyLandingDraftOwnershipChange(
  snapshot: DesktopPerWindowSnapshot,
  draftId: string,
): void {
  const row = snapshot.landingDrafts.find((draft) => draft.id === draftId);
  if (row === undefined) {
    const receive = movingDrafts.get(draftId);
    if (snapshot.landingDraftMove !== undefined || receive !== undefined) {
      if (snapshot.landingDraftMove !== undefined)
        receive?.forward(snapshot.landingDraftMove);
      return;
    }
    applyingDesktopProjection = true;
    try {
      discardProjectedDraft(draftId);
    } finally {
      applyingDesktopProjection = false;
    }
    return;
  }
  const restored = readProjectedDrafts({
    ...snapshot,
    landingDrafts: [row],
  }).at(0);
  const ownershipEpoch = restored?.ownershipEpoch;
  if (restored === undefined || ownershipEpoch === undefined) return;
  // Never give the pre-transfer writer the rollback's fresh epoch, even
  // when the two per-window notifications and the invoke answer race.
  if (
    movingDrafts.get(draftId)?.delayRestore(ownershipEpoch, () => {
      applyLandingDraftOwnershipChange(snapshot, draftId);
    })
  )
    return;
  applyingDesktopProjection = true;
  try {
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.some((draft) => draft.id === draftId)
        ? state.drafts.map((draft) =>
            draft.id === draftId ? { ...draft, ownershipEpoch } : draft,
          )
        : [...state.drafts, restored],
      activeDraftId:
        state.activeDraftId ??
        (snapshot.activeLandingDraftId === draftId ? draftId : null),
    }));
  } finally {
    applyingDesktopProjection = false;
  }
  adoptProjectedLandingImages(restored);
}

function readProjectedDrafts(
  snapshot: DesktopPerWindowSnapshot,
): ReadonlyArray<LandingDraftTab> {
  const allowed = listedDraftsAllowedToRestore(
    snapshot.landingDrafts.map(({ id }) => id),
  );
  const mayRestore = (draftId: string): boolean =>
    allowed?.has(draftId) ?? landingDraftMayRestore(draftId);
  return snapshot.landingDrafts.flatMap((draft) => {
    if (!mayRestore(draft.id)) return [];
    // T6: the desktop payload now carries real rich content (hash-only image
    // nodes, mentions, marks). A draft whose `content` fails the doc-shape
    // guard is dropped - strict, no fallback (no back-compat; dev feature).
    // A device-only draft's text and marker ride in `deviceOnly`, its
    // `content` null (`projectLandingDraftForDesktop`).
    const deviceOnly = isRecord(draft.deviceOnly) ? draft.deviceOnly : null;
    const content =
      draft.content === null && deviceOnly !== null
        ? parseLandingDraftContent(deviceOnly.content ?? null)
        : parseLandingDraftContent(draft.content);
    if (content === null) return [];
    const settings = parseChatRunSettings(draft.settings);
    const desktop = accountPreferencesServedByMainProcess();
    const followsDefault = draft.accountFollowsDefault === true;
    return [
      {
        id: draft.id,
        ...(draft.ownershipEpoch === undefined
          ? {}
          : { ownershipEpoch: draft.ownershipEpoch }),
        content,
        selection: parseLandingDraftSelection(draft.selection),
        lastTouchedAt: parseLandingDraftLastTouchedAt(draft.lastTouchedAt),
        settings: desktop ? null : settings,
        workspace: parseLandingDraftWorkspaceSnapshot(draft.workspace),
        ...(draft.workspaceSeedPending === undefined
          ? {}
          : { workspaceSeedPending: draft.workspaceSeedPending }),
        ...mirrorFieldsFromExisting(draft),
        localContentEditId: draft.localContentEditId,
        keepSubmittedContent: draft.keepSubmittedContent,
        ...(draft.retainedEdit === true
          ? { retainedContentEditId: draft.localContentEditId ?? null }
          : {}),
        ...(draft.runSettingsKey === undefined
          ? {}
          : { runSettingsKey: draft.runSettingsKey }),
        closed: draft.closed === true,
        ...closedOnThisDeviceField(draft.closedOnThisDevice),
        returnedSandbox: parseReturnedSandbox(draft.returnedSandbox),
        accountFollowsDefault: !desktop && followsDefault,
        namedHostId: parseNamedHostId(draft.namedHostId),
        ...parsePlacementFields(draft),
        ...parseSetupFixFileField(draft.sandboxSetupFixFile),
        ...(draft.content === null && deviceOnly !== null
          ? parseIntroField(deviceOnly.intro)
          : {}),
        ...parseSetupOriginField(draft.sandboxSetupOrigin),
        ...parseSetupStageField(draft.sandboxSetupStage),
      },
    ];
  });
}

/**
 * Accept only doc-shaped editor JSON as restorable content. Implemented as a
 * type guard (param `unknown`, predicate `value is JsonContent`) so the inbound
 * `DesktopJsonValue` narrows to `JsonContent` losslessly - no `as`. Anything
 * that is not a `{ type: "doc", ... }` record (a legacy prompt-only entry, a
 * primitive, an array) is rejected.
 */
function parseLandingDraftContent(value: DesktopJsonValue): JsonContent | null {
  return isLandingDraftDocContent(value) ? value : null;
}

function isLandingDraftDocContent(value: unknown): value is JsonContent {
  // Require `content` to be an array (or absent): a malformed `{ type: "doc",
  // content: <non-array> }` would otherwise narrow to JsonContent and throw when
  // `plainTextFromNodes` walks it during tab-strip render (`draftTabName`).
  return (
    isRecord(value) &&
    value.type === "doc" &&
    (value.content === undefined || Array.isArray(value.content))
  );
}

function parseLandingDraftSelection(value: unknown): DraftSelection | null {
  if (!isRecord(value)) return null;
  const { from, to } = value;
  if (
    typeof from !== "number" ||
    typeof to !== "number" ||
    !Number.isFinite(from) ||
    !Number.isFinite(to)
  ) {
    return null;
  }
  return { from, to };
}

function parseLandingDraftLastTouchedAt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : Date.now();
}

function readProjectedActiveDraftId(
  snapshot: DesktopPerWindowSnapshot,
  drafts: ReadonlyArray<LandingDraftTab>,
): string | null {
  const activeDraftId = snapshot.activeLandingDraftId;
  if (activeDraftId === null) return null;
  return drafts.some(
    (draft) => draft.id === activeDraftId && landingDraftOpenHere(draft),
  )
    ? activeDraftId
    : null;
}

/**
 * Validate the localStorage-persisted `drafts` array on rehydration, mirroring
 * `readProjectedDrafts` (the desktop-projection path): each draft is rebuilt
 * field-by-field, a draft whose `content` fails the doc-shape guard is dropped,
 * and a missing/invalid `workspace` becomes the empty snapshot (so
 * `draft.workspace.folders` is always readable). Without this, the persist
 * middleware rehydrated `drafts` verbatim, so a legacy tab (pre-`content`
 * retype, or pre-`workspace`) crashed the landing render on `draft.workspace`.
 */
function parsePersistedLandingDrafts(
  value: unknown,
): ReadonlyArray<LandingDraftTab> {
  if (!Array.isArray(value)) return [];
  return uniqueLandingDrafts(
    value.flatMap((raw) => {
      if (!isRecord(raw)) return [];
      const id = raw.id;
      const content = raw.content;
      if (typeof id !== "string" || !isLandingDraftDocContent(content)) {
        return [];
      }
      const mirror = parseLandingMirrorFields(raw);
      const { pendingView } = parsePendingLandingView(raw.pendingView);
      const cleanMirror =
        mirror.adoption.state === "adopted" &&
        mirror.generation === mirror.syncedGeneration;
      return [
        {
          id,
          content,
          selection: parseLandingDraftSelection(raw.selection),
          lastTouchedAt: parseLandingDraftLastTouchedAt(raw.lastTouchedAt),
          settings: accountPreferencesServedByMainProcess()
            ? null
            : parseChatRunSettings(raw.settings),
          workspace: parseLandingDraftWorkspaceSnapshot(raw.workspace),
          ...(typeof raw.workspaceSeedPending === "boolean"
            ? { workspaceSeedPending: raw.workspaceSeedPending }
            : {}),
          ...mirror,
          ...(typeof raw.runSettingsKey === "string" &&
          raw.runSettingsKey.length > 0
            ? { runSettingsKey: raw.runSettingsKey }
            : {}),
          closed: raw.closed === true,
          ...closedOnThisDeviceField(raw.closedOnThisDevice),
          pendingView:
            pendingView ?? (cleanMirror ? { kind: "cached" } : undefined),
          returnedSandbox: parseReturnedSandbox(raw.returnedSandbox),
          accountFollowsDefault: raw.accountFollowsDefault === true,
          namedHostId: parseNamedHostId(raw.namedHostId),
          ...parsePlacementFields(raw),
          ...parseSetupFixFileField(raw.sandboxSetupFixFile),
          ...parseIntroField(raw.intro),
          ...parseSetupOriginField(raw.sandboxSetupOrigin),
          ...parseSetupStageField(raw.sandboxSetupStage),
        },
      ];
    }),
  );
}

function parsePendingLandingView(
  value: unknown,
): Pick<LandingDraftTab, "pendingView"> {
  if (!isRecord(value)) return {};
  if (value.kind === "close-requested" || value.kind === "cached")
    return { pendingView: { kind: value.kind } };
  if (value.kind === "host-closed" && typeof value.closed === "boolean")
    return { pendingView: { kind: value.kind, closed: value.closed } };
  return {};
}

function parseSetupFixFileField(
  value: unknown,
): Pick<LandingDraftTab, "sandboxSetupFixFile"> {
  const result = sandboxSetupFixFileSchema.safeParse(value);
  return result.success ? { sandboxSetupFixFile: result.data } : {};
}

function parseSetupStageField(
  value: unknown,
): Pick<LandingDraftTab, "sandboxSetupStage"> {
  const record = parseSandboxSetupStage(value);
  return record === null ? {} : { sandboxSetupStage: record };
}

function parsePersistedActiveDraftId(
  value: unknown,
  drafts: ReadonlyArray<LandingDraftTab>,
): string | null {
  if (typeof value !== "string") return null;
  return drafts.some(
    (draft) => draft.id === value && landingDraftOpenHere(draft),
  )
    ? value
    : null;
}

/**
 * A row this device may not write through its adoption host: a replica, or
 * an own row adopted on a host the landing placement has auto-followed away
 * from. Ownership never moves: closing, reopening and caret moves on such a
 * row stay local, and the first substantive edit FORKS it onto the
 * placement host (`forkLandingDraftInPlace`) instead of writing through.
 */
export function landingRowIsForeign(draft: {
  readonly origin: "own" | "replica" | null;
  readonly adoption: LandingDraftAdoption;
}): boolean {
  if (draft.origin === "replica") return true;
  const placement = landingPlacementHostId();
  return (
    placement !== null &&
    draft.adoption.state === "adopted" &&
    draft.adoption.hostId !== placement
  );
}

function retireLandingDraftStage(id: string): StagedSandboxTarget | null {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  if (draft === undefined || draft.closed) return null;
  const stages = useStagedSandboxStore.getState();
  for (const key of Object.keys(stages.bySurface)) {
    if (!isWindowComposerSurfaceKey(key)) continue;
    const shape = stages.close(key, id);
    if (shape !== null) return shape;
  }
  return null;
}

export function retireDesktopDraftRunSelection(
  draft: Pick<LandingDraftTab, "id" | "ownershipEpoch">,
): void {
  if (accountPreferencesServedByMainProcess())
    publishLandingLineage({
      kind: "retire",
      draftId: draft.id,
      ownershipEpoch: draft.ownershipEpoch ?? null,
    });
}

function retireDesktopDraftOnHost(
  draft: LandingDraftTab,
  hostId: string | null,
): boolean {
  const target =
    hostId !== null &&
    (draft.origin === "replica" ||
      (draft.ownerHostId !== null && draft.ownerHostId !== hostId))
      ? { hostId, retract: true as const }
      : hostId;
  return recordDesktopLandingDraftRetirement(draft.id, target, false);
}

function desktopRetractionPending(draftId: string): boolean {
  if (!desktopLandingSends()) return false;
  const deliveries = useLandingSendStamps.getState().view?.deliveries ?? [];
  return deliveries.some(
    (delivery) =>
      delivery.draftId === draftId && delivery.deleteTarget?.retract === true,
  );
}

/** The owner must see the delete before a placement retracts its cloud row. */
function landingDraftOwnerHost(draft: LandingDraftTab): string | null {
  return (
    draft.ownerHostId ??
    (draft.origin !== "replica" && draft.adoption.state === "adopted"
      ? draft.adoption.hostId
      : null)
  );
}

// Main can publish a delivery to this renderer inside the synchronous IPC call.
// The submitting window must consume that exact row before the generic sweep.
const confirmingDrafts = new Set<string>();

export function landingConfirmationInProgress(): boolean {
  return confirmingDrafts.size !== 0;
}

/**
 * Places the task of a draft whose delivery `place` records. The sweep that
 * delivery starts leaves this draft, and its tab, to `place`.
 */
export function placeConfirmedLandingDraft(
  draftId: string,
  place: () => void,
): void {
  confirmingDrafts.add(draftId);
  try {
    place();
  } finally {
    confirmingDrafts.delete(draftId);
  }
}

/** The confirmation is for this row, its runtime and its ownership epoch. */
function confirmationNamesRow(
  row: LandingDraftTab,
  runtime: DraftRuntime,
  source: ConfirmedLandingDraftSource,
): boolean {
  return (
    source.kind === "row" &&
    runtime.draftId === row.id &&
    source.ownershipEpoch === (row.ownershipEpoch ?? null)
  );
}

/** Tell the host an adopted row is gone, unless a retraction already does. */
function notifyConfirmedRowDelete(row: LandingDraftTab): void {
  if (row.adoption.state === "adopted" && !desktopRetractionPending(row.id))
    notifyDraftLocalDelete(row.id, null);
}

/** Main checks the sender and original ownership epoch before retiring anything. */
export function consumeConfirmedLandingDraft(input: {
  readonly row: LandingDraftTab;
  readonly runtime: DraftRuntime;
  readonly attempt: DraftSubmissionAttempt;
  readonly accountId: string;
  readonly source: ConfirmedLandingDraftSource;
  readonly current: () => boolean;
  readonly witness: { state: "pre" | "consumed" | "uncertain" };
}): "veto" | "consumed" | "uncertain" {
  const { row, runtime, attempt, accountId, source, current, witness } = input;
  const exact = (state: LandingDraftStoreState): boolean => {
    const matching = state.drafts.filter((draft) => draft.id === row.id);
    return matching.length === 1 && matching[0] === row;
  };
  if (witness.state !== "pre" || !confirmationNamesRow(row, runtime, source))
    return "veto";
  const history = captureGuardedRecoveryDraftPrune(
    accountId,
    tabRecoveryWindowId(),
    row.id,
  );
  const owner = landingDraftOwnerHost(row);
  if (history === null || !current() || !exact(useLandingDraftStore.getState()))
    return "veto";
  if (confirmingDrafts.has(row.id)) return "veto";
  witness.state = "uncertain";
  confirmingDrafts.add(row.id);
  try {
    if (
      !recordConfirmedLandingDraftDelivery(
        row.id,
        owner === null ? null : { hostId: owner, accountId },
        accountId,
        source,
      )
    )
      return "uncertain";

    // A receipt may publish synchronously. Never use the pre-IPC drafts array,
    // close a writer found by ID or replay this removal after another edit.
    const stillExact = (): boolean =>
      current() && exact(useLandingDraftStore.getState());
    if (!stillExact()) return "uncertain";
    retireDesktopDraftRunSelection(row);
    if (!stillExact() || !pruneGuardedRecoveryDraft(history) || !stillExact())
      return "uncertain";
    notifyConfirmedRowDelete(row);
    const consumed = (): boolean => witness.state === "consumed";
    try {
      useLandingDraftStore.setState((state) => {
        if (
          !current() ||
          !exact(state) ||
          !draftRuntimeRegistry.consumeConfirmed(runtime, attempt)
        )
          return state;
        witness.state = "consumed";
        return {
          drafts: state.drafts.filter((draft) => draft !== row),
          activeDraftId:
            state.activeDraftId === row.id ? null : state.activeDraftId,
        };
      });
    } finally {
      if (consumed()) {
        runtime.notifyInvalidatedSource();
        scheduleLandingImageReconcile();
      }
    }
    return consumed() ? "consumed" : "uncertain";
  } finally {
    confirmingDrafts.delete(row.id);
  }
}

function emptyCloseRoute(
  hostId: string,
  storeId: string,
): SentLanding["landing"]["route"] {
  if (storeId === CLOUD_DRAFT_STORE_ID) return "cloud";
  // Before the first handshake, let cleanup choose on reconnect. The legacy
  // route reads and compares on 1.0 and binds permanently before a 1.1 write.
  if (getNegotiatedHostMethods(hostId) === null) return "legacy";
  const version = getNegotiatedHostMethodVersion(
    hostId,
    "drafts.deleteChecked",
  );
  return version?.major === 1 && version.minor === 0 ? "legacy" : undefined;
}

function retireEmptyLandingDraft(
  draft: LandingDraftTab,
  hostId: string | null,
): boolean {
  const accountId = currentDraftBlobOwnerId();
  const base = hostId && installedLandingBase(draft, hostId);
  // A first save in flight has no installed version to remove. Retire the
  // local ID without leaving an unaddressable delete for the next session.
  if (!accountId || !hostId || !base) {
    if (desktopLandingSends())
      return retireDesktopLandingDraft(draft.id, null, true);
    retirePhoneLandingSend(draft.id, undefined);
    return true;
  }
  // The installed revision is the only one the editor can discard. Leave
  // outstanding saves and later rows with identical contents untouched.
  const target: SentLanding = {
    accountId,
    hostId,
    landing: {
      operationId: crypto.randomUUID(),
      storeId: base.storeId,
      expectedRevision: base.revision,
      baseRevision: base.revision,
      baseDigest: base.digest,
      contentFingerprint: landingDraftContentFingerprint(draft.content),
      route: emptyCloseRoute(hostId, base.storeId),
    },
  };
  if (desktopLandingSends())
    return retireDesktopLandingDraft(draft.id, target, false);
  retirePhoneLandingSend(draft.id, target);
  return true;
}

function retireRemovedLandingDraft(
  draft: LandingDraftTab,
  routeHostDelete: boolean,
  emptyClose: boolean,
): boolean {
  const foreign = routeHostDelete && landingRowIsForeign(draft);
  const routeDelete = routeHostDelete && !foreign;
  const hostId =
    routeDelete && draft.adoption.state === "adopted"
      ? draft.adoption.hostId
      : null;
  let retired: boolean;
  if (emptyClose) {
    retired = retireEmptyLandingDraft(draft, hostId);
  } else if (!desktopLandingSends()) {
    retired = retireLandingDraft(draft.id, hostId);
  } else if (foreign) {
    if (currentDraftBlobOwnerId() === null) return false;
    // Retirement can synchronously remove the row before local delete routes.
    retired = recordDesktopLandingDraftRetirement(
      draft.id,
      landingDraftOwnerHost(draft),
      false,
    );
  } else {
    retired = retireDesktopDraftOnHost(draft, hostId);
  }
  if (!retired) return false;
  if (!routeDelete && !desktopLandingSends() && !sentLandingVersion(draft.id))
    completeLandingDraftDelete(draft.id);
  if (routeHostDelete) retireDesktopDraftRunSelection(draft);
  return true;
}

// Desktop retries the versioned removal from its ledger. On the phone
// the local notice can start that retry only after the receipt is visible.
function notifyEmptyCloseOnPhone(id: string): boolean {
  return !desktopLandingSends() && sentLandingVersion(id) !== null;
}

function retireOmittedLandingDraft(
  omittedDrafts: LandingDraftStoreState["omittedDrafts"],
  set: (partial: Partial<LandingDraftStoreState>) => void,
  id: string,
): void {
  if (omittedDrafts.has(id) && retireLandingDraft(id, null)) {
    set({
      omittedDrafts: filterOmittedDrafts(omittedDrafts, (row) => row.id !== id),
    });
  }
  if (!desktopLandingSends()) completeLandingDraftDelete(id);
  pruneRecoveryDraft(id);
}

function destroyLandingDraft(
  get: () => LandingDraftStoreState,
  set: (partial: Partial<LandingDraftStoreState>) => void,
  id: string,
  cause: "empty-close" | "discard" | "host-delete" | "pending-launch",
): void {
  const { drafts, activeDraftId, omittedDrafts } = get();
  const closing = drafts.find((d) => d.id === id);
  if (closing === undefined) {
    if (cause === "host-delete") {
      retireOmittedLandingDraft(omittedDrafts, set, id);
    }
    return;
  }
  const retireAfterLaunch = cause === "pending-launch" && desktopLandingSends();
  const routeHostDelete = cause !== "host-delete";
  const unseen = unseenTextOf(id, cause === "discard");
  if (
    !retireAfterLaunch &&
    !retireRemovedLandingDraft(
      closing,
      routeHostDelete,
      cause === "empty-close",
    )
  )
    return;
  if (cause !== "host-delete") finishCloudCopies(id);
  pruneRecoveryDraft(id);
  draftRuntimeRegistry.close(id);
  // Route the host delete while the row still exists: `routeLocalDelete`
  // resolves the session via `hostIdForDraft`, which reads this store.
  if (
    routeHostDelete &&
    !retireAfterLaunch &&
    closing.adoption.state === "adopted" &&
    (cause !== "empty-close" || notifyEmptyCloseOnPhone(id)) &&
    !desktopRetractionPending(id)
  ) {
    notifyDraftLocalDelete(id, null);
  }
  set({
    drafts: [...drafts.filter((d) => d.id !== id), ...unseen],
    activeDraftId: activeDraftId === id ? null : activeDraftId,
  });
  for (const draft of unseen) notifyDraftLocalEdit(draft.id);
  scheduleLandingImageReconcile();
}

/**
 * Content-derived emptiness: no typed text AND no image atoms. An image-only
 * draft is real content - discarding or replacing it would drop the image.
 */
export function isLandingDraftEmpty(draft: LandingDraftTab): boolean {
  return isEmptyLandingDraftContent(draft.content);
}

/** Only a deliberate computer pick drops the previous computer's
 * automatic account. A transient placement during startup must not. */
export function releaseAutomaticDraftProfile(id: string): void {
  if (!accountPreferencesServedByMainProcess()) return;
  const row = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === id);
  if (!row || row.closed) return;
  if (boundAccountPreferences() === null) return;
  useComposerRunSettingsStore
    .getState()
    .releaseLandingDraftProfile(row.runSettingsKey ?? row.id);
}

function writeDesktopDraftRunSelection(
  id: string,
  settings: ChatRunSettings | null,
  followsDefault: boolean,
): void {
  if (settings === null || boundAccountPreferences() === null) return;
  useComposerRunSettingsStore.getState().setLandingDraftRunSelection(id, {
    settings,
    followsDefault,
  });
}

/** Gives draft `nextId` the pick of `source` under a key of its own. */
function copyDesktopDraftRunSelection(
  source: LandingDraftTab,
  nextId: string,
): void {
  if (!accountPreferencesServedByMainProcess()) return;
  const pick = selectLandingDraftRunSelection(
    useComposerRunSettingsStore.getState(),
    source.runSettingsKey ?? source.id,
  );
  if (pick !== null)
    writeDesktopDraftRunSelection(nextId, pick.settings, pick.followsDefault);
}

/**
 * A draft that holds nothing anyone chose: no content, no settings, no folders.
 * It was minted before its placement host resolved, so seeding it from that
 * host's memory loses nothing.
 */
function isUnseededLandingDraft(draft: LandingDraftTab): boolean {
  return (
    isLandingDraftEmpty(draft) &&
    draft.settings === null &&
    draft.workspace.folders.length === 0
  );
}

/**
 * The existing draft an id-less "new draft" activation lands on instead of
 * minting, `null` when there is none. In the installed mobile app that is
 * this device's own draft (`resumeDraftId`) while it is still open, whatever
 * its content: the phone has ONE stable composer and no tab strip to close a
 * second draft tab. Keyed on the PRODUCT flag, never the viewport (see
 * `@/lib/mobile-app`): a responsively-narrow desktop browser keeps normal
 * multi-draft behavior. Elsewhere
 * it is the newest open draft, which the tab strip shows. A closed draft is
 * retained-but-hidden (see `closeDraft`) and is never resurrected implicitly;
 * it comes back only through `openDraft`.
 */
export function resumableLandingDraftId(): string | null {
  const state = useLandingDraftStore.getState();
  return isMobileApp() ? openResumeDraft(state) : newestDraft(state.drafts);
}

function openResumeDraft(state: {
  readonly drafts: ReadonlyArray<LandingDraftTab>;
  readonly resumeDraftId: string | null;
}): string | null {
  const id = state.resumeDraftId;
  return id !== null &&
    state.drafts.some((draft) => draft.id === id && isOpenLandingDraft(draft))
    ? id
    : null;
}

function newestDraft(drafts: ReadonlyArray<LandingDraftTab>): string | null {
  let newest: LandingDraftTab | null = null;
  for (const draft of drafts) {
    if (!isOpenLandingDraft(draft)) continue;
    // >= so the LATER array entry wins a millisecond tie: drafts are
    // append-ordered, and same-ms timestamps are realistic (restore paths
    // stamp several drafts in one tick).
    if (newest === null || draft.lastTouchedAt >= newest.lastTouchedAt) {
      newest = draft;
    }
  }
  return newest === null ? null : newest.id;
}

/**
 * The draft the phone last had in front. `activeDraftId` empties while a
 * task or another tab is in front; this keeps the draft that was there.
 */
let lastFrontDraftId: string | null = null;

/**
 * The open draft the phone's one-draft-tab rule keeps open: the one in front,
 * else the one it last had in front, else the one this device last opened by
 * hand (`resumeDraftId`), else the newest.
 */
function keptOpenDraftId(
  state: LandingDraftStoreState,
  open: ReadonlyArray<LandingDraftTab>,
): string | null {
  for (const id of [
    state.activeDraftId,
    lastFrontDraftId,
    state.resumeDraftId,
  ]) {
    if (id !== null && open.some((draft) => draft.id === id)) return id;
  }
  return newestDraft(open);
}

/**
 * A draft whose close now would cut work short: anything its live editor
 * holds that is not settled (a send, an unwritten edit, a paste or upload
 * still being stored), the same in its stored body, a send waiting for a
 * sandbox that the draft owns, or text typed on its opening chat. The one
 * guard for what ends a draft here: the one-draft-tab rule's close and the
 * Drafts list's delete.
 */
export function draftHasWorkInFlight(draft: LandingDraftTab): boolean {
  return (
    draftRuntimeRegistry.workInFlight(draft.id) ||
    containsPendingInlineImageNode(draft.content) ||
    containsPendingFileAttachment(draft.content) ||
    Object.values(useStagedSandboxStore.getState().bySurface).some(
      (stage) => stage?.ownerId === draft.id && stage.sendTaken,
    ) ||
    startPageTextWaits(draft.id)
  );
}

/**
 * `state` with one draft open, for a saved entry that does not say its open
 * drafts are tabs the person opened (`severalDraftTabs`): the build that wrote
 * it may have opened a tab for every draft the account held.
 */
function keepingOneDraftOpen(
  state: LandingDraftStoreState,
): LandingDraftStoreState {
  const kept = keptOpenDraftId(
    state,
    state.drafts.filter(landingDraftOpenHere),
  );
  return {
    ...state,
    drafts: state.drafts.map((draft) =>
      draft.id === kept || !landingDraftOpenHere(draft)
        ? draft
        : { ...draft, closedOnThisDevice: true },
    ),
  };
}

let landingDraftStoreCreated = false;
let closingExtraOpenDrafts = false;
let replacingDrafts = 0;
let checkedDrafts: ReadonlyArray<LandingDraftTab> | null = null;

/**
 * Run `replace`, which re-keys one open draft onto a successor (a fork, a
 * host's re-mint): both are open until it retires the first, and they are
 * one draft to the person, so the one-draft-tab rule waits for its end.
 */
export function replacingLandingDraft<T>(replace: () => T): T {
  replacingDrafts += 1;
  try {
    return replace();
  } finally {
    replacingDrafts -= 1;
    closeExtraOpenDrafts(false);
  }
}

/**
 * The phone app's one-draft-tab rule: every open draft but the kept one
 * (`keptOpenDraftId`) is closed on this device only (`closedOnThisDevice`).
 * Everywhere else each draft the person opened stays a tab until they close
 * it.
 * Its stored `closed`, its content and the host are left as they are, so
 * nothing is published, and no draft is dropped: each is in the Drafts
 * control, an empty one stays stored out of sight. A draft with work in
 * flight is left open until that settles. Runs inside every write of the
 * store, so a write that opens a second draft (a restore, a synced draft,
 * an open) leaves one open before it returns. `force` checks again though
 * the drafts did not change: a send that just ended.
 */
function closeExtraOpenDrafts(force: boolean): void {
  if (
    !isMobileApp() ||
    !landingDraftStoreCreated ||
    closingExtraOpenDrafts ||
    replacingDrafts > 0
  )
    return;
  const state = useLandingDraftStore.getState();
  if (state.activeDraftId !== null) lastFrontDraftId = state.activeDraftId;
  if (state.drafts.length === 0) lastFrontDraftId = null;
  if (!force && state.drafts === checkedDrafts) return;
  checkedDrafts = state.drafts;
  const open = state.drafts.filter(isOpenLandingDraft);
  if (open.length < 2) return;
  const kept = keptOpenDraftId(state, open);
  const closing = new Set(
    open
      .filter((draft) => draft.id !== kept && !draftHasWorkInFlight(draft))
      .map((draft) => draft.id),
  );
  if (closing.size > 0) {
    closingExtraOpenDrafts = true;
    try {
      useLandingDraftStore.setState((current) => ({
        drafts: current.drafts.map((draft) =>
          closing.has(draft.id)
            ? { ...draft, closedOnThisDevice: true }
            : draft,
        ),
        activeDraftId:
          current.activeDraftId !== null && closing.has(current.activeDraftId)
            ? null
            : current.activeDraftId,
      }));
    } finally {
      closingExtraOpenDrafts = false;
    }
  }
  checkedDrafts = useLandingDraftStore.getState().drafts;
}

/**
 * Whether the cloud's text covers this draft, which was this browser's own.
 * `answered` while this tab has not heard that the computer's version is saved.
 */
function landingDraftCover(
  draft: LandingDraftTab,
): "covered" | "answered" | null {
  if (draft.origin !== "replica") return null;
  const state = coveredDraftState(draft.id, draft.ownerHostId);
  if (state !== "answered") return state === null ? null : "covered";
  return landingDraftRows.savedOrigin(
    landingDraftKey(browserOwner),
    draft.id,
  ) === "own"
    ? "answered"
    : null;
}

/**
 * A copy of a draft that is, or was, this browser's own. It is never saved, so
 * an edit on it must not stand in the way of its computer's version.
 */
function isCopyOfOwnDraft(draft: LandingDraftTab): boolean {
  return (
    draft.origin === "replica" &&
    coveredDraftState(draft.id, draft.ownerHostId) !== null
  );
}

/** Before such a copy goes, gives text that was typed on it a draft of its own. */
function keepTextTypedOnCopy(draft: LandingDraftTab): void {
  if (
    !isCopyOfOwnDraft(draft) ||
    draft.generation <= draft.syncedGeneration ||
    isLandingDraftEmpty(draft) ||
    isCoveringText(draft.id, draft.ownerHostId, draft.content)
  )
    return;
  const kept: LandingDraftTab = {
    ...forkedLandingDraft(draft, allocateLandingDraftId(), false),
    supersedes: null,
    supersedesRevision: undefined,
    closedOnThisDevice: true,
  };
  useLandingDraftStore.setState((state) => ({
    drafts: [...state.drafts, kept],
  }));
  notifyDraftLocalEdit(kept.id);
}

/** Placement leaves a covered copy without retiring the computer's draft. */
export function placeSentLandingDraft(
  draftId: string,
  sent: SentLanding | undefined,
  place: () => void,
): void {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === draftId);
  if (draft !== undefined && landingDraftCover(draft) !== null) return place();
  placePhoneLandingSend(draftId, sent, place);
}

/**
 * Takes a covered draft out of this tab without ending it: its computer can
 * have a later text. `false` for any other draft.
 */
function leaveCoveredLandingDraft(
  get: () => LandingDraftStoreState,
  id: string,
): boolean {
  const draft = get().drafts.find((entry) => entry.id === id);
  const cover = draft === undefined ? null : landingDraftCover(draft);
  if (cover === null || !draft?.ownerHostId) return false;
  if (cover === "covered") moveCoveredDraft(id, draft.ownerHostId, "left");
  // What was typed over it went on elsewhere, and what its editor still sends
  // must not reach the computer's text under this id.
  draftRuntimeRegistry.endEditsOf(id);
  get().dropLocalMirror(id);
  if (cover === "answered") takeInLandingRow(id);
  return true;
}

/**
 * A covered draft with the edit the editor has not written yet, which stays
 * out of the draft itself: another tab can have saved the computer's text there.
 */
function coveredWithUnwrittenEdit(
  drafts: ReadonlyArray<LandingDraftTab>,
  id: string,
): LandingDraftTab | null {
  const draft = drafts.find((entry) => entry.id === id);
  if (draft === undefined || landingDraftCover(draft) === null) return null;
  const edit = draftRuntimeRegistry.unwritten(id);
  if (edit === null) return draft;
  return edit.kind === "document"
    ? { ...draft, content: edit.content, selection: edit.selection }
    : { ...draft, selection: edit.selection };
}

/** `source` under a fresh id, as this host's own unpublished draft. */
function forkedLandingDraft(
  source: LandingDraftTab,
  nextId: string,
  independent: boolean,
): LandingDraftTab {
  const covered = landingDraftCover(source) !== null;
  return {
    id: nextId,
    ...(accountPreferencesServedByMainProcess() && !covered
      ? { runSettingsKey: source.runSettingsKey ?? source.id }
      : {}),
    content: source.content,
    selection: source.selection,
    lastTouchedAt: Date.now(),
    settings: copyChatRunSettings(source.settings),
    workspace: source.workspace,
    ...(source.workspaceSeedPending === undefined
      ? {}
      : { workspaceSeedPending: source.workspaceSeedPending }),
    ...freshLandingMirrorState(),
    // A fresh row with content is dirty by definition: the mirror
    // adopts and publishes it on the next sweep.
    generation: 1,
    localContentGeneration: 1,
    // One-shot pointer for that first publish: the host retracts the
    // ancestor's cloud row, and the ancestor's own host tombstones
    // (or re-mints) its local row from there.
    ...(independent
      ? {
          closed: source.closed,
          ...closedOnThisDeviceField(source.closedOnThisDevice),
        }
      : {}),
    ...(independent || covered
      ? {}
      : {
          supersedes: source.id,
          supersedesRevision: heldCloudRevision(source),
        }),
    returnedSandbox: source.returnedSandbox,
    accountFollowsDefault: source.accountFollowsDefault,
    // The fork is the same draft to the person: a host its opener
    // named stays named, and a New task stays one.
    namedHostId: source.namedHostId,
    ...placementFieldsOf(source),
    ...introFieldOf(source.intro),
  };
}

type StoreMutators = [StoreMutatorIdentifier, unknown][];

/**
 * The store, keeping one draft open on the phone: every write, through its
 * own actions or `setState`, ends with `closeExtraOpenDrafts`.
 */
function createKeepingOneOpenDraft<Mos extends StoreMutators>(
  initialize: StateCreator<LandingDraftStoreState, [], Mos>,
) {
  return create<LandingDraftStoreState>()(keepingOneOpenDraft(initialize));
}

function keepingOneOpenDraft<Mos extends StoreMutators>(
  initialize: StateCreator<LandingDraftStoreState, [], Mos>,
): StateCreator<LandingDraftStoreState, [], Mos> {
  return (set, get, api) => {
    const guardedSet: typeof set = (...args) => {
      set(...(args as Parameters<typeof set>));
      closeExtraOpenDrafts(false);
    };
    const state = initialize(guardedSet, get, api);
    const persistedSetState = api.setState;
    api.setState = (...args) => {
      persistedSetState(...(args as Parameters<typeof persistedSetState>));
      closeExtraOpenDrafts(false);
    };
    return state;
  };
}

export const useLandingDraftStore = createKeepingOneOpenDraft(
  persist(
    (set, get) => ({
      drafts: [],
      omittedDrafts: new Map(),
      pendingLandingDraftId: null,
      activeDraftId: null,
      resumeDraftId: null,

      createDraft: (settings) =>
        get().createDraftWithId(allocateLandingDraftId(), settings),

      setResumeDraft: (id) => {
        set({ resumeDraftId: id });
      },

      createDraftWithId: (id, settings) => {
        if (!landingDraftMayRestore(id)) return id;
        if (get().drafts.some((draft) => draft.id === id)) return id;
        // Workspace and default settings belong to the same placement host,
        // including drafts created through the tab strip or a split pane.
        const { hostId, byRule } = readComposerPlacementSnapshot(null);
        const initialSettings = copyChatRunSettings(
          settings ??
            selectLastRunSettingsBeforeAccountPick(
              useComposerRunSettingsStore.getState(),
              hostId,
              useAccountLastPickStore.getState().pick,
            ),
        );
        const desktop = accountPreferencesServedByMainProcess();
        const workspace =
          readLandingDraftWorkspaceSnapshotForHost(hostId) ??
          emptyLandingDraftWorkspaceSnapshot();
        const next: LandingDraftTab = {
          id,
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: Date.now(),
          settings: desktop ? null : initialSettings,
          workspace,
          workspaceSeedPending: workspace.folders.length === 0,
          ...freshLandingMirrorState(),
          ...(byRule && hostId !== null ? { ruleHostId: hostId } : {}),
          accountFollowsDefault: settings === null,
        };
        set((state) => ({
          drafts: [...uniqueLandingDrafts(state.drafts), next],
          activeDraftId: next.id,
        }));
        if (desktop && settings !== null)
          writeDesktopDraftRunSelection(id, initialSettings, false);
        return next.id;
      },

      seedUnseededDraft: (id, hostId) => {
        if (hostId === null) return false;
        const draft = get().drafts.find((d) => d.id === id);
        if (draft === undefined) return false;
        const desktop = accountPreferencesServedByMainProcess();
        const unseeded = isUnseededLandingDraft(draft);
        const workspace = seedWorkspaceFromMemory(draft, hostId, unseeded);
        const settings =
          !desktop && unseeded
            ? copyChatRunSettings(
                selectLastRunSettingsBeforeAccountPick(
                  useComposerRunSettingsStore.getState(),
                  hostId,
                  useAccountLastPickStore.getState().pick,
                ),
              )
            : null;
        if (settings === null && workspace === draft.workspace) return false;
        // The folders of a sandbox the draft was moved to are nobody's edit.
        const edited = settings !== null || !draftFoldersAside(draft);

        set((state) => ({
          drafts: state.drafts.map((d) =>
            d.id === id
              ? {
                  ...d,
                  workspace,
                  ...(workspace === draft.workspace
                    ? {}
                    : { workspaceSeedPending: false }),
                  ...(settings === null
                    ? {}
                    : {
                        settings,
                        accountFollowsDefault: true,
                      }),
                  // Publish the default without claiming a user edit.
                  generation: draft.generation + Number(edited),
                }
              : d,
          ),
        }));
        if (edited) notifyDraftLocalEdit(id);
        return true;
      },

      forkDraft: (from, nextId) => {
        const independent = typeof from !== "string";
        const sourceId = independent ? from.preserve : from;
        if (!landingDraftMayRestore(nextId)) return false;
        if (get().drafts.some((draft) => draft.id === nextId)) return false;
        // The runtime debounces edits; the copy must carry the keystroke
        // that is still in flight, not the last flushed document.
        const covered = coveredWithUnwrittenEdit(get().drafts, sourceId);
        if (covered === null) draftRuntimeRegistry.flush(sourceId);
        const source =
          covered ?? get().drafts.find((draft) => draft.id === sourceId);
        if (source === undefined || !landingDraftMayRestore(sourceId))
          return false;
        const next = forkedLandingDraft(source, nextId, independent);
        const { drafts, activeDraftId, resumeDraftId } = get();
        try {
          set({
            drafts: [...uniqueLandingDrafts(drafts), next],
            activeDraftId: activeDraftId === sourceId ? nextId : activeDraftId,
            resumeDraftId: resumeDraftId === sourceId ? nextId : resumeDraftId,
          });
        } catch (error) {
          // Persist publishes to memory before writing. A refused insert
          // aborts tab replacement, so restore the source and its focus.
          try {
            set({ drafts, activeDraftId, resumeDraftId });
          } catch {
            // Memory was restored even if storage is still full.
          }
          throw error;
        }
        if (!landingDraftIsSaved(nextId)) {
          // The source ends with the fork, so its text stays where it is saved.
          set({ drafts, activeDraftId, resumeDraftId });
          return false;
        }
        if (next.runSettingsKey !== undefined)
          publishLandingLineage({
            kind: "link",
            predecessor: sourceId,
            draftId: nextId,
            ownershipEpoch: source.ownershipEpoch ?? null,
          });
        else copyDesktopDraftRunSelection(source, nextId);
        notifyDraftLocalEdit(nextId);
        return true;
      },

      installLandingDraft: (input) => {
        if (!landingDraftMayRestore(input.id)) return false;
        const desktop = accountPreferencesServedByMainProcess();
        const initialSettings = copyChatRunSettings(input.settings);
        const next: LandingDraftTab = {
          id: input.id,
          ...(input.runSettingsKey === undefined
            ? {}
            : { runSettingsKey: input.runSettingsKey }),
          content: input.content,
          selection: input.selection,
          lastTouchedAt: input.lastTouchedAt,
          settings: desktop ? null : initialSettings,
          workspace: input.workspace,
          workspaceSeedPending: input.workspaceSeedPending ?? false,
          ...freshLandingMirrorState(),
          ...installedLandingContent(),
          accountFollowsDefault: input.accountFollowsDefault === true,
          closed: input.closed,
          returnedSandbox:
            input.returnedSandbox === null
              ? null
              : storeReturnedSandbox(input.returnedSandbox),
          namedHostId: input.namedHostId,
          ...placementFieldsOf(input),
          ...sandboxSetupFieldsOf(input),
          ...introFieldOf(input.intro),
        };
        if (input.displacedRecovery !== undefined)
          return projectDisplacedRecovery(next, input.displacedRecovery);
        if (get().drafts.some((draft) => draft.id === input.id)) return false;
        if (input.undoStillCurrent?.() === false) return false;
        const before = get().drafts;
        try {
          // Partial set: `activeDraftId` is deliberately left where it is.
          set((state) => ({
            drafts: [...uniqueLandingDrafts(state.drafts), next],
          }));
        } catch (error: unknown) {
          // persist sets memory first, then writes storage, and a refused
          // write throws out of `set` with the row already in memory. For a
          // saved install, take it back out: a row only memory holds is gone
          // on reload, and a caller that saw it would end the only copy that
          // is saved.
          if (input.durability === "saved") {
            try {
              set({ drafts: before });
            } catch {
              // Storage still holds the snapshot from before the refused
              // write.
            }
          }
          throw error;
        }
        if (!installIsKept(input)) {
          set({ drafts: before });
          return false;
        }
        if (desktop)
          writeDesktopDraftRunSelection(
            input.runSettingsKey ?? input.id,
            initialSettings,
            input.accountFollowsDefault === true,
          );
        notifyDraftLocalEdit(input.id);
        scheduleLandingImageReconcile();
        return true;
      },

      closeDraft: (id) => {
        const detached = typeof id !== "string";
        if (typeof id !== "string") id = id.detachedDraftId;
        if (!get().drafts.some((d) => d.id === id)) {
          const view = get().omittedDrafts.get(id);
          if (!detached && view?.closed === false) {
            const omittedDrafts = new Map(get().omittedDrafts);
            omittedDrafts.set(id, { ...view, closed: "requested" });
            set({ omittedDrafts });
          }
          return;
        }
        // Flush pending runtime writes first so emptiness is judged on the
        // canonical document, not a still-debounced keystroke.
        draftRuntimeRegistry.close(id);
        const shape = detached ? null : retireLandingDraftStage(id);
        const closing = get().drafts.find((d) => d.id === id);
        if (closing === undefined) return;
        if (
          isEmptyLandingDraftContent(closing.content) &&
          landingDraftChangedInOtherTab(id)
        ) {
          // Empty only here: another tab has typed into it since.
          takeInLandingRow(id);
          set((state) => ({
            drafts: state.drafts.map((d) =>
              d.id === id ? { ...d, closedOnThisDevice: true } : d,
            ),
            activeDraftId:
              state.activeDraftId === id ? null : state.activeDraftId,
          }));
          return;
        }
        if (isEmptyLandingDraftContent(closing.content)) {
          // An empty foreign row is dropped locally only: the owner's row
          // is the owner's to keep, and nothing here was edited (an edit
          // would have forked it first).
          if (leaveCoveredLandingDraft(get, id)) return;
          destroyLandingDraft(
            get,
            set,
            id,
            landingRowIsForeign(closing) ? "host-delete" : "empty-close",
          );
          return;
        }
        if (closing.closed) {
          if (get().activeDraftId === id) set({ activeDraftId: null });
          return;
        }
        // A row this host does not own closes as local view state only: the
        // owner keeps its own tab state, and dirtying a foreign row would
        // leave an edit bound to a host session that never writes it.
        const local = landingRowIsForeign(closing);
        set((state) => ({
          drafts: state.drafts.map((d) =>
            d.id === id
              ? {
                  ...d,
                  closed: true,
                  pendingView: pendingViewAfterTabGesture(d.pendingView, local),
                  returnedSandbox:
                    shape === null
                      ? d.returnedSandbox
                      : storeReturnedSandbox({
                          target: shape,
                          clientRequestId: null,
                        }),
                  generation: local ? d.generation : d.generation + 1,
                }
              : d,
          ),
          activeDraftId:
            state.activeDraftId === id ? null : state.activeDraftId,
          resumeDraftId:
            state.resumeDraftId === id ? null : state.resumeDraftId,
        }));
        if (!local) {
          notifyDraftLocalEdit(id);
          notifyDraftLocalFlush(id);
        }
        // Retained drafts stay in `currentDrafts()` so this sweep must not
        // reap their image hashes. The call still drops session entries of
        // a runtime that just closed.
        scheduleLandingImageReconcile();
      },

      deleteDraft: (input) => {
        const id = typeof input === "string" ? input : input.pendingLaunchId;
        // The copy a Send delivered (placing its epic deletes it): only this
        // copy goes, as a delivery takes it.
        const draft = get().drafts.find((d) => d.id === id);
        if (draft !== undefined && desktopLandingDraftIsDelivered(id)) {
          removeProjectedLandingDraftCopy(id);
          return;
        }
        if (leaveCoveredLandingDraft(get, id)) return;
        destroyLandingDraft(
          get,
          set,
          id,
          typeof input === "string" ? "discard" : "pending-launch",
        );
      },

      leaveCoveredDraft: (id) => leaveCoveredLandingDraft(get, id),

      endForkedDraft: (id) => {
        if (holdDeliveredSibling(id)) return;
        if (!leaveCoveredLandingDraft(get, id))
          destroyLandingDraft(get, set, id, "host-delete");
      },

      applyHostDelete: (id) => {
        if (holdDeliveredSibling(id)) return;
        destroyLandingDraft(get, set, id, "host-delete");
      },

      openDraft: (id) => {
        if (pendingSiblingDestination(id) || !landingDraftMayRestore(id))
          return;
        const draft = get().drafts.find((d) => d.id === id);
        if (draft === undefined) return;
        // A pending create keeps the runtime alive through close. Reopen
        // here is defensive — `openDraft` is synchronous and nothing between
        // these two reads settlement — so a retained in-flight runtime is
        // not handed back still closed.
        draftRuntimeRegistry.reopen(id);
        if (!draft.closed) {
          // Open on the host, closed on this device alone: the person's open
          // only clears this device's close, which nothing publishes.
          set((state) => ({
            drafts:
              draft.closedOnThisDevice === true
                ? state.drafts.map((d) =>
                    d.id === id ? { ...d, closedOnThisDevice: undefined } : d,
                  )
                : state.drafts,
            activeDraftId: id,
            resumeDraftId: id,
          }));
          return;
        }
        // Reopening a replica is local view state, like closing one: looking
        // at a draft another host owns must not write to that host's row or
        // leave a dirty replica behind. The first substantive edit forks.
        const local = landingRowIsForeign(draft);
        set((state) => ({
          drafts: state.drafts.map((d) =>
            d.id === id
              ? {
                  ...d,
                  closed: false,
                  closedOnThisDevice: undefined,
                  pendingView: pendingViewAfterTabGesture(d.pendingView, local),
                  generation: local ? d.generation : d.generation + 1,
                }
              : d,
          ),
          activeDraftId: id,
          resumeDraftId: id,
        }));
        if (!local) {
          notifyDraftLocalEdit(id);
          notifyDraftLocalFlush(id);
        }
      },

      dropLocalMirror: (id) => {
        const { drafts, activeDraftId } = get();
        const current = drafts.find((d) => d.id === id);
        if (current === undefined || current.adoption.state !== "adopted") {
          return;
        }
        draftRuntimeRegistry.close(id);
        set({
          drafts: drafts.filter((d) => d.id !== id),
          activeDraftId: activeDraftId === id ? null : activeDraftId,
        });
        scheduleLandingImageReconcile();
      },

      setActiveDraft: (id) => {
        if (!landingDraftMayRestore(id)) return;
        const draft = get().drafts.find((d) => d.id === id);
        if (draft === undefined || !isOpenLandingDraft(draft)) return;
        set({ activeDraftId: id });
      },

      clearActiveDraft: () => {
        if (get().activeDraftId === null) return;
        set({ activeDraftId: null });
      },

      setDraftContent: (id, content, selection) => {
        const draft = get().drafts.find((d) => d.id === id);
        const failedWrites = failedLandingDraftWrites.get(content);
        if (!draft) {
          failedWrites?.delete(id);
          return;
        }
        if (failedWrites?.has(id)) {
          retryFailedLandingDraftWrite(draft, content, selection, failedWrites);
          return;
        }
        // The in-memory draft content is CANONICAL: it is both the source the
        // serializers read AND the source `openDraft` re-seeds the keyed remount
        // from, so it must keep a paste's still-pending b64 node verbatim — an
        // in-session navigate-away-and-back re-ingests that node (mount-time
        // re-entry in `landing-composer`). The "persisted landing drafts never
        // carry base64" invariant [Mechanism A] is enforced at the two true
        // serialization seams instead — the persist `partialize` and
        // `projectLandingDraftForDesktop` — never here (a store that feeds a
        // remount is not a serialization sink).
        // Unchanged text leaves only a caret move, which is not an edit.
        if (sameJsonContent(draft.content, content)) {
          get().setDraftSelection(id, selection);
          return;
        }
        const edit = landingContentEdit(draft, "editor");
        try {
          set((state) => ({
            drafts: state.drafts.map((d) =>
              d.id === id
                ? {
                    ...d,
                    content,
                    selection,
                    lastTouchedAt: Date.now(),
                    ...edit,
                  }
                : d,
            ),
          }));
        } catch (error: unknown) {
          const published = get().drafts.find((row) => row.id === id);
          if (
            published !== undefined &&
            published.generation > draft.generation
          ) {
            const failed =
              failedLandingDraftWrites.get(content) ?? new Set<string>();
            failed.add(id);
            failedLandingDraftWrites.set(content, failed);
          }
          throw error;
        }
        notifyDraftLocalEdit(id);
      },

      setDraftSelection: (id, selection) => {
        const draft = get().drafts.find((d) => d.id === id);
        if (!draft) return;
        if (sameDraftSelection(draft.selection, selection)) return;
        // A caret move is not an edit: it must not fork or dirty the row. A
        // dirty row outranks the host's later documents and deletes, so a
        // caret click would bring back a draft deleted elsewhere. The caret
        // reaches the host with the next content edit.
        set((state) => ({
          drafts: state.drafts.map((d) =>
            d.id === id
              ? {
                  ...d,
                  selection,
                  lastTouchedAt:
                    desktopProjectionBridge !== null &&
                    d.adoption.state === "unadopted" &&
                    d.generation === 0 &&
                    d.syncedGeneration === 0
                      ? d.lastTouchedAt
                      : Date.now(),
                }
              : d,
          ),
        }));
      },

      writeDraftForConsume: (expected, write, sourceCurrent, witness) => {
        witness.row = null;
        // The store update below writes `witness.row`: read it through a call.
        const writtenRow = (): LandingDraftTab | null => witness.row;
        const content =
          write.kind === "selection" ? expected.content : write.content;
        const changedContent =
          write.kind === "document" &&
          !sameJsonContent(expected.content, content);
        const changedSelection = !sameDraftSelection(
          expected.selection,
          write.selection,
        );
        const exactNow = (row: LandingDraftTab): boolean =>
          sourceCurrent() && holdsExactLandingRow(get().drafts, row);
        if (
          !exactNow(expected) ||
          !consumeWriteAdmitted(expected, write, content, changedSelection)
        )
          return false;
        if (!changedContent && !changedSelection) {
          witness.row = expected;
          return exactNow(expected);
        }
        const edit = changedContent
          ? landingContentEdit(expected, "editor")
          : null;
        try {
          set((state) => {
            if (
              !sourceCurrent() ||
              !holdsExactLandingRow(state.drafts, expected)
            )
              return state;
            const row: LandingDraftTab =
              changedContent && edit !== null
                ? {
                    ...expected,
                    content,
                    selection: write.selection,
                    lastTouchedAt: Date.now(),
                    ...edit,
                  }
                : {
                    ...expected,
                    selection: write.selection,
                    lastTouchedAt:
                      desktopProjectionBridge !== null &&
                      expected.adoption.state === "unadopted" &&
                      expected.generation === 0 &&
                      expected.syncedGeneration === 0
                        ? expected.lastTouchedAt
                        : Date.now(),
                  };
            witness.row = row;
            return {
              drafts: state.drafts.map((draft) =>
                draft === expected ? row : draft,
              ),
            };
          });
        } catch (error: unknown) {
          const row = writtenRow();
          if (
            changedContent &&
            row !== null &&
            holdsExactLandingRow(get().drafts, row)
          )
            recordFailedLandingDraftWrite(content, expected.id);
          throw error;
        }
        const written = writtenRow();
        if (written === null || !exactNow(written)) return false;
        // A changed press/stage is not a change in the row's mirror authority.
        if (changedContent)
          notifyConsumedContentEdit(expected.id, content, () =>
            exactNow(written),
          );
        return exactNow(written);
      },

      consumeDraftForHandoff: (expected, current, claim, witness) => {
        // Read again after the setter: its listeners may synchronously re-enter.
        const wasConsumed = (): boolean => witness.consumed;
        const operation = { consumed: false };
        const consumedHere = (): boolean => operation.consumed;
        const exact = (drafts: ReadonlyArray<LandingDraftTab>): boolean => {
          const matches = drafts.filter((draft) => draft.id === expected.id);
          return matches.length === 1 && matches[0] === expected;
        };
        const projection = desktopProjectionBridge;
        const projectionCurrent = (): boolean =>
          projection !== null &&
          desktopProjectionBridge === projection &&
          !applyingDesktopProjection;
        if (
          !projectionCurrent() ||
          wasConsumed() ||
          claim.draftId !== expected.id ||
          !current() ||
          !exact(get().drafts) ||
          !claim.current()
        )
          return "veto";
        stagedProjectionRemovals.add(expected);
        try {
          set((state) => {
            if (
              !projectionCurrent() ||
              wasConsumed() ||
              !current() ||
              !exact(state.drafts) ||
              !claim.current()
            )
              return state;
            const drafts = state.drafts.filter((draft) => draft !== expected);
            if (!claim.consume()) return state;
            witness.consumed = true;
            operation.consumed = true;
            return {
              drafts,
              activeDraftId:
                state.activeDraftId === expected.id
                  ? null
                  : state.activeDraftId,
            };
          });
        } finally {
          stagedProjectionRemovals.delete(expected);
        }
        if (!consumedHere()) return "veto";
        scheduleLandingImageReconcile();
        return "consumed";
      },

      setDraftRunSelection: (id, settings, followsDefault) => {
        if (!accountPreferencesServedByMainProcess()) {
          get().setDraftSettings(id, settings);
          get().setDraftAccountFollowsDefault(id, followsDefault);
          return;
        }
        // Desktop keeps the pick in account preferences. The mirror row
        // has no portable settings to publish for this change.
        const draft = get().drafts.find((row) => row.id === id);
        if (draft !== undefined)
          writeDesktopDraftRunSelection(
            draft.runSettingsKey ?? id,
            settings,
            followsDefault,
          );
      },

      setDraftSettings: (id, settings) => {
        if (accountPreferencesServedByMainProcess()) {
          const draft = get().drafts.find((entry) => entry.id === id);
          if (draft === undefined) return;
          const key = draft.runSettingsKey ?? id;
          const current = selectLandingDraftRunSelection(
            useComposerRunSettingsStore.getState(),
            key,
          );
          writeDesktopDraftRunSelection(
            key,
            settings,
            current?.followsDefault ?? true,
          );
          return;
        }
        set((state) => {
          const draft = state.drafts.find((d) => d.id === id);
          if (draft === undefined) return state;
          if (
            draft.settings !== null &&
            sameChatRunSettings(draft.settings, settings)
          ) {
            return state;
          }
          return {
            drafts: state.drafts.map((d) =>
              d.id === id
                ? {
                    ...d,
                    settings: { ...settings },
                    ...landingContentEdit(d, "metadata"),
                  }
                : d,
            ),
          };
        });
        notifyDraftLocalEdit(id);
      },

      setDraftAccountFollowsDefault: (id, follows) => {
        const draft = get().drafts.find((entry) => entry.id === id);
        if (draft === undefined) return;
        if (accountPreferencesServedByMainProcess()) {
          const key = draft.runSettingsKey ?? id;
          const current = selectLandingDraftRunSelection(
            useComposerRunSettingsStore.getState(),
            key,
          );
          if (current !== null)
            writeDesktopDraftRunSelection(key, current.settings, follows);
          return;
        }
        if (draft.accountFollowsDefault === follows) {
          return;
        }
        set((state) => ({
          drafts: state.drafts.map((d) =>
            d.id === id ? { ...d, accountFollowsDefault: follows } : d,
          ),
        }));
      },

      releaseDraftNamedHost: (id) => {
        set((state) =>
          state.drafts.some(
            (draft) => draft.id === id && draft.namedHostId !== null,
          )
            ? {
                drafts: state.drafts.map((draft) =>
                  draft.id === id ? { ...draft, namedHostId: null } : draft,
                ),
              }
            : state,
        );
      },

      setDraftReturnedSandbox: (id, given) => {
        const draft = get().drafts.find((d) => d.id === id);
        const returned = given === null ? null : storeReturnedSandbox(given);
        if (
          !draft ||
          sameStoredReturnedSandbox(draft.returnedSandbox, returned)
        )
          return;
        set((state) => ({
          drafts: state.drafts.map((d) =>
            d.id === id ? { ...d, returnedSandbox: returned } : d,
          ),
        }));
      },

      setDraftIntro: (id, intro) => {
        const draft = get().drafts.find((d) => d.id === id);
        if (draft === undefined || draft.intro === (intro ?? undefined)) return;
        set((state) => ({
          drafts: state.drafts.map((d) => {
            if (d.id !== id) return d;
            if (intro !== null) return { ...d, intro };
            const { intro: _cleared, ...plain } = d;
            return plain;
          }),
        }));
      },

      restoreDraftWorkspaceForHost: (id, hostId) => {
        const remembered = readLandingDraftWorkspaceSnapshotForHost(hostId);
        const ontoComputer = hostId !== null && !isSandboxHostId(hostId);
        set((state) => {
          const moved = updateDraftWorkspace(
            state,
            id,
            () => remembered ?? emptyLandingDraftWorkspaceSnapshot(),
            remembered === null,
          );
          // Folders set aside for a computer end with a move to one. One write:
          // a save that fails between two would leave them to be put back.
          return ontoComputer ? updateDraftPlacement(moved, id, {}) : moved;
        });
      },

      settleDraftPlacement: (id, { hostId, byRule }) => {
        const draft = get().drafts.find((d) => d.id === id);
        // Whose folders to take is unknown until the host's row is listed.
        if (draft === undefined || readHostDirectoryEntry(hostId) === null)
          return;
        const next = placedDraftFolders(draft, hostId, byRule);
        set((state) => {
          const placed = updateDraftPlacement(state, id, {
            ...(byRule ? { ruleHostId: hostId } : {}),
            ...(next.kept === null ? {} : { keptWorkspace: next.kept }),
          });
          if (next.workspace === draft.workspace) return placed;
          // Not an edit: `landingDocumentWorkspace` stays the same, and a draft
          // counted as edited here would win over newer text from its host.
          // One write with the placement: a save that fails between two would
          // leave the folders both set aside and in use.
          return {
            drafts: placed.drafts.map((d) =>
              d.id === id
                ? {
                    ...d,
                    workspace: next.workspace,
                    workspaceSeedPending: next.pending,
                  }
                : d,
            ),
          };
        });
      },

      addDraftResolvedFolders: (id, folders) => {
        const before =
          get().drafts.find((d) => d.id === id)?.workspace.folders ?? [];
        set((state) =>
          updateDraftWorkspace(
            state,
            id,
            (workspace) =>
              mergeLandingDraftWorkspaceFolders(workspace, folders),
            false,
          ),
        );
        const afterSet = new Set(
          get().drafts.find((d) => d.id === id)?.workspace.folders ?? [],
        );
        notifyDraftLocalEdit(id);
        return before.filter((path) => !afterSet.has(path));
      },

      removeDraftFolder: (id, folderPath) => {
        set((state) =>
          updateDraftWorkspace(
            state,
            id,
            (workspace) =>
              removeLandingDraftWorkspaceFolder(workspace, folderPath),
            false,
          ),
        );
        notifyDraftLocalEdit(id);
      },

      setDraftWorkspacePrimary: (id, folderPath) => {
        set((state) =>
          updateDraftWorkspace(
            state,
            id,
            (workspace) =>
              setLandingDraftWorkspacePrimary(workspace, folderPath),
            false,
          ),
        );
        notifyDraftLocalEdit(id);
      },
    }),
    {
      ...basePersistOptions(landingDraftKey(browserOwner)),
      storage: createJSONStorage(() => landingDraftStorage),
      // Serialization boundary [Mechanism A]: persisted landing drafts NEVER
      // carry base64. The in-memory `drafts` array is canonical and DOES hold a
      // paste's still-pending b64 node (so an in-session navigate-away-and-back
      // re-ingests it — mount-time re-entry in `landing-composer`); the strip
      // lives ONLY here, at the localStorage seam, and in
      // `projectLandingDraftForDesktop` (the desktop seam). A hash-only node,
      // whose bytes are durably stored, always survives.
      // ACCEPTED IMPERFECTION: process exit (quit or crash) during the sub-second
      // ingest window omits that paste's still-pending image from the serialized
      // draft, because its b64 node has not yet converted to a hash.
      // The caret goes with the strip: positions count nodes, so a draft
      // persisted mid-ingest would otherwise restore its caret against a
      // document one node shorter than the one those positions were measured
      // in.
      // With local persistence off (desktop, whose window file holds the
      // drafts) nothing is written, so nothing is serialized either.
      // The website saves each draft by itself (`landingDraftRows`) and
      // trims none of them, so it needs no payload either.
      partialize: (state) => {
        const { drafts, omittedDrafts } =
          localPersistenceEnabled && !isWebApp()
            ? persistedLandingMirrors(state)
            : { drafts: [], omittedDrafts: [] };
        return {
          drafts: drafts.map((draft) => ({
            ...draft,
            localContentGeneration: persistedContentGeneration(draft),
            ...persistedLandingFields(draft),
          })),
          omittedDrafts,
          activeDraftId: state.activeDraftId,
          resumeDraftId: state.resumeDraftId,
          // The open drafts are the person's own tabs: a later load keeps
          // every one (`keepingOneDraftOpen`).
          severalDraftTabs: true,
        };
      },
      // Sanitize the localStorage payload on rehydration the same way
      // `readProjectedDrafts` sanitizes the desktop projection, so a legacy tab
      // (pre-`content` retype / pre-`workspace`) can't rehydrate a shape whose
      // `draft.workspace.folders` read throws. The default shallow merge took
      // `drafts` verbatim.
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState)
          ? persistedState
          : {};
        const drafts = parsePersistedLandingDrafts(persisted.drafts);
        const restored = {
          ...currentState,
          drafts,
          omittedDrafts: parseOmittedDrafts(persisted.omittedDrafts, drafts),
          activeDraftId: parsePersistedActiveDraftId(
            persisted.activeDraftId,
            drafts,
          ),
          resumeDraftId:
            typeof persisted.resumeDraftId === "string"
              ? persisted.resumeDraftId
              : null,
        };
        return persisted.severalDraftTabs === true
          ? restored
          : keepingOneDraftOpen(restored);
      },
    },
  ),
);

landingDraftStoreCreated = true;
// The hydration above wrote its drafts before the store existed to check them.
try {
  closeExtraOpenDrafts(false);
} catch (error: unknown) {
  // A full origin cannot save the flags now. They hold in memory, and the
  // next write that fits saves them; the store must load either way.
  if (!(error instanceof DOMException && error.name === "QuotaExceededError"))
    throw error;
}
// After the write that settled it: never in the middle of another action.
draftRuntimeRegistry.onWorkSettled(() => {
  queueMicrotask(() => {
    closeExtraOpenDrafts(true);
    for (const [id, delivery] of siblingDeliveries())
      settleSibling(id, delivery);
  });
});

// The registry intentionally has no import back into this persisted source.
// Wiring it after store construction keeps the renderer-local runtime free of
// store module cycles and makes recovery hydrate only this window's drafts.
draftRuntimeRegistry.configure({
  sendHeld: landingSiblingPending,
  read: (draftId) => {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId);
    return draft === undefined
      ? null
      : { content: draft.content, selection: draft.selection };
  },
  write: (draftId, content, selection) => {
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, content, selection);
  },
  writeSelection: (draftId, selection) => {
    useLandingDraftStore.getState().setDraftSelection(draftId, selection);
  },
});

// A full storage cannot save an account's last edits at a switch. They stay
// in this tab under that account, out of the store, until it signs in again,
// while still rooting any referenced landing image hashes against image GC.
const unsavedByAccount = new Map<string, Partial<LandingDraftStoreState>>();

// Same reasoning as the registry wiring above: `landing-image-budget.ts`
// intentionally has no import back into this persisted source (it would
// close a store → gc → budget → store cycle), so it reads drafts through
// this registration instead.
registerLandingDraftRootSource({
  drafts: () => [
    ...useLandingDraftStore.getState().drafts,
    ...Array.from(unsavedByAccount.values()).flatMap(
      (view) => view.drafts ?? [],
    ),
  ],
});
/**
 * Render-stable projection of the active draft for the landing-page shell
 * (`HomePage`). Subscribes ONLY to the fields that affect layout/identity - the
 * draft `id`, its workspace folder list, and run settings - each of which keeps
 * a stable reference across a `setDraftContent` edit (the action spreads
 * `{ ...draft, content, selection, lastTouchedAt }`, leaving `workspace` and
 * `settings` references intact).
 *
 * The live `content` is deliberately excluded: it changes on every keystroke
 * and is only needed at composer mount time (`LandingComposer` reads it once,
 * keyed by draft id). Subscribing to it here would re-render the whole home
 * surface - hero, composer, toolbar, workspace row, epics list - per character,
 * which is exactly the flicker this selector removes.
 */
export function useActiveLandingDraftShell(): {
  readonly draftId: string | null;
  readonly workspaceFolders: ReadonlyArray<string> | null;
  readonly settings: ChatRunSettings | null;
} {
  const activeDraftId = useLandingDraftStore((state) => state.activeDraftId);
  return useLandingDraftShell(activeDraftId);
}

/** The host `draftId` was opened for, or `null` when nothing named one. */
export function useLandingDraftNamedHostId(
  draftId: string | null,
): string | null {
  return useLandingDraftStore((state) =>
    draftId === null
      ? null
      : (state.drafts.find((draft) => draft.id === draftId)?.namedHostId ??
        null),
  );
}

export function useLandingDraftRunSelection(draftId: string | null) {
  const desktop = accountPreferencesServedByMainProcess();
  const key = useLandingDraftStore((state) => {
    if (!desktop || draftId === null) return null;
    const draft = state.drafts.find((entry) => entry.id === draftId);
    return draft === undefined ? null : (draft.runSettingsKey ?? draftId);
  });
  return useComposerRunSettingsStore((state) =>
    selectLandingDraftRunSelection(state, key),
  );
}

/** Stable draft-shell projection for one retained top-level draft surface. */
export function useLandingDraftShell(draftId: string | null): {
  readonly draftId: string | null;
  readonly workspaceFolders: ReadonlyArray<string> | null;
  readonly settings: ChatRunSettings | null;
} {
  const desktop = accountPreferencesServedByMainProcess();
  const scoped = useLandingDraftRunSelection(draftId);
  return useLandingDraftStore(
    useShallow((state) => {
      const draft = state.drafts.find((d) => d.id === draftId) ?? null;
      return {
        draftId: draft?.id ?? null,
        workspaceFolders: draft?.workspace.folders ?? null,
        settings: desktop
          ? (scoped?.settings ?? null)
          : (draft?.settings ?? null),
      };
    }),
  );
}

function sameLandingLocalPlacement(
  left: LandingDraftTab,
  right: LandingDraftTab,
): boolean {
  return (
    left.namedHostId === right.namedHostId &&
    left.ruleHostId === right.ruleHostId &&
    sameKeptWorkspace(left.keptWorkspace, right.keptWorkspace) &&
    left.workspaceSeedPending === right.workspaceSeedPending &&
    left.runSettingsKey === right.runSettingsKey &&
    left.ownershipEpoch === right.ownershipEpoch
  );
}

function sameKeptWorkspace(
  left: LandingDraftWorkspaceSnapshot | undefined,
  right: LandingDraftWorkspaceSnapshot | undefined,
): boolean {
  return left === undefined || right === undefined
    ? left === right
    : sameLandingDraftWorkspace(left, right);
}

function areLandingDraftsEqual(
  left: ReadonlyArray<LandingDraftTab>,
  right: ReadonlyArray<LandingDraftTab>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].id !== right[index].id) return false;
    // [Rev2/H2] Compare content + selection BY VALUE, excluding `lastTouchedAt`.
    // The inbound desktop projection rebuilds `content` (and stamps a fresh
    // timestamp) every echo; reference/timestamp comparison would never
    // short-circuit, so every echo would replace state and re-derive titles.
    if (!sameJsonContent(left[index].content, right[index].content)) {
      return false;
    }
    if (!sameDraftSelection(left[index].selection, right[index].selection)) {
      return false;
    }
    if (
      !sameNullableChatRunSettings(left[index].settings, right[index].settings)
    ) {
      return false;
    }
    if (
      !sameLandingDraftWorkspace(left[index].workspace, right[index].workspace)
    ) {
      return false;
    }
    if (left[index].closed !== right[index].closed) return false;
    if (left[index].closedOnThisDevice !== right[index].closedOnThisDevice)
      return false;
    // Local provenance moves without a content edit: another window choosing
    // the Terminal login on purpose changes only this.
    if (
      left[index].accountFollowsDefault !== right[index].accountFollowsDefault
    ) {
      return false;
    }
    if (
      !sameStoredReturnedSandbox(
        left[index].returnedSandbox,
        right[index].returnedSandbox,
      )
    )
      return false;
    if (!sameLandingLocalPlacement(left[index], right[index])) return false;
    if (!sameSandboxSetupFields(left[index], right[index])) return false;
  }
  return true;
}

function sameSandboxSetupFields(
  left: LandingDraftTab,
  right: LandingDraftTab,
): boolean {
  return (
    left.sandboxSetupFixFile?.nodeId === right.sandboxSetupFixFile?.nodeId &&
    JSON.stringify(left.sandboxSetupOrigin) ===
      JSON.stringify(right.sandboxSetupOrigin) &&
    sameSandboxSetupStage(left.sandboxSetupStage, right.sandboxSetupStage)
  );
}

function uniqueLandingDrafts(
  drafts: ReadonlyArray<LandingDraftTab>,
): ReadonlyArray<LandingDraftTab> {
  const seen = new Set<string>();
  return drafts.flatMap((draft) => {
    if (
      seen.has(draft.id) ||
      (!landingSiblingPending(draft.id) &&
        landingDraftPresentation(draft.id, undefined) === "retired")
    )
      return [];
    seen.add(draft.id);
    return [draft];
  });
}

// Project the current in-memory drafts to the desktop per-window store. Used by
// the store subscription (on every local edit) AND by the [B1] empty-inbound
// guard, which re-projects truth so a spurious empty snapshot on disk is
// overwritten. Safe to call directly during a guard trip: it does not touch the
// `applyingDesktopProjection` flag, and main suppresses the echo of a window's
// own update, so no inbound loop results.
function siblingProjection(projected: DesktopPerWindowLandingDraft) {
  return projected.localContentEditId === undefined
    ? {}
    : { siblingSequence: ++siblingSequence, siblingDraft: projected };
}

function projectLandingDraftsToDesktop(
  state: LandingDraftStoreState,
  previous: LandingDraftStoreState | null,
): void {
  if (desktopProjectionBridge === null) return;
  const old = new Map(previous?.drafts.map((draft) => [draft.id, draft]));
  const edits: LandingDraftEdit[] = [];
  for (const draft of state.drafts) {
    const before = old.get(draft.id);
    old.delete(draft.id);
    if (before === draft) continue;
    const projected = projectLandingDraftForDesktop(draft);
    if (before === undefined) {
      edits.push({
        kind: "create",
        draft: projected,
        clearRevision: landingClearFence,
      });
      continue;
    }
    const fields = changedLandingFields(
      projectLandingDraftForDesktop(before),
      projected,
    );
    if (Object.keys(fields).length > 0) {
      const recovery = appliedLandingRecoveries.get(draft.id);
      if (recovery !== undefined) edits.push(recovery);
      edits.push({
        kind: "set",
        draftId: draft.id,
        ownershipEpoch: before.ownershipEpoch ?? null,
        ...siblingProjection(projected),
        fields,
        clearRevision: landingClearFence,
      });
    }
  }
  for (const draft of old.values()) {
    const recovery = appliedLandingRecoveries.get(draft.id);
    if (recovery !== undefined) {
      edits.push(recovery);
      appliedLandingRecoveries.delete(draft.id);
    }
    if (stagedProjectionRemovals.delete(draft)) continue;
    edits.push({
      kind: "remove",
      draftId: draft.id,
      ownershipEpoch: draft.ownershipEpoch ?? null,
    });
  }
  if (edits.length === 0 && previous?.activeDraftId === state.activeDraftId)
    return;
  void desktopProjectionBridge.update({
    landingDraftEdits: edits,
    activeLandingDraftId: state.activeDraftId,
  });
}

function changedLandingFields(
  before: DesktopPerWindowLandingDraft,
  after: DesktopPerWindowLandingDraft,
): Readonly<Record<string, DesktopJsonValue>> {
  const {
    id: _id,
    settings: _settings,
    ownershipEpoch: _epoch,
    ...fields
  } = after;
  const prior = new Map<string, DesktopJsonValue>(Object.entries(before));
  const next = new Map<string, DesktopJsonValue>(Object.entries(fields));
  return Object.fromEntries(
    [...new Set([...prior.keys(), ...next.keys()])]
      .filter(
        (key) =>
          key !== "id" &&
          key !== "settings" &&
          key !== "ownershipEpoch" &&
          JSON.stringify(prior.get(key)) !== JSON.stringify(next.get(key)),
      )
      .map((key) => [key, next.get(key) ?? null]),
  );
}

useLandingDraftStore.subscribe((state, previous) => {
  if (desktopProjectionBridge === null || applyingDesktopProjection) return;
  projectLandingDraftsToDesktop(state, previous);
});

// Browser storage and Zustand hydration are synchronous. Drain the old editor
// against its own key, then reset without publishing an empty incoming bucket.
useAuthStore.subscribe((auth) => {
  const next = auth.contextMetadata?.userId ?? null;
  if (
    next === browserOwner ||
    !localPersistenceEnabled ||
    accountPreferencesServedByMainProcess()
  )
    return;
  try {
    draftRuntimeRegistry.teardown();
  } catch (error) {
    appLogger.warn("[landing-draft] outgoing editor could not be saved", {
      error: describeLogError(error),
    });
  }
  if (
    browserOwner !== null &&
    failedWriteOwner === browserOwner &&
    !savedForAccount(browserOwner)
  )
    unsavedByAccount.set(browserOwner, landingDraftView());
  failedWriteOwner = null;
  if (isWebApp() && browserOwner !== null)
    leftView = { owner: browserOwner, view: readLandingDraftView() };
  resetLandingDraftsForAccountChange();
  forgetLandingRows();
  browserOwner = next;
  if (isWebApp()) browserLifetime = availablePhoneDraftLifetime();
  useLandingDraftStore.persist.setOptions({ name: landingDraftKey(next) });
  if (next !== null) restoreAccountBucket(next);
});

function hasSharedLandingEntry(): boolean {
  return (
    window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY) !== null ||
    window.localStorage.getItem(
      deviceOnlyDraftsKey(LANDING_DRAFT_PERSIST_KEY),
    ) !== null
  );
}

function restoreAccountBucket(next: string): void {
  const kept = unsavedByAccount.get(next);
  if (kept === undefined) {
    void useLandingDraftStore.persist.rehydrate();
    if (isWebApp()) {
      noteLoadedRows(landingDraftKey(next));
      // The account was only gone for a moment: a sign-in store that could
      // not be read is no sign-out, and this tab's tabs stay open too.
      if (leftView?.owner === next) restoreLandingDraftView(leftView.view);
    }
    return;
  }
  unsavedByAccount.delete(next);
  try {
    useLandingDraftStore.setState(kept);
  } catch (error) {
    appLogger.warn("[landing-draft] kept edits could not be saved", {
      error: describeLogError(error),
    });
    return;
  }
  if (isWebApp()) {
    takeInEveryLandingRow();
    return;
  }
  if (browserOwner === next && hasSharedLandingEntry())
    void useLandingDraftStore.persist.rehydrate();
}

function landingDraftView(): Partial<LandingDraftStoreState> {
  const { drafts, omittedDrafts, activeDraftId, resumeDraftId } =
    useLandingDraftStore.getState();
  return { drafts, omittedDrafts, activeDraftId, resumeDraftId };
}

function savedForAccount(owner: string): boolean {
  const { partialize, version } = useLandingDraftStore.persist.getOptions();
  try {
    landingDraftStorage.setItem(
      landingDraftKey(owner),
      JSON.stringify({
        state: partialize?.(useLandingDraftStore.getState()),
        version,
      }),
    );
    return (
      !isWebApp() ||
      !useLandingDraftStore.getState().drafts.some(holdsRefusedText)
    );
  } catch {
    return false;
  }
}

// A clear in any window empties this window's landing drafts, and the
// subscription above removes them from the main process's copy of the window.
// From then on this window's edits name the clear, and a projection main made
// before it is not taken. A clear a projection already applied empties
// nothing typed since.
subscribeDraftsClear((revision) => {
  if (revision > landingClearFence) emptyForClear(revision);
});

/** A fresh window's drafts and clear fence, for a test that shares this module. */
export function resetLandingDraftsForTests(): void {
  landingClearFence = 0;
  failedWriteOwner = null;
  unsavedByAccount.clear();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
}

/** Retire the runtimes before they can project content from before the Clear. */
function emptyForClear(revision: number): void {
  forgetSiblingDeliveries();
  landingClearFence = revision;
  failedWriteOwner = null;
  unsavedByAccount.clear();
  appliedLandingRecoveries.clear();
  // Their runtimes go first, so none writes back what it held.
  draftRuntimeRegistry.clearAll();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  landingDraftClearApplied(revision);
}

/**
 * The saved row of a closed start-page draft converted from the retired
 * prompt stash, as the window's projection writes it: main installs it into
 * the window's landing drafts, and the window hears it as a restored row.
 */
export function legacyStashLandingRow(input: {
  readonly id: string;
  readonly content: JsonContent;
  readonly lastTouchedAt: number;
}): DesktopPerWindowLandingDraft {
  return projectLandingDraftForDesktop({
    id: input.id,
    content: input.content,
    selection: null,
    lastTouchedAt: input.lastTouchedAt,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    workspaceSeedPending: false,
    ...freshLandingMirrorState(),
    generation: 1,
    localContentGeneration: 1,
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
  });
}

function installedLandingContent(): Pick<
  LandingDraftTab,
  "generation" | "localContentGeneration"
> {
  // Desktop keeps the pending generation across a switch or restart. An
  // editor edit id would block main from upgrading a recovery's images.
  return landingDraftsUseDesktopProjection()
    ? { generation: 1, localContentGeneration: 1 }
    : { generation: 1 };
}

function landingContentEdit(
  draft: LandingDraftTab,
  kind: "editor" | "metadata",
): Pick<
  LandingDraftTab,
  | "generation"
  | "localContentGeneration"
  | "localContentEditId"
  | "keepSubmittedContent"
> {
  const generation = draft.generation + 1;
  let localContentEditId = draft.localContentEditId;
  if (desktopProjectionBridge !== null) {
    const id = uuidv4();
    localContentEditId =
      kind === "metadata"
        ? landingMetadataEditId(draft.localContentEditId, id)
        : id;
  }
  return {
    generation,
    localContentGeneration: generation,
    keepSubmittedContent: undefined,
    localContentEditId,
  };
}

function projectLandingMirrorState(
  draft: LandingDraftTab,
): Pick<
  DesktopPerWindowLandingDraft,
  | "mirrorHostId"
  | "authoredDigest"
  | "mirrorBase"
  | "mirrorOutstanding"
  | "keepSubmittedContent"
  | "localContentEdit"
  | "localContentEditId"
> {
  const mirrorHostId =
    draft.ownerHostId ??
    (draft.adoption.state === "adopted" ? draft.adoption.hostId : null);
  return {
    ...(draft.localContentEditId === undefined
      ? {}
      : { localContentEditId: draft.localContentEditId }),
    ...(mirrorHostId === null ? {} : { mirrorHostId }),
    ...(draft.localContentEditId && draft.adoption.state === "adopted"
      ? { authoredDigest: localLandingAuthoredDigest(draft) }
      : {}),
    ...(draft.mirrorOutstanding
      ? { mirrorOutstanding: draft.mirrorOutstanding }
      : {}),
    ...(draft.mirrorBase ? { mirrorBase: draft.mirrorBase } : {}),
    ...(draft.keepSubmittedContent ? { keepSubmittedContent: true } : {}),
    ...((draft.localContentGeneration ?? 0) > draft.syncedGeneration
      ? { localContentEdit: true }
      : {}),
  };
}

function projectDisplacedRecovery(
  draft: LandingDraftTab,
  recovery: NonNullable<InstallLandingDraftInput["displacedRecovery"]>,
): boolean {
  if (desktopProjectionBridge === null) return false;
  // Main checks that this window can still recover the prompt before
  // publishing the saved draft back to the renderer.
  void desktopProjectionBridge.update({
    landingDraftEdits: [
      {
        kind: "create",
        draft: projectLandingDraftForDesktop(draft),
        clearRevision: recovery.clearRevision,
        recovery: recovery.authority,
      },
    ],
  });
  return true;
}

export function projectLandingDraftForDesktop(
  draft: LandingDraftTab,
): DesktopPerWindowLandingDraft {
  // T6: emit the real hash-only editor JSON, the cursor, and the edit time.
  // Desktop serialization seam [Mechanism A]: strip a paste's still-pending b64
  // node first so the projected draft is hash-only — this covers BOTH the store
  // subscription and the [B1] empty-inbound guard re-projection (both route
  // through here). Same narrowed accepted imperfection as the persist
  // `partialize`, and the same caret rule: a strip that removes a node shifts
  // every position after it, so the selection is taken from the stripped pair
  // rather than from `draft` directly.
  const stripped = stripBase64ImageNodesWithSelection(
    draft.content,
    draft.selection,
  );
  const content = landingDraftContentToDesktopValue(stripped.content);
  return {
    id: draft.id,
    ...projectLandingMirrorState(draft),
    ...(draft.ownershipEpoch === undefined
      ? {}
      : { ownershipEpoch: draft.ownershipEpoch }),
    // `content` is plain JSON already; the walker reproduces it as a
    // `DesktopJsonValue` without a cast (`JsonContent`'s `unknown`-valued attrs
    // are not structurally assignable to `DesktopJsonValue`).
    //
    // A device-only draft's goes in `deviceOnly` with its marker, and its
    // `content` is null: every reader that predates it (the window store in
    // main, an older renderer) drops a row with no content, so it neither
    // shows the draft nor hands it to the mirror.
    content: draft.intro === undefined ? content : null,
    // `DraftSelection` lacks an index signature, so rebuild it as a fresh
    // record literal (numbers) to satisfy `DesktopJsonValue` without a cast.
    selection:
      stripped.selection === null
        ? null
        : { from: stripped.selection.from, to: stripped.selection.to },
    lastTouchedAt: draft.lastTouchedAt,
    settings: accountPreferencesServedByMainProcess()
      ? null
      : chatRunSettingsToDesktopValue(draft.settings),
    workspace: landingDraftWorkspaceToDesktopValue(draft.workspace),
    ...(draft.workspaceSeedPending === undefined
      ? {}
      : { workspaceSeedPending: draft.workspaceSeedPending }),
    closed: draft.closed,
    ...closedOnThisDeviceField(draft.closedOnThisDevice),
    ...(draft.runSettingsKey === undefined
      ? {}
      : { runSettingsKey: draft.runSettingsKey }),
    ...(draft.returnedSandbox === null
      ? {}
      : { returnedSandbox: returnedSandboxToJson(draft.returnedSandbox) }),
    ...(!accountPreferencesServedByMainProcess() && draft.accountFollowsDefault
      ? { accountFollowsDefault: true }
      : {}),
    ...(draft.namedHostId === null ? {} : { namedHostId: draft.namedHostId }),
    ...projectPlacementFields(draft),
    ...(draft.sandboxSetupFixFile === undefined
      ? {}
      : { sandboxSetupFixFile: { ...draft.sandboxSetupFixFile } }),
    ...(draft.sandboxSetupOrigin === undefined
      ? {}
      : {
          sandboxSetupOrigin: {
            ...draft.sandboxSetupOrigin,
            repository: { ...draft.sandboxSetupOrigin.repository },
          },
        }),
    ...(draft.sandboxSetupStage === undefined
      ? {}
      : {
          sandboxSetupStage: sandboxSetupStageToJson(draft.sandboxSetupStage),
        }),
    ...(draft.intro === undefined
      ? {}
      : {
          deviceOnly: {
            content,
            intro: landingDraftIntroToDesktopValue(draft.intro),
          },
        }),
  };
}

/** The marker as plain JSON, rebuilt field by field, as the payload carries it. */
function landingDraftIntroToDesktopValue(
  intro: LandingDraftIntro,
): DesktopJsonValue {
  return {
    kind: intro.kind,
    badgeColor: intro.badgeColor,
    openedAt: intro.openedAt,
    accountId: intro.accountId,
    hostId: intro.hostId,
    ...(intro.environment === undefined
      ? {}
      : { environment: toDesktopJsonValue(intro.environment) }),
    ...(intro.provisional === undefined
      ? {}
      : { provisional: toDesktopJsonValue(intro.provisional) }),
  };
}

/**
 * Reproduce the editor JSON as a `DesktopJsonValue`. The content is hash-only
 * plain JSON, but `JsonContent`'s `Record<string, unknown>` attrs make it
 * structurally unassignable to `DesktopJsonValue`, so walk it (mirroring the
 * desktop-side `parseJsonValue`) instead of casting. Bounded - no base64.
 */
function landingDraftContentToDesktopValue(
  content: JsonContent,
): DesktopJsonValue {
  return toDesktopJsonValue(content);
}

function toDesktopJsonValue(value: unknown): DesktopJsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    return value.flatMap((entry) =>
      entry === undefined ? [] : [toDesktopJsonValue(entry)],
    );
  }
  if (isRecord(value)) {
    const out: Record<string, DesktopJsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      out[key] = toDesktopJsonValue(entry);
    }
    return out;
  }
  return null;
}

function parseNamedHostId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseChatRunSettings(value: unknown): ChatRunSettings | null {
  if (value === null || value === undefined) return null;
  const parsed = chatRunSettingsSchema.safeParse(value);
  return parsed.success ? { ...parsed.data, ultracode: false } : null;
}

function copyChatRunSettings(
  settings: ChatRunSettingsPreUltracode | null,
): ChatRunSettings | null {
  return settings === null ? null : { ...settings, ultracode: false };
}

export function sameNullableChatRunSettings(
  left: ChatRunSettings | null,
  right: ChatRunSettings | null,
): boolean {
  if (left === null || right === null) return left === right;
  return sameChatRunSettings(left, right);
}

function sameChatRunSettings(a: ChatRunSettings, b: ChatRunSettings): boolean {
  return (
    a.ultracode === b.ultracode &&
    JSON.stringify(normalizeChatRunSettings(a)) ===
      JSON.stringify(normalizeChatRunSettings(b))
  );
}

function chatRunSettingsToDesktopValue(
  settings: ChatRunSettings | null,
): DesktopJsonValue | null {
  return settings === null ? null : normalizeChatRunSettings(settings);
}

function normalizeChatRunSettings(
  settings: ChatRunSettings,
): Record<string, DesktopJsonValue> {
  return {
    harnessId: settings.harnessId,
    model: settings.model,
    permissionMode: settings.permissionMode,
    reasoningEffort: settings.reasoningEffort,
    serviceTier: settings.serviceTier,
    agentMode: settings.agentMode,
    // `??` guards a pre-profile persisted blob (the field is missing, not
    // `null`, on an old serialized `ChatRunSettings`).
    profileId: settings.profileId ?? null,
  };
}

function seedWorkspaceFromMemory(
  draft: LandingDraftTab,
  hostId: string,
  unseeded: boolean,
): LandingDraftWorkspaceSnapshot {
  if (!(draft.workspaceSeedPending ?? unseeded)) return draft.workspace;
  const remembered = readLandingDraftWorkspaceSnapshotForHost(hostId);
  return remembered === null ||
    remembered.folders.length === 0 ||
    sameLandingDraftWorkspace(remembered, draft.workspace)
    ? draft.workspace
    : remembered;
}

function readLandingDraftWorkspaceSnapshotForHost(
  hostId: string | null,
): LandingDraftWorkspaceSnapshot | null {
  // An index hold can publish individual replayed edits before it finishes.
  // Taking one as a default would keep it in the draft after recovery.
  if (!isPreferenceServed(WORKSPACE_FOLDERS_KEY)) return null;
  const bucket = selectWorkspaceFoldersBucket(
    useWorkspaceFoldersStore.getState(),
    hostId,
  );
  return normalizeLandingDraftWorkspace({
    folders: [...bucket.folders],
    folderInfoByPath: copyWorkspaceFolderInfoByPath(bucket.folderInfoByPath),
    primaryPath: bucket.primaryPath,
  });
}

export function emptyLandingDraftWorkspaceSnapshot(): LandingDraftWorkspaceSnapshot {
  return {
    folders: [],
    folderInfoByPath: {},
    primaryPath: null,
  };
}

function updateDraftWorkspace(
  state: Pick<LandingDraftStoreState, "drafts">,
  id: string,
  update: (
    workspace: LandingDraftWorkspaceSnapshot,
  ) => LandingDraftWorkspaceSnapshot,
  seedPendingOnChange: boolean,
): Pick<LandingDraftStoreState, "drafts"> {
  const draft = state.drafts.find((d) => d.id === id);
  if (draft === undefined) return state;
  const nextWorkspace = update(draft.workspace);
  if (sameLandingDraftWorkspace(draft.workspace, nextWorkspace)) return state;
  return {
    drafts: state.drafts.map((d) =>
      d.id === id
        ? {
            ...d,
            workspace: nextWorkspace,
            workspaceSeedPending: seedPendingOnChange,
            ...landingContentEdit(d, "metadata"),
          }
        : d,
    ),
  };
}

/** Replaces where the rule put the draft. Not an edit: nothing is published. */
function updateDraftPlacement(
  state: Pick<LandingDraftStoreState, "drafts">,
  id: string,
  placement: PlacementFields,
): Pick<LandingDraftStoreState, "drafts"> {
  const draft = state.drafts.find((d) => d.id === id);
  if (
    draft === undefined ||
    (draft.ruleHostId === placement.ruleHostId &&
      sameKeptWorkspace(draft.keptWorkspace, placement.keptWorkspace))
  )
    return state;
  const { ruleHostId: _host, keptWorkspace: _kept, ...rest } = draft;
  return {
    drafts: state.drafts.map((d) =>
      d.id === id ? { ...rest, ...placement } : d,
    ),
  };
}

function draftOnRuleSandbox(draft: PlacementFields): boolean {
  return draft.ruleHostId !== undefined && isSandboxHostId(draft.ruleHostId);
}

/** The draft's own folders are a sandbox's: a computer's are, or would be, aside. */
function draftFoldersAside(draft: PlacementFields): boolean {
  return draft.keptWorkspace !== undefined || draftOnRuleSandbox(draft);
}

/**
 * The folders a draft's host document carries. On a sandbox it was moved to by
 * itself these are the ones set aside: the sandbox's own stay on this device.
 */
export function landingDocumentWorkspace(
  draft: PlacementFields & Pick<LandingDraftTab, "workspace">,
): LandingDraftWorkspaceSnapshot {
  return draftFoldersAside(draft)
    ? (draft.keptWorkspace ?? emptyLandingDraftWorkspaceSnapshot())
    : draft.workspace;
}

/** Where a host document's folders go: aside on a sandbox the draft was moved to. */
function foldersFromHostDocument(
  workspace: LandingDraftWorkspaceSnapshot,
  existing: LandingDraftTab | undefined,
): Pick<LandingDraftTab, "workspace"> & PlacementFields {
  if (existing === undefined) return { workspace };
  const placement = placementFieldsOf(existing);
  if (!draftFoldersAside(existing))
    // Folders this device remembered are in no document until the next edit.
    return existing.workspaceSeedPending === true &&
      workspace.folders.length === 0
      ? { workspace: existing.workspace, ...placement }
      : { workspace, ...placement };
  return sameLandingDraftWorkspace(
    landingDocumentWorkspace(existing),
    workspace,
  )
    ? { workspace: existing.workspace, ...placement }
    : {
        workspace: existing.workspace,
        ...placement,
        keptWorkspace: workspace,
      };
}

interface PlacedDraftFolders {
  readonly workspace: LandingDraftWorkspaceSnapshot;
  /** The folders are the host's remembered ones, known or not: no choice yet. */
  readonly pending: boolean;
  /** The computer's folders to keep aside, or `null`. */
  readonly kept: LandingDraftWorkspaceSnapshot | null;
}

/** The folders `draft` has on `hostId`, and the ones it keeps aside there. */
function placedDraftFolders(
  draft: LandingDraftTab,
  hostId: string,
  byRule: boolean,
): PlacedDraftFolders {
  const stays: PlacedDraftFolders = {
    workspace: draft.workspace,
    pending: draft.workspaceSeedPending ?? false,
    kept: draft.keptWorkspace ?? null,
  };
  const leavesSandbox = draftOnRuleSandbox(draft);
  const remembered = (): Omit<PlacedDraftFolders, "kept"> => ({
    workspace:
      readLandingDraftWorkspaceSnapshotForHost(hostId) ??
      emptyLandingDraftWorkspaceSnapshot(),
    pending: true,
  });
  if (isSandboxHostId(hostId)) {
    if (!byRule || draft.ruleHostId === hostId) return stays;
    // What a sandbox gave the draft is nobody's choice to keep.
    const own =
      leavesSandbox || draft.workspaceSeedPending === true
        ? null
        : draft.workspace;
    return { ...remembered(), kept: draft.keptWorkspace ?? own };
  }
  if (draft.keptWorkspace !== undefined)
    return { workspace: draft.keptWorkspace, pending: false, kept: null };
  return leavesSandbox ? { ...remembered(), kept: null } : stays;
}

export function mergeLandingDraftWorkspaceFolders(
  workspace: LandingDraftWorkspaceSnapshot,
  folders: ReadonlyArray<WorkspaceFolderInfo>,
): LandingDraftWorkspaceSnapshot {
  const accumulator = {
    folders: [...workspace.folders],
    folderSet: new Set(workspace.folders),
    folderInfoByPath: copyWorkspaceFolderInfoByPath(workspace.folderInfoByPath),
    changed: false,
  };
  for (const folder of folders) {
    const path = folder.path.trim();
    if (path.length === 0) continue;
    if (!accumulator.folderSet.has(path)) {
      accumulator.folders.push(path);
      accumulator.folderSet.add(path);
      accumulator.changed = true;
    }
    const existing = Object.hasOwn(accumulator.folderInfoByPath, path)
      ? accumulator.folderInfoByPath[path]
      : null;
    if (
      existing === null ||
      existing.name !== folder.name ||
      existing.hostId !== folder.hostId ||
      !sameRepoIdentifier(existing.repoIdentifier, folder.repoIdentifier)
    ) {
      accumulator.folderInfoByPath[path] = {
        path,
        name: folder.name,
        repoIdentifier: copyRepoIdentifier(folder.repoIdentifier),
        hostId: folder.hostId,
      };
      accumulator.changed = true;
    }
  }
  if (!accumulator.changed) return workspace;
  return normalizeLandingDraftWorkspace({
    ...workspace,
    folders: accumulator.folders,
    folderInfoByPath: accumulator.folderInfoByPath,
  });
}

export function removeLandingDraftWorkspaceFolder(
  workspace: LandingDraftWorkspaceSnapshot,
  folderPath: string,
): LandingDraftWorkspaceSnapshot {
  if (!workspace.folders.includes(folderPath)) return workspace;
  const nextInfoByPath = { ...workspace.folderInfoByPath };
  delete nextInfoByPath[folderPath];
  const nextFolders = workspace.folders.filter((path) => path !== folderPath);
  return {
    ...workspace,
    folders: nextFolders,
    folderInfoByPath: nextInfoByPath,
    // Deterministic fallback to the first remaining folder when the removed
    // folder WAS the explicit primary; `resolvePrimaryPath` also covers the
    // "no folders left" case (`null`).
    primaryPath: resolvePrimaryPath(nextFolders, workspace.primaryPath),
  };
}

/**
 * Sets the explicit primary folder for a draft/modal workspace snapshot,
 * matching the `mergeLandingDraftWorkspaceFolders` / `removeLandingDraft-
 * WorkspaceFolder` pure-helper pattern so every action (draft store, modal
 * store) routes through one implementation. No-op (same reference) when
 * `folderPath` isn't a member of the snapshot, or is already primary.
 */
export function setLandingDraftWorkspacePrimary(
  workspace: LandingDraftWorkspaceSnapshot,
  folderPath: string,
): LandingDraftWorkspaceSnapshot {
  if (!workspace.folders.includes(folderPath)) return workspace;
  if (workspace.primaryPath === folderPath) return workspace;
  return { ...workspace, primaryPath: folderPath };
}

export function parseLandingDraftWorkspaceSnapshot(
  value: unknown,
): LandingDraftWorkspaceSnapshot {
  if (!isRecord(value)) return emptyLandingDraftWorkspaceSnapshot();
  const folderInfoByPath = parseWorkspaceFolderInfoByPath(
    value.folderInfoByPath,
  );
  const folders = parseWorkspaceFolders(value.folders, folderInfoByPath);
  return normalizeLandingDraftWorkspace({
    folders,
    folderInfoByPath,
    primaryPath: parsePersistedPrimaryPath(value.primaryPath),
  });
}

function parsePersistedPrimaryPath(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseWorkspaceFolders(
  value: unknown,
  folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((entry) => {
    if (typeof entry !== "string") return [];
    if (!Object.hasOwn(folderInfoByPath, entry)) return [];
    if (seen.has(entry)) return [];
    seen.add(entry);
    return [entry];
  });
}

function parseWorkspaceFolderInfoByPath(
  value: unknown,
): Readonly<Record<string, WorkspaceFolderInfo>> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([path, entry]) => {
      const parsed = parseWorkspaceFolderInfo(entry, path);
      return parsed === null ? [] : [[path, parsed]];
    }),
  );
}

function parseWorkspaceFolderInfo(
  value: unknown,
  expectedPath: string,
): WorkspaceFolderInfo | null {
  if (!isRecord(value)) return null;
  if (typeof value.path !== "string" || typeof value.name !== "string") {
    return null;
  }
  if (value.path !== expectedPath) return null;
  const hostId =
    typeof value.hostId === "string" && value.hostId.length > 0
      ? value.hostId
      : null;
  return {
    path: value.path,
    name: value.name,
    repoIdentifier: parseRepoIdentifier(value.repoIdentifier),
    hostId,
  };
}

function parseRepoIdentifier(
  value: unknown,
): WorkspaceFolderInfo["repoIdentifier"] {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  if (typeof value.owner !== "string" || typeof value.repo !== "string") {
    return null;
  }
  return { owner: value.owner, repo: value.repo };
}

function normalizeLandingDraftWorkspace(
  workspace: LandingDraftWorkspaceSnapshot,
): LandingDraftWorkspaceSnapshot {
  // Cap eviction must never silently move primary: trim the oldest
  // SECONDARY folders first, keeping the resolved primary's slot intact.
  const folders = trimFoldersPreservingPrimary(
    workspace.folders,
    workspace.primaryPath,
    MAX_DRAFT_WORKSPACE_FOLDERS,
  );
  const folderSet = new Set(folders);
  return {
    ...workspace,
    folders,
    folderInfoByPath: filterWorkspaceFolderInfoToFolders(
      workspace.folderInfoByPath,
      folderSet,
    ),
    primaryPath: resolvePrimaryPath(folders, workspace.primaryPath),
  };
}

function filterWorkspaceFolderInfoToFolders(
  infoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
  folderSet: ReadonlySet<string>,
): Record<string, WorkspaceFolderInfo> {
  return Object.fromEntries(
    Object.entries(infoByPath).flatMap(([path, info]) =>
      folderSet.has(path) ? [[path, info]] : [],
    ),
  );
}

function copyWorkspaceFolderInfoByPath(
  infoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
): Record<string, WorkspaceFolderInfo> {
  return Object.fromEntries(
    Object.entries(infoByPath).map(([path, info]) => [
      path,
      {
        path: info.path,
        name: info.name,
        repoIdentifier: copyRepoIdentifier(info.repoIdentifier),
        hostId: info.hostId,
      },
    ]),
  );
}

function copyRepoIdentifier(
  repoIdentifier: WorkspaceFolderInfo["repoIdentifier"],
): WorkspaceFolderInfo["repoIdentifier"] {
  return repoIdentifier === null
    ? null
    : { owner: repoIdentifier.owner, repo: repoIdentifier.repo };
}

export function sameLandingDraftWorkspace(
  a: LandingDraftWorkspaceSnapshot,
  b: LandingDraftWorkspaceSnapshot,
): boolean {
  return (
    a.primaryPath === b.primaryPath &&
    sameStringArrays(a.folders, b.folders) &&
    sameWorkspaceFolderInfoByPath(a.folderInfoByPath, b.folderInfoByPath)
  );
}

function sameStringArrays(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameWorkspaceFolderInfoByPath(
  a: Readonly<Record<string, WorkspaceFolderInfo>>,
  b: Readonly<Record<string, WorkspaceFolderInfo>>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => {
    const aInfo = a[key];
    const bInfo = b[key];
    return (
      Object.hasOwn(b, key) &&
      aInfo.path === bInfo.path &&
      aInfo.name === bInfo.name &&
      aInfo.hostId === bInfo.hostId &&
      sameRepoIdentifier(aInfo.repoIdentifier, bInfo.repoIdentifier)
    );
  });
}

function sameRepoIdentifier(
  a: WorkspaceFolderInfo["repoIdentifier"],
  b: WorkspaceFolderInfo["repoIdentifier"],
): boolean {
  if (a === null || b === null) return a === b;
  return a.owner === b.owner && a.repo === b.repo;
}

function landingDraftWorkspaceToDesktopValue(
  workspace: LandingDraftWorkspaceSnapshot,
): DesktopJsonValue {
  const normalizedWorkspace = normalizeLandingDraftWorkspace(workspace);
  return {
    folders: [...normalizedWorkspace.folders],
    folderInfoByPath: workspaceFolderInfoByPathToDesktopValue(
      normalizedWorkspace.folderInfoByPath,
    ),
    primaryPath: normalizedWorkspace.primaryPath,
  };
}

function workspaceFolderInfoByPathToDesktopValue(
  infoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
): DesktopJsonValue {
  return Object.fromEntries(
    Object.entries(infoByPath).map(([path, info]) => [
      path,
      {
        path: info.path,
        name: info.name,
        hostId: info.hostId,
        repoIdentifier:
          info.repoIdentifier === null
            ? null
            : {
                owner: info.repoIdentifier.owner,
                repo: info.repoIdentifier.repo,
              },
      },
    ]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameDraftSelection(
  a: DraftSelection | null,
  b: DraftSelection | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.from === b.from && a.to === b.to;
}

type DesktopLandingMirrorFields = Pick<
  LandingDraftTab,
  | "adoption"
  | "hostRevision"
  | "mirrorBase"
  | "mirrorOutstanding"
  | "numberedBy"
  | "generation"
  | "localContentGeneration"
  | "syncedGeneration"
  | "ownerHostId"
  | "origin"
  | "supersedes"
  | "supersedesRevision"
  | "publication"
>;

function freshLandingMirrorFields(): Omit<
  DesktopLandingMirrorFields,
  "localContentGeneration"
> {
  return {
    adoption: UNADOPTED_LANDING_DRAFT,
    hostRevision: 0,
    generation: 0,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
  };
}

export function freshLandingMirrorState(): Omit<
  DesktopLandingMirrorFields,
  "localContentGeneration"
> &
  Pick<
    LandingDraftTab,
    "closed" | "returnedSandbox" | "accountFollowsDefault" | "namedHostId"
  > {
  return {
    ...freshLandingMirrorFields(),
    closed: false,
    returnedSandbox: null,
    accountFollowsDefault: false,
    namedHostId: null,
  };
}

function persistedContentGeneration(draft: LandingDraftTab) {
  // A missing marker already restores as the current dirty generation.
  // Avoid expanding every legacy draft when saving the first new edit.
  if (draft.localContentGeneration === draft.generation) return undefined;
  if (draft.localContentGeneration !== undefined)
    return draft.localContentGeneration;
  // Zero distinguishes a pending tab gesture from an authored edit.
  return draft.generation > draft.syncedGeneration && draft.mirrorBase
    ? 0
    : undefined;
}

function restoredContentGeneration(
  marker: unknown,
  {
    generation,
    syncedGeneration,
  }: Pick<LandingDraftTab, "generation" | "syncedGeneration">,
) {
  if (generation === syncedGeneration) return {};
  if (
    typeof marker !== "number" ||
    !Number.isSafeInteger(marker) ||
    marker < 0 ||
    marker > generation
  )
    return { localContentGeneration: generation };
  return marker > syncedGeneration ? { localContentGeneration: marker } : {};
}

function parseLandingMirrorFields(
  raw: Record<string, unknown>,
): Pick<
  LandingDraftTab,
  | "adoption"
  | "hostRevision"
  | "mirrorBase"
  | "mirrorOutstanding"
  | "keepSubmittedContent"
  | "numberedBy"
  | "localContentGeneration"
  | "generation"
  | "syncedGeneration"
  | "ownerHostId"
  | "origin"
  | "supersedes"
  | "supersedesRevision"
  | "publication"
> {
  const { generation, syncedGeneration } = raw;
  // Current payloads store both counters with the body. Replaying a known
  // clean snapshot as dirty can publish a device-only view to its owner.
  const generations =
    typeof generation === "number" &&
    Number.isSafeInteger(generation) &&
    typeof syncedGeneration === "number" &&
    Number.isSafeInteger(syncedGeneration) &&
    syncedGeneration >= 0 &&
    generation >= syncedGeneration
      ? { generation, syncedGeneration }
      : { generation: 1, syncedGeneration: 0 };
  return {
    adoption: parseLandingAdoption(raw.adoption),
    hostRevision: nonNegativeNumber(raw.hostRevision),
    ...parseLandingMirrorSaves(raw),
    ...(raw.keepSubmittedContent === true
      ? { keepSubmittedContent: true }
      : {}),
    ...parseDraftNumbering(raw.numberedBy),
    ...generations,
    ...restoredContentGeneration(raw.localContentGeneration, generations),
    ownerHostId: parseNullableId(raw.ownerHostId),
    origin: parseDraftOrigin(raw.origin),
    supersedes: parseNullableId(raw.supersedes),
    ...parseSupersedesRevision(raw.supersedesRevision),
    publication: parseDraftPublication(raw.publication),
  };
}

function parseLandingAdoption(value: unknown): LandingDraftAdoption {
  if (!isRecord(value) || value.state !== "adopted") {
    return UNADOPTED_LANDING_DRAFT;
  }
  if (typeof value.hostId !== "string" || value.hostId.length === 0) {
    return UNADOPTED_LANDING_DRAFT;
  }
  return { state: "adopted", hostId: value.hostId };
}

function restoreDesktopLandingMirrorFields(
  saved: Pick<
    DesktopPerWindowLandingDraft,
    | "id"
    | "mirrorHostId"
    | "mirrorBase"
    | "mirrorOutstanding"
    | "localContentEdit"
    | "retainedEdit"
  >,
): DesktopLandingMirrorFields {
  const { mirrorHostId, id } = saved;
  const owner = useAuthStore.getState().contextMetadata?.userId;
  const scoped = (proof: LandingDraftTab["mirrorBase"]) =>
    proof &&
    owner &&
    mirrorHostId &&
    proof.scope === landingSaveScope(id, mirrorHostId, owner, proof)
      ? proof
      : undefined;
  const mirrorBase = scoped(saved.mirrorBase);
  const mirrorOutstanding = scoped(saved.mirrorOutstanding);
  const localContentEdit =
    saved.localContentEdit === true || saved.retainedEdit === true;
  const mirror = {
    ...freshLandingMirrorFields(),
    mirrorBase,
    mirrorOutstanding,
    numberedBy:
      mirrorBase?.storeId === CLOUD_DRAFT_STORE_ID
        ? ("cloud" as const)
        : undefined,
    hostRevision: mirrorBase?.revision ?? 0,
    generation: localContentEdit || mirrorOutstanding ? 1 : 0,
    localContentGeneration: localContentEdit ? 1 : undefined,
  };
  return mirrorHostId === undefined
    ? mirror
    : {
        ...mirror,
        adoption: { state: "adopted", hostId: mirrorHostId },
        ownerHostId: mirrorHostId,
      };
}

function mirrorFieldsFromExisting(
  saved: DesktopPerWindowLandingDraft,
): DesktopLandingMirrorFields {
  const existing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === saved.id);
  if (existing === undefined) {
    return restoreDesktopLandingMirrorFields(saved);
  }
  return {
    adoption: existing.adoption,
    hostRevision: existing.hostRevision,
    mirrorBase: existing.mirrorBase,
    mirrorOutstanding: existing.mirrorOutstanding,
    numberedBy: existing.numberedBy,
    generation: existing.generation,
    localContentGeneration: existing.localContentGeneration,
    syncedGeneration: existing.syncedGeneration,
    ownerHostId: existing.ownerHostId,
    origin: existing.origin,
    supersedes: existing.supersedes,
    supersedesRevision: existing.supersedesRevision,
    publication: existing.publication,
  };
}

function parseNullableId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseDraftOrigin(value: unknown): "own" | "replica" | null {
  return value === "own" || value === "replica" ? value : null;
}

function parseDraftPublication(value: unknown): DraftPublication | null {
  if (!isRecord(value)) return null;
  if (
    value.status !== "unpublished" &&
    value.status !== "current" &&
    value.status !== "behind" &&
    value.status !== "unknown"
  ) {
    return null;
  }
  const lastPublishedAt =
    value.lastPublishedAt === null
      ? null
      : nonNegativeNumber(value.lastPublishedAt);
  const publishedRevision =
    value.publishedRevision === null
      ? null
      : nonNegativeNumber(value.publishedRevision);
  return {
    status: value.status,
    lastPublishedAt:
      value.lastPublishedAt === null ||
      typeof value.lastPublishedAt === "number"
        ? lastPublishedAt
        : null,
    publishedRevision:
      value.publishedRevision === null ||
      typeof value.publishedRevision === "number"
        ? publishedRevision
        : null,
    halted: null,
  };
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

export function landingDraftIsDirty(draftId: string): boolean {
  return (
    landingDraftHasUnsyncedEdit(draftId) && landingDraftMayRestore(draftId)
  );
}

/** Whether a draft here holds an edit no host has confirmed, sent or not. */
export function landingDraftHasUnsyncedEdit(draftId: string): boolean {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  return draft !== undefined && hasUnsyncedEdit(draft);
}

/** An edit no host has confirmed, or text of its opening chat that will be one. */
function hasUnsyncedEdit(draft: LandingDraftTab): boolean {
  return (
    (draft.generation > draft.syncedGeneration && !isCopyOfOwnDraft(draft)) ||
    startPageTextWaits(draft.id)
  );
}

/**
 * Whether the draft `document` supersedes holds work here that `document`
 * does not bring: an edit no host has confirmed, or one still on its way into
 * the draft. Replacing the draft would lose it.
 */
export function supersededDraftHoldsLocalWork(
  document: LandingHostDocument,
): boolean {
  draftRuntimeRegistry.flush(document.supersedes);
  const local = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === document.supersedes);
  if (local === undefined) return false;
  if (draftHasWorkInFlight(local)) return true;
  return (
    // An edit on a copy counts here too: replacing the draft would drop it.
    (local.generation > local.syncedGeneration ||
      startPageTextWaits(local.id)) &&
    landingDraftMayRestore(local.id) &&
    !(
      sameDraftHostContent(local.content, document.portable.content) &&
      sameLandingDraftWorkspace(
        landingDocumentWorkspace(local),
        document.workspace ?? emptyLandingDraftWorkspaceSnapshot(),
      ) &&
      sameNullableChatRunSettings(
        local.settings,
        localDraftPreferencesForHostDocument(document, local).settings,
      )
    )
  );
}

export function restoreLandingMirrorsAfterAccountChange(): void {
  if (!landingDraftsUseDesktopProjection()) return;
  // A window-file snapshot can lag the editor. Drain pending editor changes
  // synchronously, then reconstruct from the same fields the projection saves.
  for (const draft of useLandingDraftStore.getState().drafts) {
    draftRuntimeRegistry.flush(draft.id);
  }
  const wasApplyingProjection = applyingDesktopProjection;
  applyingDesktopProjection = true;
  try {
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) => ({
        ...draft,
        ...restoreDesktopLandingMirrorFields({
          id: draft.id,
          ...projectLandingMirrorState(draft),
          ...(draft.retainedContentEditId === undefined
            ? {}
            : { retainedEdit: true }),
        }),
      })),
    }));
  } finally {
    applyingDesktopProjection = wasApplyingProjection;
  }
}

function changedMirrorBase(
  draft: LandingDraftTab,
  mirrorBase: LandingDraftTab["mirrorBase"],
) {
  return mirrorBase &&
    (draft.mirrorBase?.scope !== mirrorBase.scope ||
      (!draft.mirrorBase.portableSettings && mirrorBase.portableSettings) ||
      draft.mirrorOutstanding)
    ? { mirrorBase, mirrorOutstanding: undefined }
    : {};
}

export function landingDraftRememberSynced(
  draftId: string,
  hostRevision: number,
  collectedGeneration: number,
  {
    ownerHostId,
    numberedBy,
    mirrorBase,
  }: DraftNumberingLine & Pick<LandingDraftTab, "mirrorBase">,
): void {
  // A drafts listing calls this once per row and per tombstone, and every
  // `setState` here re-renders every reader of the drafts and writes the whole
  // store where local persistence is on (web, mobile), so a row this leaves
  // as it was is not written.
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  if (draft === undefined) return;
  // A revision numbers a row on ONE host, so the clamp below belongs to
  // one numbering line and must not outlive it. `adoptLandingDraft` moves
  // a draft to another host WITHOUT resetting `hostRevision`, and that
  // host numbers from scratch - clamping its ACK against the old owner's
  // high-water mark would refuse the new owner's real documents for good.
  // A null on EITHER side is "not known to be a different line": the
  // row's first ACK, or a tombstone that carries no document to ask.
  // Unknown clamps, because never going backward is the safe half. The cloud's
  // count and the computer's own are two lines as well.
  const sameLine =
    continuesDraftNumbering(draft, { numberedBy }) &&
    (ownerHostId === null ||
      draft.ownerHostId === null ||
      draft.ownerHostId === ownerHostId);
  const synced = {
    ...changedMirrorBase(draft, mirrorBase),
    hostRevision: sameLine
      ? Math.max(draft.hostRevision, hostRevision)
      : hostRevision,
    // Clamped behind a newer observed revision: the held revision is
    // another writer's, not this acknowledgement, so the account
    // provenance loses its proof and the row counts as chosen.
    accountFollowsDefault:
      draft.accountFollowsDefault &&
      !(sameLine && hostRevision < draft.hostRevision),
    // Record WHOSE revision this is. Nothing else on the ACK path does,
    // so without it a draft that was only ever published - never sent a
    // host document - keeps a null owner forever, and the frontier check
    // in `applyLandingHostDocument`, which is keyed on owner equality,
    // silently opts out on the most ordinary draft there is.
    ownerHostId:
      hostRevision > 0 && ownerHostId !== null
        ? ownerHostId
        : draft.ownerHostId,
    syncedGeneration:
      collectedGeneration >= draft.generation
        ? draft.generation
        : draft.syncedGeneration,
    // The host holds the row (and the retraction debt) from the first
    // ACK on: the one-shot pointer must not ride a later write.
    supersedes: hostRevision > 0 ? null : draft.supersedes,
    ...(draft.numberedBy === numberedBy ? {} : { numberedBy }),
    // Cleared once the host holds the local edit. An absent key stays absent,
    // so a row the ACK leaves as it was is not written.
    ...(draft.localContentGeneration === undefined ||
    collectedGeneration < draft.localContentGeneration
      ? {}
      : { localContentGeneration: undefined }),
  };
  if (shallow({ ...draft, ...synced }, draft)) return;
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((entry) =>
      entry.id === draftId ? { ...entry, ...synced } : entry,
    ),
  }));
}

/**
 * Marks a draft that its computer has just saved as that computer's own, which
 * otherwise waits for the computer's listing. A row restored on the desktop
 * names an owner and no origin, so a missing origin alone proves nothing.
 */
export function landingDraftRememberOwn(
  draftId: string,
  ownerHostId: string,
): void {
  const provenHere = (draft: LandingDraftTab): boolean =>
    draft.id === draftId &&
    draft.origin === null &&
    draft.ownerHostId === ownerHostId;
  if (!useLandingDraftStore.getState().drafts.some(provenHere)) return;
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) =>
      provenHere(draft) ? { ...draft, origin: "own" } : draft,
    ),
  }));
}

/** Puts the draft into a place's numbering, with this device's text kept. */
export function renumberLandingDraft(
  draftId: string,
  renumbering: DraftRenumbering,
): void {
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) =>
      draft.id === draftId
        ? {
            ...draft,
            ...renumberedDraftFields(renumbering),
            ...(renumbering.unsaved &&
            draft.generation <= draft.syncedGeneration
              ? landingContentEdit(draft, "editor")
              : {}),
          }
        : draft,
    ),
  }));
}

/**
 * Delete an own row through a host the caller KNOWS holds it (History runs
 * on the app-wide host while the composer may be pinned elsewhere, so the
 * placement-based routing in `destroyLandingDraft` does not apply). The
 * receipt names that host; the coordinator routes the delete there.
 */
export function deleteLandingDraftOnHost(
  draftId: string,
  hostId: string,
): void {
  const { drafts, activeDraftId } = useLandingDraftStore.getState();
  const closing = drafts.find((d) => d.id === draftId);
  if (closing === undefined) return;
  const unseen = unseenTextOf(draftId, true);
  if (
    !(desktopLandingSends()
      ? retireDesktopDraftOnHost(closing, hostId)
      : retireLandingDraft(draftId, hostId))
  )
    return;
  finishCloudCopies(draftId);
  retireDesktopDraftRunSelection(closing);
  pruneRecoveryDraft(draftId);
  draftRuntimeRegistry.close(draftId);
  // Routed while the row still exists; the receipt names the host.
  if (!desktopRetractionPending(draftId)) notifyDraftLocalDelete(draftId, null);
  useLandingDraftStore.setState({
    drafts: [...drafts.filter((d) => d.id !== draftId), ...unseen],
    activeDraftId: activeDraftId === draftId ? null : activeDraftId,
  });
  for (const draft of unseen) notifyDraftLocalEdit(draft.id);
  scheduleLandingImageReconcile();
}

/**
 * The setup draft's stage moved while it was shown: `target` is the sandbox
 * the person picked, which the draft keeps for `userId`'s account. `null` is a
 * pick of a computer, a send or a handoff taking the stage, after which the
 * draft no longer comes back staged for setup.
 */
export function followSandboxSetupStage(
  draftId: string,
  target: StagedSandboxTarget | null,
  userId: string | null,
): void {
  const { drafts } = useLandingDraftStore.getState();
  const record = drafts.find(
    (draft) => draft.id === draftId,
  )?.sandboxSetupStage;
  if (record === undefined) return;
  const next =
    target === null
      ? undefined
      : sandboxSetupStageAfterPick(record, target, userId);
  if (sameSandboxSetupStage(record, next)) return;
  useLandingDraftStore.setState({
    drafts: drafts.map((draft) => {
      if (draft.id !== draftId) return draft;
      const { sandboxSetupStage: _previous, ...rest } = draft;
      return next === undefined ? rest : { ...rest, sandboxSetupStage: next };
    }),
  });
}

/**
 * A host re-mint (or a fork made elsewhere) superseded a row that was open
 * in this window: the successor inherits that open view state. Local only.
 * An own row on the placement host that the host says is closed stays closed:
 * only a foreign row's `closed` is this device's view.
 */
export function reopenLandingDraftView(draftId: string): void {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  if (
    draft === undefined ||
    landingDraftOpenHere(draft) ||
    (draft.closed && !landingRowIsForeign(draft))
  ) {
    return;
  }
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((d) =>
      d.id === draftId
        ? { ...d, closed: false, closedOnThisDevice: undefined }
        : d,
    ),
  }));
}

export function adoptLandingDraft(draftId: string, hostId: string): void {
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) =>
      draft.id === draftId
        ? { ...draft, adoption: { state: "adopted", hostId } }
        : draft,
    ),
  }));
}

/**
 * A replica's open/closed state is this device's view (its close and reopen
 * never publish), so a newer head from the owner must not flip it. An own
 * row otherwise follows the portable value.
 */
function incomingClosedState(
  origin: DraftDocument["origin"],
  portableClosed: boolean,
  existing: LandingDraftTab | undefined,
): boolean {
  if (existing === undefined) return portableClosed;
  // Foreign to the placement: a replica, or an own row adopted on a host
  // the landing placement has auto-followed away from. Its close and
  // reopen are local view state (`closeDraft` / `openDraft`), so the old
  // host's echo must not undo them either.
  if (origin === "replica" || landingRowIsForeign(existing)) {
    return existing.closed;
  }
  return portableClosed;
}

function incomingLandingView(
  document: LandingHostDocument,
  existing: LandingDraftTab | undefined,
  omitted: OmittedLandingDraft | undefined,
): Pick<LandingDraftTab, "closed" | "pendingView"> {
  const hostClosed = document.portable.closed;
  if (
    omitted?.closed === "requested" ||
    existing?.pendingView?.kind === "close-requested"
  ) {
    return hostClosed
      ? { closed: true }
      : { closed: true, pendingView: { kind: "close-requested" } };
  }
  // A refused Send keeps this tab's view, even on the first listing
  // after reload. Only a local gesture should close or reopen it.
  if (existing?.keepSubmittedContent) return { closed: existing.closed };
  if (
    existing?.pendingView !== undefined &&
    existing.adoption.state === "adopted"
  ) {
    if (existing.origin === "replica") return { closed: existing.closed };
    return restoredLandingView(
      document,
      existing.closed,
      existing.adoption.hostId,
    );
  }
  if (omitted !== undefined)
    return restoredLandingView(
      document,
      omitted.closed,
      omitted.adoptionHostId,
    );
  return { closed: incomingClosedState(document.origin, hostClosed, existing) };
}

function restoredLandingView(
  document: LandingHostDocument,
  savedClosed: boolean,
  adoptionHostId: string,
): Pick<LandingDraftTab, "closed" | "pendingView"> {
  const hostClosed = document.portable.closed;
  // A ready mirror can disappear while placement still names the composer host.
  const placement = landingPlacementHostId() ?? readComposerPickSnapshot();
  if (
    document.origin === "replica" ||
    (placement !== null && placement !== adoptionHostId)
  )
    return { closed: savedClosed };
  if (placement === null && savedClosed !== hostClosed)
    return {
      closed: savedClosed,
      pendingView: { kind: "host-closed", closed: hostClosed },
    };
  return { closed: hostClosed };
}

function placementOwnsLandingView(
  draft: LandingDraftTab,
  placement: string,
): boolean {
  return (
    draft.origin !== "replica" &&
    draft.adoption.state === "adopted" &&
    draft.adoption.hostId === placement
  );
}

function resolvePendingLandingView(draftId: string, placement: string): void {
  const state = useLandingDraftStore.getState();
  const draft = state.drafts.find((row) => row.id === draftId);
  if (draft?.pendingView === undefined || draft.pendingView.kind === "cached")
    return;
  const pending = draft.pendingView;
  const ownsView = placementOwnsLandingView(draft, placement);
  if (
    pending.kind === "close-requested" &&
    isEmptyLandingDraftContent(draft.content)
  ) {
    state.closeDraft(draftId);
    return;
  }
  // The peer's close can already be pending when Send is refused.
  const closed =
    pending.kind === "host-closed" && ownsView && !draft.keepSubmittedContent
      ? pending.closed
      : draft.closed;
  const publishClose = pending.kind === "close-requested" && ownsView;
  const pendingView = ownsView
    ? undefined
    : hostViewForUnsentBody(draft, pending);
  if (pendingView === pending) return;
  useLandingDraftStore.setState({
    drafts: state.drafts.map((row) =>
      row === draft
        ? {
            ...draft,
            closed,
            ...(draft.closed && !closed ? { closedOnThisDevice: true } : {}),
            pendingView,
            generation: draft.generation + Number(publishClose),
          }
        : row,
    ),
    activeDraftId:
      closed && state.activeDraftId === draftId ? null : state.activeDraftId,
  });
  if (publishClose) {
    notifyDraftLocalEdit(draftId);
    notifyDraftLocalFlush(draftId);
  }
}

/** Keep the owner's flag available to an unsent edit on a foreign placement. */
function hostViewForUnsentBody(
  draft: LandingDraftTab,
  pending: Exclude<PendingLandingView, { kind: "cached" }>,
): PendingLandingView | undefined {
  if (draft.origin !== "own" || draft.generation <= draft.syncedGeneration)
    return undefined;
  return pending.kind === "host-closed"
    ? pending
    : { kind: "host-closed", closed: false };
}

export function resolvePendingLandingDraftViews(placement: string): void {
  if (!localPersistenceEnabled) return;
  for (const draft of useLandingDraftStore.getState().drafts) {
    if (draft.pendingView === undefined) continue;
    try {
      resolvePendingLandingView(draft.id, placement);
    } catch (error: unknown) {
      appLogger.warn("[landing-draft] deferred view could not be saved", {
        error: describeLogError(error),
      });
    }
  }
}

/**
 * A host document never carries where the draft's given-back message was
 * going: that is this device's own record, kept across the host's writes.
 */
function keptReturnedSandbox(
  existing: LandingDraftTab | undefined,
): StoredReturnedSandbox | null {
  return existing?.returnedSandbox ?? null;
}

/**
 * Only this window's own write echoing back keeps the provenance. A newer revision
 * is another writer's, and a cloud head (revision 0) proves nothing: equal values
 * are not an own echo.
 */
function keptAccountFollowsDefault(
  existing: LandingDraftTab | undefined,
  document: DraftDocument & DraftNumbering,
): boolean {
  return (
    existing !== undefined &&
    existing.accountFollowsDefault &&
    document.revision > 0 &&
    existing.ownerHostId === document.ownerHostId &&
    sameDraftNumbering(existing, document) &&
    existing.hostRevision === document.revision
  );
}

/**
 * A host document never names the draft's machine: only a gesture on this
 * device does, and a named row is never adopted, so the row here keeps it.
 */
function keptNamedHostId(existing: LandingDraftTab | undefined): string | null {
  return existing?.namedHostId ?? null;
}

/**
 * The frozen settings of a host document or another tab's row carry no
 * Ultracode request; the row's own
 * same-draft Claude request survives the echo.
 */
function echoedRunSettings(
  runSettings: DraftComposerPortable["runSettings"],
  existing: LandingDraftTab | undefined,
): ChatRunSettings | null {
  return runSettingsFromDraftEcho(runSettings, existing?.settings ?? null);
}

function localDraftPreferencesForHostDocument(
  document: Extract<DraftDocument, { kind: "landing" }>,
  existing: LandingDraftTab | undefined,
): Pick<
  LandingDraftTab,
  | "settings"
  | "accountFollowsDefault"
  | "workspaceSeedPending"
  | "runSettingsKey"
  | "ownershipEpoch"
> {
  const desktop = accountPreferencesServedByMainProcess();
  const runSettingsKey = runSettingsKeyForHostDocument(document, existing);
  const ownershipEpoch = existing?.ownershipEpoch;
  return {
    ...(ownershipEpoch === undefined ? {} : { ownershipEpoch }),
    ...(runSettingsKey === undefined ? {} : { runSettingsKey }),
    settings: desktop
      ? null
      : echoedRunSettings(document.portable.runSettings, existing),
    accountFollowsDefault:
      !desktop && keptAccountFollowsDefault(existing, document),
    ...(existing?.workspaceSeedPending === undefined
      ? {}
      : {
          workspaceSeedPending:
            existing.workspaceSeedPending &&
            (draftFoldersAside(existing) ||
              (document.workspace?.folders.length ?? 0) === 0),
        }),
  };
}

function runSettingsKeyForHostDocument(
  document: Extract<DraftDocument, { kind: "landing" }>,
  existing: LandingDraftTab | undefined,
): string | undefined {
  if (!accountPreferencesServedByMainProcess()) return undefined;
  if (existing?.runSettingsKey !== undefined) return existing.runSettingsKey;
  const previous = document.supersedes;
  if (
    previous === null ||
    projectedLandingLineage[previous]?.status === "retired"
  )
    return undefined;
  const ancestor = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === previous);
  return (
    ancestor?.runSettingsKey ?? lineageKey(projectedLandingLineage, previous)
  );
}

/**
 * Markers of rows a host delete removed, by draft id, for a re-mint whose
 * document arrives after its ancestor's delete. Bounded, oldest out first.
 */
const introsOfHostDeletedDrafts = new Map<string, LandingDraftIntro>();
const INTROS_OF_HOST_DELETED_DRAFTS_CAP = 64;

function rememberIntroOfHostDeletedDraft(
  draftId: string,
  intro: LandingDraftIntro,
): void {
  introsOfHostDeletedDrafts.delete(draftId);
  introsOfHostDeletedDrafts.set(draftId, intro);
  for (const key of introsOfHostDeletedDrafts.keys()) {
    if (introsOfHostDeletedDrafts.size <= INTROS_OF_HOST_DELETED_DRAFTS_CAP)
      break;
    introsOfHostDeletedDrafts.delete(key);
  }
}

/**
 * The marker a host document's row keeps: this device's own, which no
 * document carries. A re-mint is the same draft under a new id, so it takes
 * its ancestor's.
 */
function introForHostDocument(
  document: Extract<DraftDocument, { kind: "landing" }>,
  existing: LandingDraftTab | undefined,
): LandingDraftIntro | undefined {
  if (existing !== undefined) return existing.intro;
  const previous = document.supersedes;
  if (previous === null) return undefined;
  const ancestor = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === previous);
  return ancestor === undefined
    ? introsOfHostDeletedDrafts.get(previous)
    : ancestor.intro;
}

/**
 * This device's own close of the row a host document makes, whose stored state
 * is `closed`. A host can only close a draft here, never open one: a tab is
 * opened by the person using this device. A successor takes its ancestor's tab
 * after it lands (the mirror coordinator's `installLandingSuccessor`).
 */
function closeHereForHostDocument(
  closed: boolean,
  existing: LandingDraftTab | undefined,
  omitted: OmittedLandingDraft | undefined,
): Pick<LandingDraftTab, "closedOnThisDevice"> {
  const known = existing ?? omitted;
  return closedOnThisDeviceField(
    existing?.closedOnThisDevice === true ||
      (!closed && !(known !== undefined && landingDraftOpenHere(known))),
  );
}

/**
 * This device's own row, when `document` is only the cloud's copy of the text
 * it has. The cloud can answer before the computer that keeps the row is
 * connected. Its copy names no folders and counts as another computer's draft,
 * which the next edit forks, so the row keeps its folders and its origin. A
 * replica with a revision is the computer's own word that it lost the draft.
 */
function ownRowOfCloudCopy(
  document: LandingHostDocument,
  existing: LandingDraftTab | undefined,
  sameBody: boolean,
): LandingDraftTab | null {
  return sameBody &&
    document.revision === 0 &&
    document.origin === "replica" &&
    existing?.origin === "own" &&
    existing.ownerHostId === document.ownerHostId
    ? existing
    : null;
}

// An unnumbered backup can arrive before the computer's first listing.
// Only the installed version of this same draft can back a checked save.
function baseForOwnCloudCopy(
  row: LandingDraftTab | null,
): Pick<LandingDraftTab, "mirrorBase"> {
  if (!row?.ownerHostId || row.mirrorOutstanding) return {};
  const base = installedLandingBase(row, row.ownerHostId);
  return base &&
    base.revision === row.hostRevision &&
    base.digest === localLandingAuthoredDigest(row)
    ? { mirrorBase: base }
    : {};
}

function workspaceOfHostDocument(
  document: LandingHostDocument,
  ownRow: LandingDraftTab | null,
): LandingDraftWorkspaceSnapshot {
  if (ownRow !== null) return landingDocumentWorkspace(ownRow);
  return document.workspace ?? emptyLandingDraftWorkspaceSnapshot();
}

function replicaEvidence(document: LandingHostDocument) {
  return document.origin === "replica" &&
    document.workspace !== null &&
    !document.publication.publishedRevision
    ? { replicaAuthoredDigest: landingAuthoredDigest(document) }
    : {};
}

/** The row a host document makes, over this window's row of its id. */
function landingRowFromHostDocument({
  document,
  content,
  existing,
  omitted,
  sameBody,
}: {
  readonly document: Extract<DraftDocument, { readonly kind: "landing" }>;
  readonly content: JsonContent;
  readonly existing: LandingDraftTab | undefined;
  readonly omitted: OmittedLandingDraft | undefined;
  readonly sameBody: boolean;
}): { readonly next: LandingDraftTab; readonly takesHostSelection: boolean } {
  const preferences = localDraftPreferencesForHostDocument(document, existing);
  const view = incomingLandingView(document, existing, omitted);
  const ownRow = ownRowOfCloudCopy(document, existing, sameBody);
  const folders = foldersFromHostDocument(
    workspaceOfHostDocument(document, ownRow),
    existing,
  );
  // A copy whose content (text, images, folders, run settings) equals the
  // clean row's keeps the local caret: it reaches the host with the next
  // content edit.
  const sameContent =
    existing !== undefined &&
    sameBody &&
    sameLandingDraftWorkspace(
      landingDocumentWorkspace(existing),
      landingDocumentWorkspace(folders),
    ) &&
    (ownRow !== null ||
      sameNullableChatRunSettings(existing.settings, preferences.settings));
  return {
    takesHostSelection: !sameContent,
    next: {
      id: document.draftId,
      content,
      selection: sameContent ? existing.selection : document.portable.selection,
      lastTouchedAt: sameContent
        ? Math.max(existing.lastTouchedAt, document.lastTouchedAt)
        : document.lastTouchedAt,
      ...preferences,
      ...folders,
      adoption: { state: "adopted", hostId: document.adoption.hostId },
      ...retainedLandingEdit(existing, sameBody),
      ...landingHostRevision(document, existing),
      ...baseForOwnCloudCopy(ownRow),
      generation: existing?.generation ?? 0,
      syncedGeneration: existing?.generation ?? 0,
      ownerHostId: document.ownerHostId,
      origin: ownRow?.origin ?? document.origin,
      // A host document's `supersedes` is the HOST's debt (a re-mint), already
      // on the cloud; this device sends nothing for it. Re-keying an open tab
      // onto the successor is the coordinator's job before the apply.
      supersedes: null,
      publication: document.publication,
      ...replicaEvidence(document),
      ...view,
      returnedSandbox: keptReturnedSandbox(existing),
      namedHostId: keptNamedHostId(existing),
      ...introFieldOf(introForHostDocument(document, existing)),
      ...closeHereForHostDocument(view.closed, existing, omitted),
    },
  };
}

function retainedLandingEdit(
  existing: LandingDraftTab | undefined,
  sameBody: boolean,
) {
  const unchanged = sameBody ? existing : undefined;
  return {
    localContentEditId: unchanged?.localContentEditId,
    keepSubmittedContent: unchanged?.keepSubmittedContent,
    retainedContentEditId: existing?.retainedContentEditId,
  };
}

function reconcileKeptLandingCopies(): void {
  const view = useLandingSendStamps.getState().view;
  if (view?.coverage !== "complete") return;
  for (const delivery of view.deliveries)
    if (delivery.keptEdits?.length) dropKeptLandingCopy(delivery.draftId);
}

/** Another window can delete the source before this one sees its last version. */
export function dropKeptLandingCopy(draftId: string): void {
  if (!desktopLandingSends()) return;
  const sent = sentLandingVersion(draftId);
  if (!sent) return;
  const id = closingDraftCopyId(
    sent.accountId,
    draftId,
    sent.landing.operationId,
    "listed",
  );
  if (!useLandingDraftStore.getState().drafts.some((row) => row.id === id))
    return;
  const delivery = currentDesktopLandingDelivery(draftId);
  if (
    delivery?.sentLanding?.landing.operationId === sent.landing.operationId &&
    delivery.keptEdits
  )
    dropUntouchedLandingCopy(id, delivery.keptEdits);
}

/** A listing can beat the projection that proves main kept the same edit. */
export function dropUntouchedLandingCopy(
  id: string,
  edits: readonly { readonly digest: string }[],
): void {
  const row = useLandingDraftStore.getState().drafts.find((d) => d.id === id);
  if (
    row &&
    row.adoption.state === "unadopted" &&
    !landingDraftOpenHere(row) &&
    row.generation === 0 &&
    row.localContentEditId === undefined &&
    !draftRuntimeRegistry.hasRuntime(id)
  ) {
    const digest = localLandingAuthoredDigest(row);
    if (edits.some((edit) => edit.digest === digest)) discardProjectedDraft(id);
  }
}

/** The sent ID stays retired. Keep an independent, initially clean draft
 * in Drafts so listing the same document cannot publish it to another host. */
export function installSurvivingLandingDraft(
  id: string,
  document: LandingHostDocument,
): boolean {
  if (!landingDraftMayRestore(id)) return false;
  const state = useLandingDraftStore.getState();
  const existing = state.drafts.find((row) => row.id === id);
  if (state.omittedDrafts.has(id)) return false;
  // Repeated listings never take over an opened editor or a local edit.
  if (
    existing &&
    (landingDraftOpenHere(existing) ||
      existing.generation > 0 ||
      existing.localContentEditId !== undefined)
  )
    return true;
  const { next, takesHostSelection } = landingRowFromHostDocument({
    document: { ...document, draftId: id, supersedes: null },
    content: document.portable.content,
    existing,
    omitted: undefined,
    sameBody:
      existing !== undefined &&
      sameJsonContent(existing.content, document.portable.content),
  });
  if (!takesHostSelection) return true;
  const copy: LandingDraftTab = {
    ...next,
    ...freshLandingMirrorFields(),
    numberedBy: undefined,
    closed: false,
    closedOnThisDevice: true,
  };
  useLandingDraftStore.setState({
    drafts: existing
      ? state.drafts.map((row) => (row === existing ? copy : row))
      : [...state.drafts, copy],
  });
  scheduleLandingImageReconcile();
  return true;
}

/** A cloud head has no revision and cannot erase an owner's known frontier. */
function landingHostRevision(
  document: LandingHostDocument,
  existing: LandingDraftTab | undefined,
): Pick<LandingDraftTab, "hostRevision" | "numberedBy"> {
  const { hostRevision, numberedBy } =
    document.revision === 0 &&
    existing !== undefined &&
    existing.id === document.draftId &&
    existing.ownerHostId === document.ownerHostId
      ? existing
      : { hostRevision: document.revision, numberedBy: document.numberedBy };
  return numberedBy === undefined && existing?.numberedBy === undefined
    ? { hostRevision }
    : { hostRevision, numberedBy };
}

function importedLandingEditWins(
  draft: LandingDraftTab | undefined,
  hostEditTime: number,
  sameBody: boolean,
): boolean {
  // The 1.5.x window file kept the content and edit time without mirror state.
  return (
    desktopProjectionBridge !== null &&
    draft !== undefined &&
    draft.adoption.state === "unadopted" &&
    draft.generation === 0 &&
    draft.lastTouchedAt > hostEditTime &&
    !sameBody
  );
}

type LandingHostDocument = Extract<DraftDocument, { kind: "landing" }> &
  DraftNumbering & { readonly mirrorStoreId?: string | null | undefined };

/** What a landing document does to the row it names. */
type LandingHostDocumentPlan =
  | {
      readonly kind: "merge";
      readonly existing: LandingDraftTab;
      readonly importedEdit: boolean;
    }
  | {
      readonly kind: "row";
      readonly next: LandingDraftTab;
      readonly takesHostSelection: boolean;
    };

// The first differing listing can arrive after the refusal, even after a
// restart. Keep the returned revision with its own row, without making an
// ordinary refusal a new save. A real edit takes over through the dirty path.
export function keepUnsentLandingContent(
  attempt: DraftSubmissionAttempt,
): void {
  // Closing the tab releases its runtime, but the submitted row still
  // needs protection if the create is refused while the tab is closed.
  const { kind } = draftRuntimeRegistry.settlement(attempt);
  if (kind !== "current" && kind !== "closed") return;
  const row = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === attempt.draftId);
  if (
    !row ||
    row.keepSubmittedContent ||
    !sameDraftHostContent(row.content, attempt.content)
  )
    return;
  try {
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft === row
          ? { ...draft, keepSubmittedContent: true as const }
          : draft,
      ),
    }));
  } catch (error: unknown) {
    // A full origin still has the returned text in the running app.
    if (!(error instanceof DOMException && error.name === "QuotaExceededError"))
      throw error;
  }
}

// A refused close or reopen may follow a save on another device. Check
// again after image reads and the editor flush. Only the tab gesture can
// move to that revision, never words typed on top of the older document.
function planLandingViewConflict(
  document: LandingHostDocument,
  content: JsonContent,
  existing: LandingDraftTab | undefined,
): LandingHostDocumentPlan | null {
  if (
    !existing ||
    existing.adoption.state !== "adopted" ||
    existing.adoption.hostId !== document.ownerHostId ||
    existing.origin === "replica" ||
    draftHasWorkInFlight(existing)
  )
    return null;
  const decision = decideLandingWrite({
    phase: "install",
    supersededView: supersededLandingView(
      existing,
      document.ownerHostId,
      document.mirrorStoreId,
      document.revision,
    ),
    local: existing,
    incoming: document,
  });
  if (decision.kind !== "take") return null;
  const row = landingRowFromHostDocument({
    document,
    content,
    existing,
    omitted: undefined,
    sameBody: sameDraftHostContent(existing.content, content),
  });
  return {
    kind: "row",
    ...row,
    next: {
      ...row.next,
      closed: existing.closed,
      generation: existing.generation + Number(decision.publishView),
    },
  };
}

function planLandingHostDocument(
  document: LandingHostDocument,
  content: JsonContent,
  existing: LandingDraftTab | undefined,
  omitted: OmittedLandingDraft | undefined,
): LandingHostDocumentPlan {
  if (
    existing !== undefined &&
    existing.generation > existing.syncedGeneration
  ) {
    if (!isCopyOfOwnDraft(existing))
      return { kind: "merge", existing, importedEdit: false };
    keepTextTypedOnCopy(existing);
  }
  const sameBody =
    existing !== undefined && sameDraftHostContent(existing.content, content);
  const importedEdit =
    (!sameBody && existing?.keepSubmittedContent === true) ||
    importedLandingEditWins(existing, document.lastTouchedAt, sameBody);
  if (existing !== undefined && importedEdit)
    return { kind: "merge", existing, importedEdit };
  if (
    !(sameBody && existing.origin === "own") &&
    coversOwnDraft(document, existing)
  )
    noteDraftCovered(document);
  const row = landingRowFromHostDocument({
    document,
    content,
    existing,
    omitted,
    sameBody,
  });
  return {
    kind: "row",
    ...row,
  };
}

/** The cloud's text takes the place of what this browser has of its own draft. */
function coversOwnDraft(
  document: LandingHostDocument,
  existing: LandingDraftTab | undefined,
): boolean {
  if (document.revision > 0) return false;
  if (existing === undefined)
    return coveredDraftState(document.draftId, document.ownerHostId) === "left";
  return (
    existing.ownerHostId === document.ownerHostId &&
    (existing.origin === "own" || landingDraftCover(existing) !== null)
  );
}

/** A copy of a draft that this browser left, or knows better by now. */
function isCopyOfLeftDraft(
  document: LandingHostDocument,
  existing: LandingDraftTab | undefined,
): boolean {
  if (document.origin === "own") return false;
  if (existing !== undefined && landingDraftCover(existing) === "answered")
    return true;
  return document.revision > 0
    ? coveredDraftState(document.draftId, document.ownerHostId) === "left"
    : isLeftDraftCopy(document);
}

// Decide before projecting a passive row. No asynchronous removal can
// subsequently clear an editor that has opened or typed into that id.
function alreadyReturned(
  document: LandingHostDocument,
  returns: readonly LandingReturn[],
) {
  if (
    !returns.length ||
    document.revision <= 0 ||
    document.origin === "replica"
  )
    return false;
  const storeId =
    document.numberedBy === "cloud"
      ? CLOUD_DRAFT_STORE_ID
      : document.mirrorStoreId;
  return returns.some(
    (proof) =>
      proof.draftId === document.draftId &&
      proof.hostId === document.ownerHostId &&
      proof.storeId === storeId &&
      (document.revision <= proof.revision ||
        (document.revision === proof.attempt?.revision &&
          landingSaveDigest(document) === proof.attempt.digest)),
  );
}

function landingHostDocumentIsStale(
  document: LandingHostDocument,
  existing: LandingDraftTab | undefined,
  admitted: ReadonlySet<string> | null,
  batchReturns: LandingReturn[] | null,
): boolean {
  // A stream update or a queued listing must not replace the submitting
  // editor before its tab can become the task. After delivery a conflict
  // lists the other version as a separate, closed draft.
  if (draftRuntimeRegistry.isSubmitting(document.draftId)) return true;
  // The host's copy of a draft whose row a Send took is that Send's message
  // until the Send ends: main retires the draft only once the task has it.
  if (existing === undefined && landingDraftHeldBySend(document.draftId))
    return true;
  const returns = admitted === null ? [] : (batchReturns ?? []);
  if (!(
    admitted?.has(document.draftId) ??
    readLandingAdmission(document.draftId, existing ? null : returns) ===
      "allowed"
  ))
    return true;
  if (isCopyOfLeftDraft(document, existing)) return true;
  if (
    !existing &&
    alreadyReturned(document, returns) &&
    !draftRuntimeRegistry.workInFlight(document.draftId)
  )
    return true;
  return existing !== undefined && olderLandingRevision(document, existing);
}

function olderLandingRevision(
  document: LandingHostDocument,
  existing: LandingDraftTab,
): boolean {
  // Revision zero is an unknown cloud frontier, not an older host revision.
  return (
    existing.ownerHostId === document.ownerHostId &&
    sameDraftNumbering(existing, document) &&
    (!document.mirrorStoreId ||
      !existing.mirrorBase ||
      existing.mirrorBase.storeId === document.mirrorStoreId) &&
    document.revision > 0 &&
    existing.hostRevision > document.revision
  );
}

function mergeLandingHostDocument(
  document: LandingHostDocument,
  existing: LandingDraftTab,
  importedEdit: boolean,
): void {
  if (importedEdit) {
    // A listing did not change the submitted version. Only a new user
    // edit may release the refusal protection.
    const edit = {
      ...landingContentEdit(existing, "editor"),
      keepSubmittedContent: existing.keepSubmittedContent,
    };
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === document.draftId ? { ...draft, ...edit } : draft,
      ),
    }));
  }
  // Placement follows the listing. Its content was never installed, so
  // its revision cannot become the base for saving or retiring this edit.
  adoptLandingDraft(document.draftId, document.adoption.hostId);
  if (importedEdit) notifyDraftLocalEdit(document.draftId);
}

interface LandingHostRow {
  readonly document: LandingHostDocument;
  readonly next: LandingDraftTab;
  readonly takesHostSelection: boolean;
}

function finishLandingHostRow({ document, next }: LandingHostRow): void {
  if (document.origin === "own" && document.revision > 0)
    moveCoveredDraft(document.draftId, document.ownerHostId, "answered");
  rememberHostDocumentRunSettingsSuccessor(document, next);
  if (next.pendingView === undefined) return;
  const placement = landingPlacementHostId();
  if (placement !== null) resolvePendingLandingView(next.id, placement);
}

/**
 * The store after `rows` land in order, as if each were written alone: a row
 * replaces its draft and moves to the end, in the order of its last write.
 */
function withLandingHostRows(
  state: LandingDraftStoreState,
  rows: ReadonlyArray<LandingHostRow>,
): Pick<
  LandingDraftStoreState,
  "drafts" | "omittedDrafts" | "activeDraftId" | "resumeDraftId"
> {
  const written = new Map<string, LandingDraftTab>();
  let { activeDraftId, resumeDraftId } = state;
  for (const { document, next } of rows) {
    written.delete(next.id);
    written.set(next.id, next);
    if (next.closed && activeDraftId === next.id) activeDraftId = null;
    // The remembered id moves on to a successor of this device's resume draft
    // (a host re-mint, or a fork made on another device). It matches on the
    // id, not on a row: the ancestor's tombstone can arrive first. "New task"
    // comes back to the successor only while it is open here
    // (`openResumeDraft`).
    if (document.supersedes !== null && resumeDraftId === document.supersedes)
      resumeDraftId = next.id;
  }
  const drafts = [
    ...state.drafts.filter((draft) => !written.has(draft.id)),
    ...written.values(),
  ];
  const omittedDrafts = filterOmittedDrafts(
    state.omittedDrafts,
    (row) => !written.has(row.id),
  );
  return { drafts, omittedDrafts, activeDraftId, resumeDraftId };
}

/** Project rows already published before storage reported a failure. */
function projectPublishedLandingRows(
  rows: ReadonlyArray<LandingHostRow>,
): void {
  const finalRows = new Map(rows.map((row) => [row.next.id, row]));
  const hostSelections = new Set(
    rows.filter((row) => row.takesHostSelection).map((row) => row.next.id),
  );
  for (const [id, row] of finalRows) {
    const installed = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === id);
    if (
      row.next.closed ||
      !landingDraftMayRestore(id) ||
      installed !== row.next
    )
      continue;
    try {
      draftRuntimeRegistry.applyHostDocument(
        id,
        row.next.content,
        row.next.selection,
        hostSelections.has(id),
      );
    } catch {
      // The original storage failure remains the apply result.
    }
  }
}

/**
 * Applies a landing document to the store. Returns whether the row was
 * mutated by it: a retired id, or an older document from the row's current
 * owner, is rejected without touching the row.
 */
export function applyLandingHostDocument(
  document: DraftDocument,
  content: JsonContent,
): boolean {
  if (document.kind !== "landing") return false;
  return installLandingRow(document, content, false);
}

export function applyLandingViewConflict(
  document: LandingHostDocument,
): boolean {
  return installLandingRow(document, document.portable.content, true);
}

function installLandingRow(
  document: LandingHostDocument,
  content: JsonContent,
  keepView: boolean,
): boolean {
  let state = useLandingDraftStore.getState();
  let existing = state.drafts.find((draft) => draft.id === document.draftId);
  if (landingHostDocumentIsStale(document, existing, null, null)) return false;
  draftRuntimeRegistry.prepareHostDocument(document.draftId);
  state = useLandingDraftStore.getState();
  existing = state.drafts.find((draft) => draft.id === document.draftId);
  if (landingHostDocumentIsStale(document, existing, null, null)) return false;
  const plan = keepView
    ? planLandingViewConflict(document, content, existing)
    : planLandingHostDocument(
        document,
        content,
        existing,
        state.omittedDrafts.get(document.draftId),
      );
  if (!plan) return false;
  if (plan.kind === "merge") {
    mergeLandingHostDocument(document, plan.existing, plan.importedEdit);
    return true;
  }
  const row = {
    document,
    next: plan.next,
    takesHostSelection: plan.takesHostSelection,
  };
  if (row.next.closed)
    draftRuntimeRegistry.prepareHostClose(
      row.next.id,
      row.next.content,
      row.takesHostSelection,
    );
  try {
    useLandingDraftStore.setState((state) => withLandingHostRows(state, [row]));
  } catch (error: unknown) {
    projectPublishedLandingRows([row]);
    throw error;
  }
  if (draftRuntimeRegistry.hasRuntime(document.draftId)) {
    const installed = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === document.draftId);
    if (installed !== undefined)
      draftRuntimeRegistry.applyHostDocument(
        installed.id,
        installed.content,
        installed.selection,
        row.takesHostSelection,
      );
  }
  finishLandingHostRow(row);
  return true;
}

/**
 * {@link applyLandingHostDocument} for each document in order, batching plain
 * rows in one store write. Every row of the tab strip reads the landing
 * store, so a relaunch's listing, which rewrites every draft, would otherwise
 * reach every tab once per draft. Dirty merges run alone. A close is
 * published before a later reopen. A row replacing an omitted view lands
 * before a second document for that same draft is planned.
 */
export function applyLandingHostDocuments(
  documents: ReadonlyArray<LandingHostDocument>,
): ReadonlyArray<LandingHostInstallResult> {
  const results: LandingHostInstallResult[] = [];
  const preflightErrors = prepareLandingHostDocuments(documents);
  let pending: (LandingHostRow & { readonly index: number })[] = [];
  const pendingById = new Map<string, LandingDraftTab>();
  let storedById: ReadonlyMap<string, LandingDraftTab> | null = null;
  // One answer from main for the rows planned before the first write.
  const returns: LandingReturn[] = [];
  let admitted = readListedDraftsAllowedToRestore(
    documents.map(({ draftId }) => draftId),
    returns,
  );
  const write = (): void => {
    admitted = null;
    if (pending.length === 0) return;
    let rows = pending;
    pending = [];
    pendingById.clear();
    storedById = null;
    const plannedHostSelections = new Set(
      rows
        .filter((row) => row.takesHostSelection)
        .map((row) => row.document.draftId),
    );
    const finalRows = new Map(rows.map((row) => [row.next.id, row]));
    const closeErrors = new Map<string, unknown>();
    for (const { next } of finalRows.values()) {
      if (!next.closed) continue;
      try {
        draftRuntimeRegistry.prepareHostClose(
          next.id,
          next.content,
          plannedHostSelections.has(next.id),
        );
      } catch (error: unknown) {
        closeErrors.set(next.id, error);
      }
    }
    rows = rows.filter(({ next, index }) => {
      if (!closeErrors.has(next.id)) return true;
      results[index] = { error: closeErrors.get(next.id) };
      return false;
    });
    if (rows.length === 0) return;
    const hostSelections = new Set(
      rows
        .filter((row) => row.takesHostSelection)
        .map((row) => row.document.draftId),
    );
    try {
      useLandingDraftStore.setState((state) =>
        withLandingHostRows(state, rows),
      );
    } catch (error: unknown) {
      projectPublishedLandingRows(rows);
      for (const { index } of rows) results[index] = { error };
      return;
    }
    const hasRuntime = rows.some(({ document }) =>
      draftRuntimeRegistry.hasRuntime(document.draftId),
    );
    const installedById = hasRuntime
      ? firstLandingDraftById(useLandingDraftStore.getState().drafts)
      : null;
    for (const { document, next, index } of rows) {
      try {
        const installed = installedById?.get(document.draftId);
        if (installed !== undefined)
          draftRuntimeRegistry.applyHostDocument(
            installed.id,
            installed.content,
            installed.selection,
            hostSelections.delete(document.draftId),
          );
        finishLandingHostRow({ document, next, takesHostSelection: false });
        results[index] = { taken: true };
      } catch (error: unknown) {
        results[index] = { error };
      }
    }
  };
  for (const [index, document] of documents.entries()) {
    const id = document.draftId;
    if (preflightErrors.has(id)) {
      const existing = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === id);
      results[index] = landingHostDocumentIsStale(
        document,
        existing,
        null,
        null,
      )
        ? { taken: false }
        : { error: preflightErrors.get(id) };
      continue;
    }
    let state = useLandingDraftStore.getState();
    // The first row consumes the saved view and may finish a queued close.
    // Let both take effect before planning another document for this draft.
    if (pendingById.has(id) && state.omittedDrafts.has(id)) {
      write();
      state = useLandingDraftStore.getState();
    }
    storedById ??= firstLandingDraftById(state.drafts);
    const existing = pendingById.get(id) ?? storedById.get(id);
    try {
      if (landingHostDocumentIsStale(document, existing, admitted, returns)) {
        results[index] = { taken: false };
        continue;
      }
      const plan = planLandingHostDocument(
        document,
        document.portable.content,
        existing,
        state.omittedDrafts.get(id),
      );
      if (plan.kind === "merge") {
        write();
        storedById = null;
        mergeLandingHostDocument(document, plan.existing, plan.importedEdit);
        results[index] = { taken: true };
      } else {
        pending.push({
          document,
          next: plan.next,
          index,
          takesHostSelection:
            draftRuntimeRegistry.hasRuntime(id) && plan.takesHostSelection,
        });
        pendingById.set(id, plan.next);
        // An unmounted draft's stage owner watches for the row to close.
        if (existing?.closed === false && plan.next.closed) write();
      }
    } catch (error: unknown) {
      results[index] = { error };
    }
  }
  write();
  return results;
}

type LandingHostInstallResult =
  | { readonly taken: boolean }
  | { readonly error: unknown };

function prepareLandingHostDocuments(
  documents: ReadonlyArray<LandingHostDocument>,
): ReadonlyMap<string, unknown> {
  const errors = new Map<string, unknown>();
  if (
    !documents.some((document) =>
      draftRuntimeRegistry.hasRuntime(document.draftId),
    )
  )
    return errors;
  const currentById = firstLandingDraftById(
    useLandingDraftStore.getState().drafts,
  );
  for (const document of documents) {
    try {
      if (
        !errors.has(document.draftId) &&
        draftRuntimeRegistry.hasRuntime(document.draftId) &&
        !landingHostDocumentIsStale(
          document,
          currentById.get(document.draftId),
          null,
          null,
        )
      )
        draftRuntimeRegistry.prepareHostDocument(document.draftId);
    } catch (error: unknown) {
      errors.set(document.draftId, error);
    }
  }
  return errors;
}

function firstLandingDraftById(
  drafts: ReadonlyArray<LandingDraftTab>,
): ReadonlyMap<string, LandingDraftTab> {
  const byId = new Map<string, LandingDraftTab>();
  for (const draft of drafts)
    if (!byId.has(draft.id)) byId.set(draft.id, draft);
  return byId;
}

function rememberHostDocumentRunSettingsSuccessor(
  document: Extract<DraftDocument, { kind: "landing" }>,
  draft: LandingDraftTab,
): void {
  if (document.supersedes === null || draft.runSettingsKey === undefined)
    return;
  const predecessor = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === document.supersedes);
  publishLandingLineage({
    kind: "link",
    predecessor: document.supersedes,
    draftId: draft.id,
    ...(predecessor?.ownershipEpoch === undefined
      ? {}
      : { ownershipEpoch: predecessor.ownershipEpoch }),
  });
}

export function applyLandingHostDelete(draftId: string): void {
  if (holdDeliveredSibling(draftId)) return;
  const store = useLandingDraftStore.getState();
  const prior = store.drafts.find((draft) => draft.id === draftId);
  if (
    desktopLandingSends() &&
    !recordDesktopLandingDraftRetirement(draftId, null, true)
  )
    return;
  if (prior?.intro !== undefined)
    rememberIntroOfHostDeletedDraft(draftId, prior.intro);
  if (prior !== undefined) keepTextTypedOnCopy(prior);
  store.applyHostDelete(draftId);
  if (
    (prior !== undefined || landingDraftIsRetired(draftId)) &&
    accountPreferencesServedByMainProcess()
  )
    publishLandingLineage({
      kind: "observe-delete",
      draftId,
      ownershipEpoch: prior?.ownershipEpoch ?? null,
    });
}

export function collectLandingDirtyWrites(hostId: string): ReadonlyArray<{
  readonly draft: LandingDraftTab;
}> {
  return useLandingDraftStore
    .getState()
    .drafts.filter((draft) => {
      if (draft.generation <= draft.syncedGeneration) return false;
      if (draft.adoption.state === "unadopted") return false;
      if (!landingDraftShownNow(draft)) return false;
      // A replica is never written through the owner's session: an edit
      // forks it first, so a dirty replica is a row the fork already copied.
      if (draft.origin === "replica") return false;
      return (
        draft.adoption.hostId === hostId && landingDraftMayRestore(draft.id)
      );
    })
    .map((draft) => ({ draft }));
}

/**
 * Setup state keyed by the draft's own id: a fix file reproduced from a
 * source descriptor local to this client, the offer's origin, the sandbox the
 * app opened it staged for, or a sandbox staged under the draft's own key. A
 * draft holding any of it stays on this device, so it never becomes foreign
 * and no fork, re-mint or rebuild from a host document can drop that state.
 * A draft left with none of it adopts as an ordinary one.
 */
function landingDraftHoldsSetupState(draft: LandingDraftTab): boolean {
  return (
    draft.sandboxSetupFixFile !== undefined ||
    draft.sandboxSetupOrigin !== undefined ||
    draft.sandboxSetupStage !== undefined ||
    readStagedSandbox(landingDraftOwnSurfaceKey(draft.id)) !== null
  );
}

export function collectUnadoptedLandingDrafts(): ReadonlyArray<LandingDraftTab> {
  return useLandingDraftStore.getState().drafts.filter(
    (draft) =>
      draft.adoption.state === "unadopted" &&
      // A named draft stays on this device: another device would open it
      // without its host and place it wherever that window points.
      draft.namedHostId === null &&
      // Another account's draft is hidden here and never uploaded to this one.
      landingDraftShownNow(draft) &&
      !landingDraftHoldsSetupState(draft) &&
      draft.generation > draft.syncedGeneration &&
      !(
        isWebApp() &&
        browserOwner !== null &&
        isUntouchedCloudText(browserOwner, draft)
      ) &&
      landingDraftMayRestore(draft.id),
  );
}

/**
 * Rows whose cloud entry is no longer listed: the owner deleted the draft
 * on its device, so the mirror here goes too. Only clean rows adopted on a
 * host other than the ingesting one - a dirty row carries a local edit
 * still waiting for its flush. `admit` decides the rest (origin,
 * publication, ingest ordering): see `sweepAbsentCloudDraftMirrors`.
 */
export function dropForeignLandingMirrorsAbsent(
  hostId: string,
  listed: ReadonlyMap<string, ReadonlySet<string>>,
  admit: (draft: LandingDraftTab) => boolean,
): readonly string[] {
  const dropped: string[] = [];
  const drafts = useLandingDraftStore.getState().drafts;
  for (const draft of drafts) {
    if (draft.adoption.state !== "adopted") continue;
    if (draft.adoption.hostId === hostId) continue;
    if (hasUnsyncedEdit(draft)) continue;
    // Listed by id AND owner: cloud ids are host-minted and a same id under
    // another host says nothing about this row. A row with no recorded
    // owner matches by id alone.
    const owners = listed.get(draft.id);
    if (
      owners !== undefined &&
      (draft.ownerHostId === null || owners.has(draft.ownerHostId))
    ) {
      continue;
    }
    if (!admit(draft) || !landingDraftMayRestore(draft.id)) continue;
    keepTextTypedOnCopy(draft);
    useLandingDraftStore.getState().dropLocalMirror(draft.id);
    dropped.push(draft.id);
  }
  return dropped;
}

export function dropLandingAbsentFromList(
  hostId: string,
  listedIds: ReadonlySet<string>,
): void {
  const drafts = useLandingDraftStore.getState().drafts;
  for (const draft of drafts) {
    if (draft.adoption.state !== "adopted") continue;
    if (draft.adoption.hostId !== hostId) continue;
    if (hasUnsyncedEdit(draft)) continue;
    if (listedIds.has(draft.id) || !landingDraftMayRestore(draft.id)) continue;
    keepTextTypedOnCopy(draft);
    useLandingDraftStore.getState().dropLocalMirror(draft.id);
  }
  const before = useLandingDraftStore.getState().omittedDrafts;
  const omittedDrafts = filterOmittedDrafts(
    before,
    (row) => row.adoptionHostId !== hostId || listedIds.has(row.id),
  );
  if (omittedDrafts !== before)
    useLandingDraftStore.setState({ omittedDrafts });
}

/** The localStorage tier retains content-bearing drafts and trims empty mirrors. */
function persistedLandingMirrors({
  drafts,
  omittedDrafts,
  activeDraftId,
  resumeDraftId,
}: Pick<
  LandingDraftStoreState,
  "drafts" | "omittedDrafts" | "activeDraftId" | "resumeDraftId"
>): {
  readonly drafts: readonly LandingDraftTab[];
  readonly omittedDrafts: readonly OmittedLandingDraft[];
} {
  // Only confirmed own mirrors count. A restored replica knows its host
  // before the listing supplies its origin and must not displace an own row.
  // A marked draft is always written whole: no host can give its marker back.
  const adopted = drafts.filter(
    (draft) =>
      draft.adoption.state === "adopted" &&
      draft.origin === "own" &&
      draft.intro === undefined &&
      draft.id !== activeDraftId &&
      (draft.id !== resumeDraftId || !landingDraftOpenHere(draft)) &&
      draft.generation <= draft.syncedGeneration,
  );
  const overflow = adopted.length - MAX_LOCAL_ADOPTED_LANDING_MIRRORS;
  if (overflow <= 0)
    return { drafts, omittedDrafts: [...omittedDrafts.values()] };
  const recoveryIds = recoveryDraftIds();
  const unwritable = adopted.filter(
    (draft) =>
      isEmptyLandingDraftContent(draft.content) && !recoveryIds.has(draft.id),
  );
  const unwritten = unwritable
    .sort((left, right) => left.lastTouchedAt - right.lastTouchedAt)
    .slice(0, overflow);
  const unwrittenIds = new Set(unwritten.map((draft) => draft.id));
  const views = new Map(omittedDrafts);
  for (const draft of unwritten) {
    if (draft.adoption.state === "adopted") {
      views.set(draft.id, {
        id: draft.id,
        adoptionHostId: draft.adoption.hostId,
        closed:
          draft.pendingView?.kind === "close-requested"
            ? "requested"
            : draft.closed,
        closedOnThisDevice: draft.closedOnThisDevice === true,
      });
    }
  }
  return {
    drafts: drafts.filter((draft) => !unwrittenIds.has(draft.id)),
    omittedDrafts: [...views.values()],
  };
}

function parseOmittedDrafts(
  value: unknown,
  drafts: readonly LandingDraftTab[],
): ReadonlyMap<string, OmittedLandingDraft> {
  const omitted = new Map<string, OmittedLandingDraft>();
  if (!localPersistenceEnabled || !Array.isArray(value)) return omitted;
  const cached = new Set(drafts.map((draft) => draft.id));
  for (const row of value) {
    if (
      !isRecord(row) ||
      typeof row.id !== "string" ||
      row.id === "" ||
      typeof row.adoptionHostId !== "string" ||
      row.adoptionHostId === "" ||
      (typeof row.closed !== "boolean" && row.closed !== "requested") ||
      cached.has(row.id) ||
      landingDraftIsRetired(row.id)
    )
      continue;
    omitted.set(row.id, {
      id: row.id,
      adoptionHostId: row.adoptionHostId,
      closed: row.closed,
      // Only a row saved as open here opens a tab when its host lists it.
      closedOnThisDevice: row.closedOnThisDevice !== false,
    });
  }
  return omitted;
}

function filterOmittedDrafts(
  omitted: ReadonlyMap<string, OmittedLandingDraft>,
  keep: (draft: OmittedLandingDraft) => boolean,
): ReadonlyMap<string, OmittedLandingDraft> {
  let next: Map<string, OmittedLandingDraft> | undefined;
  for (const row of omitted.values()) {
    if (keep(row)) continue;
    next ??= new Map(omitted);
    next.delete(row.id);
  }
  return next ?? omitted;
}

/**
 * Remove the visible rows of drafts a receipt retired, without acknowledging
 * a pending host delete: the owner receipt still routes reconnect retries.
 * `mainRetiredIds` is the complete list main sent, or `null` for a caller
 * without one, which asks about each draft.
 */
export function dropRetiredLandingDrafts(
  mainRetiredIds: ReadonlySet<string> | null,
): void {
  const removable = (id: string): boolean =>
    !confirmingDrafts.has(id) &&
    (mainRetiredIds === null
      ? landingDraftIsRetired(id)
      : landingDraftIsRetiredByList(id, mainRetiredIds));
  const state = useLandingDraftStore.getState();
  const retired = state.drafts.filter(
    (draft) => removable(draft.id) && !holdDeliveredSibling(draft.id),
  );
  const dropping = new Set(retired.map((row) => row.id));
  const omittedDrafts = filterOmittedDrafts(
    state.omittedDrafts,
    (row) => !removable(row.id),
  );
  if (retired.length === 0 && omittedDrafts === state.omittedDrafts) return;
  const kept = isWebApp() ? retired.flatMap(typedSinceSaved) : [];
  for (const draft of retired) {
    // On the desktop a retired draft is one main holds as delivered.
    if (desktopLandingSends()) draftRuntimeRegistry.flush(draft.id);
    pruneRecoveryDraft(draft.id);
    draftRuntimeRegistry.close(draft.id);
  }
  useLandingDraftStore.setState((state) => ({
    drafts: [
      ...state.drafts.filter((draft) => !dropping.has(draft.id)),
      ...kept.map(({ next }) => next),
    ],
    omittedDrafts,
    activeDraftId:
      state.activeDraftId !== null && dropping.has(state.activeDraftId)
        ? (kept.find(({ goneId }) => goneId === state.activeDraftId)?.next.id ??
          null)
        : state.activeDraftId,
  }));
  for (const { next } of kept) notifyDraftLocalEdit(next.id);
  scheduleLandingImageReconcile();
}

/**
 * What this tab typed into `draft` and could not save before another tab
 * deleted or sent it: a new draft, as the old id never comes back.
 */
function typedSinceSaved(
  draft: LandingDraftTab,
): ReadonlyArray<{ readonly goneId: string; readonly next: LandingDraftTab }> {
  const typed =
    draftRuntimeRegistry.unsavedDocument(draft.id) ??
    (landingDraftRows.unsaved(draft) === null ? null : draft);
  if (typed === null || isEmptyLandingDraftContent(typed.content)) return [];
  const { content, selection } = typed;
  const next = forkedLandingDraft(
    { ...draft, content, selection },
    allocateLandingDraftId(),
    false,
  );
  // The other tab ends the old draft on its host.
  return [
    {
      goneId: draft.id,
      next: { ...next, supersedes: null, supersedesRevision: undefined },
    },
  ];
}

const endedElsewhereListeners = new Set<() => void>();

/** Hears that a draft left this tab because another one ended it, or left it. */
export function subscribeDraftEndedElsewhere(listener: () => void): () => void {
  endedElsewhereListeners.add(listener);
  return () => endedElsewhereListeners.delete(listener);
}

function dropDraftsEndedElsewhere(): void {
  dropRetiredLandingDrafts(null);
  tellDraftEndedElsewhere();
}

function tellDraftEndedElsewhere(): void {
  for (const listener of endedElsewhereListeners) listener();
}

/** Rows of other tabs that wait for work on the same draft here. */
const waitingRows = new Set<string>();
/** The generation each draft got from another tab's edit, not from one here. */
const takenInGenerations = new Map<string, number>();
/** What was open when the account last left this tab. */
let leftView: {
  readonly owner: string;
  readonly view: LandingDraftView;
} | null = null;

/** Whether `generation` of draft `id` came from another tab. */
export function landingDraftEditTakenIn(
  id: string,
  generation: number,
): boolean {
  return takenInGenerations.get(id) === generation;
}

/** Whether another tab changed the text of draft `id` since this one saw it. */
export function landingDraftChangedInOtherTab(id: string): boolean {
  const name = landingDraftKey(browserOwner);
  return (
    isWebApp() &&
    ownsBrowserBucket(name) &&
    landingDraftRows.hasOtherText(name, id)
  );
}

/**
 * The text another tab saved in draft `id` and nobody saw here, as a draft of
 * its own when `id` is `discarded`: that is for the text this tab shows, and it
 * ends the row.
 */
function unseenTextOf(
  id: string,
  discarded: boolean,
): ReadonlyArray<LandingDraftTab> {
  const name = landingDraftKey(browserOwner);
  return discarded && isWebApp() && ownsBrowserBucket(name)
    ? unseenDraft(landingDraftRows.end(name, id))
    : [];
}

function unseenDraft(row: object | null): ReadonlyArray<LandingDraftTab> {
  // Under its own id it can be ended already, and would be dropped as that.
  return parsePersistedLandingDrafts([{ ...row, id: allocateLandingDraftId() }])
    .filter(({ content }) => !isEmptyLandingDraftContent(content))
    .map((draft) => ({
      ...forkedLandingDraft(draft, allocateLandingDraftId(), false),
      supersedes: null,
      supersedesRevision: undefined,
      closedOnThisDevice: true,
    }));
}

/** Keeps what another tab saved in draft `id` while this one was ending it. */
function keepSavedAfterEnd(id: string, text: string | null): void {
  const unseen = unseenDraft(landingDraftRows.savedAfterEnd(id, text));
  if (unseen.length === 0) return;
  useLandingDraftStore.setState(({ drafts }) => ({
    drafts: [...drafts, ...unseen],
  }));
  for (const draft of unseen) notifyDraftLocalEdit(draft.id);
}

/** This tab's account or its local data is gone: no row here stands for one. */
function forgetLandingRows(): void {
  landingDraftRows.reset();
  waitingRows.clear();
  takenInGenerations.clear();
  for (const timer of unsentTakenIn.values()) clearTimeout(timer);
  unsentTakenIn.clear();
}

const TAKEN_IN_SEND_DELAY_MS = 5_000;
const unsentTakenIn = new Map<string, number>();

/**
 * The tab that made an edit sends it to the computer. It can be closed before
 * that, so a tab that took the edit in sends it when it is still unsent.
 */
function sendTakenInLater(id: string): void {
  clearTimeout(unsentTakenIn.get(id));
  unsentTakenIn.set(
    id,
    window.setTimeout(() => {
      unsentTakenIn.delete(id);
      if (landingDraftIsDirty(id)) notifyDraftLocalEdit(id);
    }, TAKEN_IN_SEND_DELAY_MS),
  );
}

/** The store was just filled from the saved rows: each draft stands for its own. */
function noteLoadedRows(name: string): void {
  const saved = new Map(
    landingDraftRows.read(name).map((stored) => [stored.row.id, stored]),
  );
  for (const draft of useLandingDraftStore.getState().drafts) {
    const stored = saved.get(draft.id);
    if (stored !== undefined) landingDraftRows.took(draft, stored);
  }
}

/**
 * Another tab wrote the row of draft `id`. What is typed here is saved first,
 * then the later version stays. While a send, a picture being stored or a
 * dictation holds the draft here, the row waits for its end.
 */
function takeInLandingRow(id: string): void {
  waitingRows.delete(id);
  const name = landingDraftKey(browserOwner);
  if (!ownsBrowserBucket(name)) return;
  try {
    if (!draftRuntimeRegistry.isSubmitting(id))
      draftRuntimeRegistry.prepareHostDocument(id);
    if (draftRuntimeRegistry.holdsDocument(id)) {
      waitingRows.add(id);
      return;
    }
    const incoming = landingDraftRows.incoming(name, id);
    if (incoming.kind === "deleted") {
      // Its receipt could not be written there.
      if (!landingDraftIsRetired(id) && retireLandingDraft(id, null))
        completeLandingDraftDelete(id);
      dropDraftsEndedElsewhere();
    } else if (incoming.kind === "gone") {
      takeInGoneLandingRow(name, id);
    } else if (incoming.kind === "row") {
      installBrowserLandingRow(id, incoming);
    }
  } catch (error) {
    waitingRows.add(id);
    if (error instanceof DraftRuntimeGuardedFlushHeld) return;
    appLogger.warn("[landing-draft] another tab's draft was not taken in", {
      error: describeLogError(error),
    });
    // Tells the person when this tab's text is what did not fit.
    useLandingDraftStore.setState((state) => state);
  }
}

function takeInGoneLandingRow(name: string, id: string): void {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  if (draft === undefined) return;
  // That tab's computer no longer lists it, but this tab is using it.
  if (
    landingDraftIsDirty(id) ||
    (landingDraftOpenHere(draft) &&
      // An edit of it went on in a draft of its own in that tab.
      coveredDraftState(id, draft.ownerHostId) !== "left")
  ) {
    landingDraftRows.putBack(name, id);
    return;
  }
  if (landingDraftRows.unsaved(draft) !== null) keepTextTypedOnCopy(draft);
  useLandingDraftStore.getState().dropLocalMirror(id);
  tellDraftEndedElsewhere();
}

function takeInEveryLandingRow(): void {
  for (const id of landingDraftRows.ids(landingDraftKey(browserOwner)))
    takeInLandingRow(id);
}

function installBrowserLandingRow(
  id: string,
  incoming: Extract<IncomingLandingRow, { kind: "row" }>,
): void {
  const existing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === id);
  // Text that a full storage refused is still only here.
  if (existing !== undefined && landingDraftRows.unsaved(existing) !== null) {
    if (isCopyOfOwnDraft(existing)) keepTextTypedOnCopy(existing);
    else if (landingDraftRows.unsavedWins(existing, incoming)) return;
  }
  const row = parsePersistedLandingDrafts([incoming.row]).at(0);
  if (row === undefined) return;
  const sameBody =
    existing !== undefined &&
    sameDraftHostContent(existing.content, row.content);
  const next: LandingDraftTab = {
    ...row,
    settings: echoedRunSettings(row.settings, existing),
    ...(existing === undefined ? {} : takenMirrorFields(row, existing)),
    ...(sameBody
      ? { content: existing.content, selection: existing.selection }
      : {}),
    pendingView: parsePendingLandingView(incoming.row.pendingView).pendingView,
    // Which draft is open is each tab's own: a new one, or one opened again
    // elsewhere, stays closed here.
    closedOnThisDevice:
      existing === undefined || (existing.closed && !row.closed)
        ? true
        : existing.closedOnThisDevice,
  };
  if (next.closed)
    draftRuntimeRegistry.prepareHostClose(id, next.content, !sameBody);
  takenInGenerations.set(id, next.generation);
  takingInRow = true;
  try {
    useLandingDraftStore.setState((state) => ({
      drafts:
        existing === undefined
          ? [...state.drafts, next]
          : state.drafts.map((draft) => (draft.id === id ? next : draft)),
      activeDraftId:
        next.closed && state.activeDraftId === id ? null : state.activeDraftId,
    }));
  } finally {
    takingInRow = false;
  }
  const installed = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === id);
  if (installed === undefined) return;
  landingDraftRows.took(installed, incoming);
  draftRuntimeRegistry.applyHostDocument(
    id,
    installed.content,
    installed.selection,
    !sameBody,
  );
  if (landingDraftIsDirty(id)) sendTakenInLater(id);
  scheduleLandingImageReconcile();
}

/**
 * The mirror's bookkeeping of a row taken in. An acknowledgement on its way to
 * this tab names a generation of this tab's, so it must not cover an edit that
 * came from another tab.
 */
function takenMirrorFields(
  row: LandingDraftTab,
  existing: LandingDraftTab,
): Partial<LandingDraftTab> {
  const dirty = row.generation > row.syncedGeneration;
  const generation = Math.max(
    row.generation,
    dirty ? existing.generation + 1 : existing.generation,
  );
  const known =
    row.adoption.state === "unadopted" && existing.adoption.state === "adopted"
      ? existing
      : row;
  return {
    generation,
    syncedGeneration: dirty
      ? Math.min(row.syncedGeneration, generation - 1)
      : generation,
    localContentGeneration:
      dirty && row.localContentGeneration !== undefined
        ? generation
        : undefined,
    adoption: known.adoption,
    ownerHostId: known.ownerHostId,
    origin: known.origin,
    publication: known.publication,
    hostRevision:
      known.ownerHostId === existing.ownerHostId
        ? Math.max(row.hostRevision, existing.hostRevision)
        : known.hostRevision,
  };
}

/**
 * The account's start-page drafts as the website saved them, without a New
 * task of another account, which is hidden here; `null` while this tab does
 * not hold `userId`'s.
 */
export function savedLandingDrafts(
  userId: string,
): ReadonlyArray<LandingDraftTab> | null {
  const name = landingDraftKey(userId);
  return isWebApp() && ownsBrowserBucket(name)
    ? parsePersistedLandingDrafts(
        landingDraftRows.read(name).map(({ row }) => row),
      ).filter(landingDraftShownNow)
    : null;
}

/**
 * Replaces the text of draft `id` with a later one from the cloud. False while
 * something typed, sent or read in here still holds the draft.
 */
export function takeLaterLandingText(
  id: string,
  later: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
    readonly settings: ChatRunSettings | null;
  },
): boolean {
  if (draftRuntimeRegistry.holdsDocument(id)) return false;
  const store = useLandingDraftStore.getState();
  const existing = store.drafts.find((draft) => draft.id === id);
  // Text that a full storage refused is still only here.
  if (existing === undefined || landingDraftRows.unsaved(existing) !== null)
    return false;
  const settings = echoedRunSettings(later.settings, existing);
  if (settings !== null) store.setDraftSettings(id, settings);
  store.setDraftContent(id, later.content, later.selection);
  if (!landingDraftIsSaved(id)) {
    // The cloud keeps it, and it is taken once there is room.
    useLandingDraftStore.setState(({ drafts }) => ({
      drafts: drafts.map((draft) => (draft.id === id ? existing : draft)),
    }));
    return false;
  }
  draftRuntimeRegistry.applyHostDocument(
    id,
    later.content,
    later.selection,
    true,
  );
  return true;
}

/** The person sent or discarded draft `id` here, so its cloud copy may go. */
function finishCloudCopies(id: string): void {
  if (isWebApp() && browserOwner !== null)
    finishCloudDraftCopiesOf(browserOwner, id);
}

/** Which drafts one browser tab has open, saved with its tabs and panes. */
interface LandingDraftView {
  readonly activeDraftId: string | null;
  readonly resumeDraftId: string | null;
  readonly openDraftIds: ReadonlyArray<string>;
}

export function readLandingDraftView(): LandingDraftView {
  const { activeDraftId, resumeDraftId, drafts } =
    useLandingDraftStore.getState();
  return {
    activeDraftId,
    resumeDraftId,
    openDraftIds: drafts.filter(landingDraftOpenHere).map(({ id }) => id),
  };
}

/** Opens the drafts `saved` names and no other: a window without a view has none open. */
export function restoreLandingDraftView(saved: unknown): void {
  const view = isRecord(saved) ? saved : {};
  const open: readonly unknown[] = Array.isArray(view.openDraftIds)
    ? view.openDraftIds
    : [];
  // No row holds the view, so there is nothing to save, and a full storage
  // cannot fail it.
  takingInRow = true;
  try {
    useLandingDraftStore.setState((state) => {
      const drafts = state.drafts.map((draft) => ({
        ...draft,
        closedOnThisDevice: open.includes(draft.id)
          ? undefined
          : (true as const),
      }));
      return {
        drafts,
        activeDraftId: parsePersistedActiveDraftId(view.activeDraftId, drafts),
        resumeDraftId:
          typeof view.resumeDraftId === "string" ? view.resumeDraftId : null,
      };
    });
  } finally {
    takingInRow = false;
  }
}

draftRuntimeRegistry.onWorkSettled(() => {
  if (waitingRows.size === 0) return;
  queueMicrotask(() => {
    for (const id of [...waitingRows]) takeInLandingRow(id);
  });
});

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (!isWebApp()) return;
    // "Clear local data" in another tab names itself before it deletes the
    // rows. A draft kept here would write its row again.
    if (event.key === phoneDraftLifetimeKey && event.newValue !== null) {
      unsavedByAccount.clear();
      if (browserOwner === null) return;
      leftView = null;
      resetLandingDraftsForAccountChange();
      forgetLandingRows();
      browserLifetime = availablePhoneDraftLifetime();
      return;
    }
    const id =
      browserOwner === null
        ? null
        : landingDraftRowId(landingDraftKey(browserOwner), event.key);
    if (id === null) return;
    keepSavedAfterEnd(id, event.newValue);
    takeInLandingRow(id);
  });
  // A page the browser kept and shows again heard no `storage` event meanwhile.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && isWebApp() && browserOwner !== null) {
      if (browserLifetime !== availablePhoneDraftLifetime()) {
        unsavedByAccount.clear();
        leftView = null;
        resetLandingDraftsForAccountChange();
        forgetLandingRows();
        browserLifetime = availablePhoneDraftLifetime();
      }
      takeInEveryLandingRow();
    }
  });
  window.addEventListener("storage", (event) => {
    if (!isLandingDraftRetirementKey(event.key) || event.newValue === null)
      return;
    dropDraftsEndedElsewhere();
  });
}
