import {
  PHONE_BASE_COUNT,
  PHONE_BASE_TOTAL_BYTES,
} from "@traycer/protocol/common/list-check";
import {
  ListCheckReader,
  type ListCheckCandidate,
} from "@traycer/protocol/common/list-check-reader";
import { listVolume } from "@traycer/protocol/common/list-volume";
import { type ListRead } from "@traycer/protocol/common/list-read";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupBuildCalls,
} from "../platform/sandbox-setup-builds";
import type { SandboxCostPrincipal } from "./sandbox-cost-list";
import {
  saveAutoPolicyViaHttp,
  type AutoPolicySaveResult,
} from "./auto-policy-save";
import {
  attachTaskEnvironmentViaHttp,
  type TaskEnvironmentAttachmentRequest,
  type TaskEnvironmentAttachmentResult,
} from "./task-environment-attachment";
import {
  taskMoveViaHttp,
  type TaskMoveCall,
  type TaskMoveResult,
} from "./task-move";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
  type BotConnectorSettingsResult,
} from "./bot-connector-settings";
import {
  skillsRequestViaHttp,
  type SkillsRequestResult,
  type SkillsRoute,
} from "./skills-request";
import {
  a2aReviewRequestViaHttp,
  type A2aReviewRequestResult,
  type A2aReviewRoute,
} from "./a2a-review-request";
import {
  listEnvironmentsViaHttp,
  type EnvironmentDirectoryResult,
} from "./environment-directory";
import {
  readHostOwnershipViaHttp,
  type HostOwnershipResult,
} from "./host-ownership";
import {
  listTeamComputersViaHttp,
  type TeamComputersResult,
} from "./team-computers";
import {
  mintTeamComputerInstallTokenViaHttp,
  type TeamComputerInstallTokenResult,
} from "./team-computer-install";
import {
  releaseTeamComputerViaHttp,
  type TeamComputerReleaseResult,
} from "./team-computer-release";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";
import type { AuthIdentityValidationResult } from "../auth/auth-validation-types";
import type { HostTokenSource } from "../auth/host-token-source";
import { forgetHostTokensOnSignOut } from "../auth/host-token-sign-out";
import { validateAuthTokenIdentityAccessOnly } from "../auth/auth-validation";
import {
  claimWhatsNewViaHttp,
  type WhatsNewClaimFetchResult,
  type WhatsNewRelease,
  listUserSessionsViaHttp,
  mintHostCredentialViaHttp,
  requestStepUpChallengeViaHttp,
  revokeAllSessionsViaHttp,
  revokeUserSessionViaHttp,
  toRetainedStepUpVerifyResult,
  verifyStepUpChallengeViaHttp,
  type ListUserSessionsFetchResult,
  type MintHostCredentialFetchResult,
  type RetainedStepUpVerifyFetchResult,
  type RevokeAllSessionsFetchResult,
  type RevokeUserSessionFetchResult,
  type StepUpChallengeFetchResult,
} from "../auth/devices-sessions-fetcher";
import {
  updateUserEmailViaHttp,
  type UpdateUserEmailFetchResult,
  type UserEmailChange,
} from "../auth/update-user-email";
import {
  linkLoginStatusViaHttp,
  mintLinkLoginCodeViaHttp,
  respondLinkLoginViaHttp,
  type LinkLoginStatusFetchResult,
  type MintLinkLoginCodeFetchResult,
  type RespondLinkLoginFetchResult,
} from "../auth/link-login";
import type { MintHostCredentialRequest } from "@traycer/protocol/auth/devices-sessions";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import {
  fetchRegisteredHostsUnpinned,
  type DirectoryRead,
  isWithinRelayFuseGrace,
  relayFleetRoute,
  type HostListFetchResult,
  type HostRegistryResult,
} from "./remote-fetcher";
import { applyHostKeyPinsGuarded, isHostKeyRowAdmitted } from "./host-key-pin";
import { registeredHostList } from "./registered-host-list";
import {
  updateHostVersionPolicyViaHttp,
  type UpdateHostVersionPolicyFetchResult,
  type UpdateHostVersionPolicyInput,
} from "./host-version-policy-fetcher";
import {
  deregisterHostViaHttp,
  type DeregisterHostFetchResult,
} from "./host-deregister-fetcher";
import type {
  FleetRefreshOutcome,
  HostRestartRequestResult,
  IFileDropHost,
  ISecureStorage,
  ITokenStore,
  ITrayState,
  IWorkspaceFoldersHost,
  LocalHostSnapshot,
  LocalHostUnresponsive,
  RegisteredHostsChange,
  StoredCredentials,
  TrayEpic,
  TrayIndicatorState,
} from "../platform/runner-host";
import {
  createInProcessSelectionAuthority,
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  inertLocalHostOutageSignal,
  unavailableLocalHostEnsurePort,
} from "../host-selection/in-process-selection-authority";
import {
  createIncrementingIncarnationIds,
  silentAuthorityLog,
  systemAuthorityClock,
} from "../host-selection/selection-authority-engine";
import type {
  HostFleetEntry,
  HostFleetRoute,
  SelectionAuthorityClient,
} from "../host-selection/selection-authority-contract";
import { disposable, type Disposable } from "../platform/uri-callback";
import {
  createSandboxViaHttp,
  destroySandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxViaHttp,
  fetchTraycerModelsViaHttp,
  getSandboxAutomationViaHttp,
  keepSandboxViaHttp,
  listSandboxesViaHttp,
  exchangeSandboxList,
  type SandboxListTransport,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  cancelSandboxWakeViaHttp,
  runSandboxVerbViaHttp,
  updateSandboxVersionPolicyViaHttp,
  type SandboxAutomationFetchResult,
  type SandboxAutomationOpenFetchResult,
  type SandboxCatalogueFetchResult,
  type SandboxCostsFetchResult,
  type SandboxCostFetchResult,
  type SandboxFetchResult,
  type SandboxCreateFetchResult,
  type SandboxDestroyGuard,
  type SandboxListFetchResult,
  type SandboxCancelWakeFetchResult,
  type SandboxLifecycleVerbFetchResult,
  type SandboxVerbFetchResult,
  type SandboxVersionPolicyFetchResult,
  type TraycerModelsFetchResult,
} from "./sandbox-control";
import {
  fetchNotificationEntryStatesViaHttp,
  type NotificationEntryStatesFetchResult,
} from "./notification-entry-states";
import {
  voiceSessionsAnswerViaHttp,
  voiceSessionsAvailabilityViaHttp,
  voiceSessionsEndViaHttp,
  voiceSessionsMintViaHttp,
  type VoiceAnswerFetchResult,
  type VoiceAnswerRequest,
  type VoiceAvailabilityFetchResult,
  type VoiceSessionEndFetchResult,
  type VoiceSessionIndicator,
  type VoiceSessionMintFetchResult,
  type VoiceSessionMintRequest,
  type VoiceTrayAction,
} from "./voice-sessions";
import {
  replaceEnvironmentApiKeyViaHttp,
  type EnvironmentApiKeyReplaceRequest,
  type EnvironmentApiKeyReplaceResult,
  fetchEnvironmentProvidersViaHttp,
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
  type EnvironmentProvidersFetchResult,
  type SandboxGrantsFetchResult,
  type TeamEnvironmentFetchResult,
} from "./sandbox-secrets";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import { SignedInUser } from "../auth/signed-in-user";
import type { EnvironmentTransport } from "../environment/environment-cloud";

/**
 * One selection-fleet member: a host id, whether it is a sandbox and whether
 * a team owns it.
 */
export interface FleetHostRow {
  readonly hostId: string;
  readonly sandbox: boolean;
  readonly teamOwned: boolean;
  /** `HostFleetEntry.route`. */
  readonly route: HostFleetRoute;
  /** Registry identity for the final admission check; loopback has none. */
  readonly hostKey?: {
    readonly publicKey: string;
    readonly pqPublicKey: string | null;
  };
}

type FleetRead = {
  readonly candidate?: ListCheckCandidate<HostListResponse>;
  readonly rows: readonly FleetHostRow[];
  readonly registryHostIds: readonly string[] | null;
};

/** The fleet rows one registry listing describes. */
function fleetRowsOfListing(
  response: HostListResponse,
): readonly FleetHostRow[] {
  const nowMs = Date.now();
  return response.hosts.map((host) => ({
    hostId: host.hostId,
    hostKey: {
      publicKey: host.publicKey,
      pqPublicKey: host.pqPublicKey ?? null,
    },
    sandbox: host.kind === "sandbox",
    teamOwned: host.owner?.kind === "team",
    route: relayFleetRoute(
      host.status.connectivity,
      isWithinRelayFuseGrace(host.status, nowMs),
    ),
  }));
}

function sameFleetHosts(
  left: readonly HostFleetEntry[],
  right: readonly HostFleetEntry[],
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        entry.hostId === other.hostId &&
        entry.kind === other.kind &&
        entry.teamOwned === other.teamOwned &&
        entry.route === other.route
      );
    })
  );
}

const STEP_UP_EXPIRY_SKEW_MS = 5_000;

interface RetainedStepUpCredential {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

/** `ITokenStore` plus what the computer list needs to drop an out-of-date answer. */
interface InPageTokenStore extends ITokenStore {
  /**
   * Goes up in the same step as the write that changes the stored credential,
   * before any listener runs: a listing is read before and after its request,
   * and an answer for an older version is dropped.
   */
  credentialVersion(): number;
  matches(userId: string | null, bearer: string): boolean;
}

/** The subscribe side of a page signal: it was resumed, or its network moved. */
interface PageSignal {
  subscribe(handler: () => void): Disposable;
}

export interface InPageRunnerHostOptions {
  readonly listReads: {
    readonly fleet: ListRead;
    readonly directory: ListRead;
  };
  readonly authnBaseUrl: string;
  /** traycer-server, which serves the sandbox control plane. */
  readonly serverBaseUrl: string;
  /** The server pool's endpoint (`IRunnerHost.poolBaseUrl`); `""` for none. */
  readonly poolBaseUrl: string;
  readonly environmentTransport: EnvironmentTransport;
  /**
   * The `Proxy-Authorization` token every traycer-server call carries, or
   * `null` where nothing in front of the server asks for one.
   */
  readonly proxyToken: () => Promise<string | null>;
  readonly tokenStore: InPageTokenStore;
  readonly secureStorage: ISecureStorage;
  readonly hostTokens: HostTokenSource;
  readonly systemResume: PageSignal;
  readonly networkPath: PageSignal;
  readonly readSandboxCosts: (
    principal: SandboxCostPrincipal,
    timezone: string | null,
  ) => Promise<SandboxCostsFetchResult>;
  /**
   * Overrides where the selection authority's fleet membership comes from, or
   * `null` for the production answer (the registry list under the stored
   * bearer). A dev entry passes the same dev-slot source the directory's
   * `remoteFetcher` uses, so the authority can derive an effective host for a
   * loopback dev host that is not registered in the cloud. Resolves to the
   * fleet's rows, each flagged sandbox or not, or `null` on a transient
   * failure (the current fleet is retained - a blip must not read as "you own
   * no hosts"). Given the stored sign-in, or `null` while signed out.
   */
  readonly fleetHostIds:
    | ((
        stored: StoredCredentials | null,
      ) => Promise<readonly FleetHostRow[] | null>)
    | null;
  /**
   * How the list names the computers refused for their key, or `null` in a
   * shell where the person cannot approve a new key.
   */
  readonly blockedHosts: { readonly staging: boolean } | null;
}

/**
 * The part of `IRunnerHost` a shell with no main process answers inside the
 * page: which computers exist and which one is picked, their tokens, and every
 * authn and traycer-server call. Unlike the desktop, which routes these calls
 * through Electron main to escape renderer-origin CORS, the page owns its
 * requests and calls the shared `*ViaHttp` helpers directly. Nothing here
 * reimplements a request: every member below delegates to the helper the
 * desktop's main process also uses, so the two boundaries cannot drift.
 */
export abstract class InPageRunnerHost {
  readonly authnBaseUrl: string;
  private readonly serverBaseUrl: string;
  readonly poolBaseUrl: string;
  readonly environmentTransport: EnvironmentTransport;
  private readonly proxyToken: () => Promise<string | null>;
  private readonly sandboxSetupBuildCalls: SandboxSetupBuildCalls;
  readonly tokenStore: InPageTokenStore;
  readonly secureStorage: ISecureStorage;
  readonly hostTokens: HostTokenSource;
  private readonly readSandboxCosts: InPageRunnerHostOptions["readSandboxCosts"];
  readonly hasLocalHost = false;
  readonly readsClipboardQuietly = false;
  readonly zoom = null;
  readonly service = null;
  readonly traycerCli = null;
  readonly migration = null;
  readonly hostManagement = null;
  readonly hostTray = null;
  // No local host, so no lifecycle policy to configure.
  readonly hostLifecycle = null;
  readonly browserView = null;
  readonly tray: ITrayState = noopTrayState;
  readonly workspaceFolders: IWorkspaceFoldersHost = {
    // No native folder dialog in a page - remote-host folder adds go
    // through the RPC-backed remote folder picker in gui-app.
    canPickNatively: false,
    pickFolders: async (): Promise<readonly string[]> => [],
  };
  readonly fileDrops: IFileDropHost = {
    resolveDroppedFilePaths: async (
      files: readonly File[],
    ): Promise<readonly string[]> => {
      void files;
      return [];
    },
    copyDroppedFilePaths: async (
      paths: readonly string[],
    ): Promise<readonly string[]> => paths,
    readNativeClipboardFilePaths: async (): Promise<readonly string[]> => [],
  };
  private retainedStepUpCredential: RetainedStepUpCredential | null = null;
  /**
   * How many fleet reads (`refreshHostFleet`, `listRegisteredHosts`) have
   * started; each read's ordinal.
   */
  private fleetReadsStarted = 0;
  /** The ordinal of the newest read that published, or 0. */
  private newestPublishedFleetRead = 0;
  private readonly listReads: InPageRunnerHostOptions["listReads"];
  protected readonly listChecks = new ListCheckReader({
    bytes: PHONE_BASE_TOTAL_BYTES,
    count: PHONE_BASE_COUNT,
  });
  private fleetReadFailedGeneration: number | null = null;
  /**
   * Each listing `adoptListing` put in front of the authority, keyed by the
   * response object `listRegisteredHosts` resolved with, to the identity
   * generation it was adopted under. Weak, so a listing nobody holds any more
   * takes its acknowledgement with it; see `fleetHoldsListing`.
   */
  private readonly adoptedListings = new WeakMap<HostListResponse, number>();
  private readonly listingRegistryHostIds = new WeakMap<
    HostListResponse,
    readonly string[]
  >();
  // The same selection engine as desktop, run in this window.
  // With no local host it can use a remote computer or the configured pool.
  readonly selectionFleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId: null,
    hosts: [],
  });
  readonly selectionIdentity = new InMemoryAuthorityIdentitySource(null);
  readonly selectionAuthority: SelectionAuthorityClient;
  private readonly fleetHostIds: InPageRunnerHostOptions["fleetHostIds"];
  private readonly blockedHosts: InPageRunnerHostOptions["blockedHosts"];

  constructor(options: InPageRunnerHostOptions) {
    const tokenStore = options.tokenStore;
    this.authnBaseUrl = options.authnBaseUrl;
    this.serverBaseUrl = options.serverBaseUrl;
    this.poolBaseUrl = options.poolBaseUrl;
    this.environmentTransport = options.environmentTransport;
    this.proxyToken = options.proxyToken;
    this.sandboxSetupBuildCalls = createSandboxSetupBuildCalls(
      this.serverBaseUrl,
      this.proxyToken,
      this.environmentTransport,
    );
    this.tokenStore = tokenStore;
    this.listReads = options.listReads;
    this.secureStorage = options.secureStorage;
    this.readSandboxCosts = options.readSandboxCosts;
    this.fleetHostIds = options.fleetHostIds;
    this.blockedHosts = options.blockedHosts;
    this.hostTokens = options.hostTokens;
    forgetHostTokensOnSignOut(
      {
        current: async () => (await tokenStore.get())?.user.id ?? null,
        onChange: (listener) => {
          const subscription = tokenStore.subscribe((change) => {
            listener(change.present ? change.userId : null);
          });
          return () => subscription.dispose();
        },
      },
      this.hostTokens,
    );
    this.selectionAuthority = createInProcessSelectionAuthority({
      fleet: this.selectionFleet,
      identity: this.selectionIdentity,
      // Refusing (rather than deferring) is what makes the engine's ∅
      // definition come out right on a shell that can never provision: no
      // usable lease AND no ensure available.
      localHostEnsure: unavailableLocalHostEnsurePort,
      localOutage: inertLocalHostOutageSignal,
      clock: systemAuthorityClock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: this.poolBaseUrl.length > 0,
    }).client;
    // The identity port follows the token store: the stored credential IS the
    // signed-in identity (there is no separate auth-session process).
    // The generation advances only when the USER changes - `syncSelectionIdentity`
    // compares ids before setting - so a routine token rotation never wipes
    // the authority's evidence. The first answer seeds both ports from
    // whatever credential survived the last launch; the fleet publish rides
    // behind the identity so its generation stamp is the seeded one, not the
    // initial null's. A failed sign-in or fleet read is retried on the
    // next resume or network change.
    const selectionSignIn = new SignedInUser(tokenStore, (userId, previous) => {
      this.syncSelectionIdentity(userId);
      if (previous === undefined && userId === null) {
        void this.refreshHostFleet();
      }
    });
    selectionSignIn.start();
    const retryFailedReads = (): void => {
      selectionSignIn.readIfUnknown();
      if (
        this.fleetReadFailedGeneration ===
        this.selectionIdentity.current().generation
      ) {
        void this.refreshHostFleet();
      }
    };
    options.systemResume.subscribe(retryFailedReads);
    options.networkPath.subscribe(retryFailedReads);
  }

  /**
   * Advances the identity port when the signed-in USER actually changed, and
   * re-reads the fleet under the new identity - the same "identity change
   * refreshes the fleet" edge the engine's own doc names.
   */
  private syncSelectionIdentity(userId: string | null): void {
    if (this.selectionIdentity.current().identityKey === userId) {
      return;
    }
    this.listChecks.clear();
    // It acts as the person who confirmed, whoever asks.
    this.retainedStepUpCredential = null;
    this.selectionIdentity.set(userId);
    void this.refreshHostFleet();
  }

  /**
   * `IRunnerHost.refreshHostFleet`: re-reads fleet membership and publishes it
   * atomically. Callers are the membership mutations (a deregistration, a
   * fresh registration observed by the directory's poll) plus the identity
   * edge above; a duplicate call costs one refetch and can never publish
   * something false.
   *
   * The generation is captured before the (async) read and re-checked after,
   * so a fetch that raced an identity transition is dropped rather than
   * stamped onto the new account - `superseded`. A read that fails or throws
   * reports `unavailable` without replacing the authority's fleet.
   *
   * Reads overlap (this, the identity edge, and every directory listing -
   * see `listRegisteredHosts`), and they finish in any order. A successful
   * read superseded by a LATER-started publication is dropped as
   * `published`: the authority holds the newer fleet (see `publishFleetRead`).
   */
  async refreshHostFleet(): Promise<FleetRefreshOutcome> {
    const identity = this.selectionIdentity.current();
    const credentialVersion = this.tokenStore.credentialVersion();
    const read = this.startFleetRead();
    let fleetRead: FleetRead | "discarded" | null;
    try {
      fleetRead = await this.resolveFleetHostIds(credentialVersion, read);
    } catch {
      fleetRead = null;
    }
    if (
      this.selectionIdentity.current().generation !== identity.generation ||
      this.tokenStore.credentialVersion() !== credentialVersion
    ) {
      if (fleetRead !== "discarded") fleetRead?.candidate?.discard();
      return { kind: "superseded" };
    }
    if (fleetRead === "discarded") return { kind: "published" };
    if (fleetRead === null) {
      if (read > this.newestPublishedFleetRead) {
        this.fleetReadFailedGeneration = identity.generation;
        this.selectionFleet.publishReadFailed(identity.generation);
      }
      return { kind: "unavailable" };
    }
    this.settleListing(read, fleetRead.candidate);
    this.publishFleetRead(
      read,
      identity.generation,
      fleetRead.rows,
      fleetRead.registryHostIds,
    );
    return { kind: "published" };
  }

  private startFleetRead(): number {
    this.fleetReadsStarted += 1;
    return this.fleetReadsStarted;
  }

  /**
   * Publishes one read's rows, unless a LATER-started read has already
   * published: publishing the older rows over the newer would make the fleet,
   * and the pick made from it, depend on which response came back last rather
   * than on which was read last. Rows equal to the published fleet publish
   * nothing, so a poll that changes nothing costs the authority nothing.
   */
  private publishFleetRead(
    read: number,
    generation: number,
    rows: readonly FleetHostRow[],
    registryHostIds: readonly string[] | null,
  ): void {
    if (read < this.newestPublishedFleetRead) return;
    this.newestPublishedFleetRead = read;
    this.fleetReadFailedGeneration = null;
    const hosts = rows
      .filter(
        (row) =>
          row.hostKey === undefined ||
          isHostKeyRowAdmitted(
            row.hostId,
            row.hostKey.publicKey,
            row.hostKey.pqPublicKey,
          ),
      )
      .map((row) => ({
        hostId: row.hostId,
        kind: row.sandbox ? ("sandbox" as const) : ("remote" as const),
        teamOwned: row.teamOwned,
        route: row.route,
      }));
    const current = this.selectionFleet.snapshot();
    const observedIds =
      registryHostIds === null ? null : [...new Set(registryHostIds)].sort();
    const sameRoutes =
      current.identityGeneration === generation &&
      current.localHostId === null &&
      sameFleetHosts(current.hosts, hosts);
    const matchesObserved =
      observedIds !== null &&
      current.registryComplete === true &&
      current.registryHostIds?.length === observedIds.length &&
      observedIds.every(
        (hostId, index) => current.registryHostIds?.[index] === hostId,
      );
    // An overtaken read that agrees with the complete answer need not discard it.
    if (read !== this.fleetReadsStarted && sameRoutes && matchesObserved)
      return;
    const registryIds = read === this.fleetReadsStarted ? observedIds : null;
    const sameRegistry =
      registryIds === null
        ? current.registryComplete === false
        : matchesObserved;
    if (sameRoutes && sameRegistry) {
      return;
    }
    this.selectionFleet.publishRegistry(generation, null, hosts, registryIds);
  }

  /**
   * `null`: this shell owns no registry cadence - the directory keeps its own
   * poll timer, exactly as the browser/dev topology does. Membership changes
   * that poll observes reach the authority through `refreshHostFleet`.
   */
  onRegisteredHostsChange(
    handler: (push: RegisteredHostsChange) => void,
  ): Disposable | null {
    void handler;
    return null;
  }

  private async resolveFleetHostIds(
    credentialVersion: number,
    read: number,
  ): Promise<FleetRead | "discarded" | null> {
    if (this.fleetHostIds !== null) {
      // The dev entry's discovery: its loopback host plus the registry's.
      const rows = await this.fleetHostIds(await this.tokenStore.get());
      return rows === null ? null : { rows, registryHostIds: null };
    }
    const identity = this.selectionIdentity.current();
    const stored = await this.tokenStore.get();
    if (stored === null) {
      // Signed out is an answer, not a failure: an empty fleet is what lets
      // the engine retire a previous account's derivation.
      return { rows: [], registryHostIds: null };
    }
    const result = await this.readAcceptedListing(
      stored.token,
      identity,
      credentialVersion,
      read,
      "fleet",
      this.listReads.fleet,
    );
    if (result.kind !== "ok") {
      if (result.discarded && read < this.newestPublishedFleetRead)
        return "discarded";
      return null;
    }
    return {
      candidate: result.candidate,
      rows: fleetRowsOfListing(result.response),
      registryHostIds: this.listingRegistryHostIds.get(result.response) ?? null,
    };
  }

  beginAuthAttempt(): void {
    // Device-flow tokens arrive through `deviceFlow`; there is no callback
    // payload or attempt-specific URL state in the page.
  }

  validateAuthTokenIdentity(
    token: string,
    signal: AbortSignal | null,
  ): Promise<AuthIdentityValidationResult> {
    // Access-only: a stale token comes back `rejected` and the
    // caller routes the refresh spend through the locked `tokenStore.rotate`,
    // so validation can never consume a refresh token.
    return validateAuthTokenIdentityAccessOnly(
      this.authnBaseUrl,
      token,
      signal,
    );
  }

  /**
   * Every registry listing the app reads also refreshes the authority's
   * fleet, so the fleet and the directory stand on the SAME observation: a
   * host the directory now lists online is ranked online for the authority's
   * pick by that very response, not by a second read that may have seen it
   * differently. Fenced like `refreshHostFleet`, and adopted only for the
   * account the authority is scoped to: the bearer must be the stored one,
   * for the identity and generation the read started under. The dev entry's
   * fleet adds a loopback host the registry does not list, so it keeps its
   * own discovery.
   */
  async listRegisteredHosts(
    bearerToken: string,
    trigger: DirectoryRead | void,
  ): Promise<HostListFetchResult> {
    const identity = this.selectionIdentity.current();
    const credentialVersion = this.tokenStore.credentialVersion();
    const read = this.startFleetRead();
    // In-process shell: no CORS boundary to escape, so the shared HTTP helper
    // runs directly (browser/dev parity with the validator above).
    const result = await this.readAcceptedListing(
      bearerToken,
      identity,
      credentialVersion,
      read,
      "directory",
      typeof trigger === "object"
        ? "registry-directory:ring"
        : (trigger ?? this.listReads.directory),
    );
    if (result.kind === "ok") {
      try {
        if (this.fleetHostIds === null) {
          await this.adoptListing(
            read,
            identity,
            bearerToken,
            result.response,
            credentialVersion,
            result.candidate,
          );
        } else {
          this.settleListing(read, result.candidate);
        }
      } finally {
        result.candidate?.discard();
      }
    }
    if (
      this.selectionIdentity.current().generation !== identity.generation ||
      this.tokenStore.credentialVersion() !== credentialVersion
    )
      return { kind: "network-error" };
    if (result.kind !== "ok") return result;
    const hosts = result.response.hosts.filter((host) =>
      isHostKeyRowAdmitted(
        host.hostId,
        host.publicKey,
        host.pqPublicKey ?? null,
      ),
    );
    if (hosts.length !== result.response.hosts.length) {
      const response = { ...result.response, hosts };
      const registryIds = this.listingRegistryHostIds.get(result.response);
      if (registryIds !== undefined)
        this.listingRegistryHostIds.set(response, registryIds);
      return { kind: "ok", response };
    }
    return { kind: "ok", response: result.response };
  }

  // An older observation can still supply routes and its caller's result.
  // Only the latest start can establish a complete registry snapshot.
  private settleListing(
    read: number,
    candidate: ListCheckCandidate<HostListResponse> | undefined,
  ): void {
    if (read === this.fleetReadsStarted) candidate?.commit();
    else candidate?.discard();
  }

  private async readAcceptedListing(
    bearerToken: string,
    identity: { identityKey: string | null; generation: number },
    credentialVersion: number,
    order: number,
    consumer: "fleet" | "directory",
    read: ListRead,
  ): Promise<HostRegistryResult> {
    const isCurrent = (): boolean => {
      const live = this.selectionIdentity.current();
      return (
        live.generation === identity.generation &&
        live.identityKey === identity.identityKey &&
        this.tokenStore.credentialVersion() === credentialVersion
      );
    };
    if (!isCurrent()) return { kind: "network-error" };
    const matches = () =>
      this.tokenStore.matches(identity.identityKey, bearerToken);
    const result = await fetchRegisteredHostsUnpinned(
      this.authnBaseUrl,
      bearerToken,
      read,
      matches()
        ? {
            reader: this.listChecks,
            order,
            authority: [
              "user",
              identity.identityKey,
              identity.generation,
              credentialVersion,
            ],
            // A valid late answer can still teach us a host key. Ordering
            // fences new requests and publication, credentials fence pinning.
            current: () => isCurrent() && matches(),
            fleetSuperseded: () =>
              consumer === "fleet" && order < this.newestPublishedFleetRead,
            deliverSuperseded: consumer === "directory",
            fallback: () => listVolume.note("hosts", "fallbacks"),
          }
        : undefined,
    );
    if (result.kind !== "ok") return result;
    let delivered = false;
    try {
      let stored: StoredCredentials | null;
      try {
        stored = await this.tokenStore.get();
      } catch {
        return { kind: "network-error" };
      }
      if (
        stored === null ||
        stored.token !== bearerToken ||
        stored.user.id !== identity.identityKey ||
        !isCurrent()
      ) {
        return { kind: "network-error" };
      }
      const admitted = await applyHostKeyPinsGuarded(
        result.response.hosts,
        isCurrent,
      );
      if (!isCurrent()) return { kind: "network-error" };
      admitted.notify();
      if (!isCurrent()) return { kind: "network-error" };
      listVolume.note("hosts", "accepted");
      const response = {
        ...result.response,
        ...(this.blockedHosts === null
          ? { hosts: admitted.hosts }
          : registeredHostList({
              hosts: admitted.hosts,
              offered: result.response.hosts,
              changedStaticKeys: admitted.changedStaticKeys,
              userId: stored.user.id,
              staging: this.blockedHosts.staging,
            })),
      };
      this.listingRegistryHostIds.set(
        response,
        result.response.hosts.map((host) => host.hostId),
      );
      delivered = true;
      return { kind: "ok", response, candidate: result.candidate };
    } finally {
      if (!delivered) result.candidate?.discard();
    }
  }

  /**
   * Publishes a listing's fleet when it was read for the account the
   * authority is scoped to. Fails closed: if the stored credential cannot be
   * read, nothing is published and the caller still gets its listing - the
   * fleet keeps what it had, and the next listing tries again.
   */
  private async adoptListing(
    read: number,
    identity: { identityKey: string | null; generation: number },
    bearerToken: string,
    response: HostListResponse,
    credentialVersion: number,
    candidate: ListCheckCandidate<HostListResponse> | undefined,
  ): Promise<void> {
    let storedUserId: string | null;
    try {
      const stored = await this.tokenStore.get();
      storedUserId =
        stored !== null && stored.token === bearerToken ? stored.user.id : null;
    } catch {
      return;
    }
    if (
      storedUserId === null ||
      storedUserId !== identity.identityKey ||
      this.selectionIdentity.current().generation !== identity.generation ||
      this.tokenStore.credentialVersion() !== credentialVersion
    ) {
      return;
    }
    this.settleListing(read, candidate);
    this.publishFleetRead(
      read,
      identity.generation,
      fleetRowsOfListing(response),
      this.listingRegistryHostIds.get(response) ?? null,
    );
    // A later start can overtake this listing even if the rows still match.
    if (
      read === this.fleetReadsStarted &&
      response.hosts.every((host) =>
        isHostKeyRowAdmitted(
          host.hostId,
          host.publicKey,
          host.pqPublicKey ?? null,
        ),
      )
    ) {
      this.adoptedListings.set(response, identity.generation);
    }
  }

  /**
   * `IRunnerHost.fleetHoldsListing`: true only for a response object this
   * host's own `listRegisteredHosts` adopted, and only while the identity
   * generation it was adopted under is still current. A later listing is a
   * different object, so its own adoption (or the lack of one) decides it.
   */
  fleetHoldsListing(listing: HostListResponse): boolean {
    return (
      this.adoptedListings.get(listing) ===
      this.selectionIdentity.current().generation
    );
  }

  claimWhatsNew(
    bearerToken: string,
    release: WhatsNewRelease,
  ): Promise<WhatsNewClaimFetchResult> {
    return claimWhatsNewViaHttp(this.authnBaseUrl, bearerToken, release);
  }

  listUserSessions(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<ListUserSessionsFetchResult> {
    // Owning the request in-process, this hands the caller's signal straight to
    // `fetch` and aborts for real - the desktop can only settle its caller.
    return listUserSessionsViaHttp(this.authnBaseUrl, bearerToken, signal);
  }

  async revokeUserSession(
    bearerToken: string,
    familyId: string,
    useStepUpCredential: boolean,
  ): Promise<RevokeUserSessionFetchResult> {
    const stepUpToken = useStepUpCredential
      ? this.activeRetainedStepUpToken()
      : null;
    const result = await revokeUserSessionViaHttp(
      this.authnBaseUrl,
      stepUpToken ?? bearerToken,
      familyId,
    );
    // Parity with the desktop main-process handler (`auth-ipc.ts`): a
    // step-up-required verdict on a retained credential means the server just
    // rejected it, so holding it would re-send a credential known to be dead
    // and re-prompt in a loop.
    if (result.kind === "step-up-required" && useStepUpCredential) {
      this.retainedStepUpCredential = null;
    }
    return result;
  }

  async updateUserEmail(
    bearerToken: string,
    change: UserEmailChange,
    useStepUpCredential: boolean,
  ): Promise<UpdateUserEmailFetchResult> {
    const stepUpToken = useStepUpCredential
      ? this.activeRetainedStepUpToken()
      : null;
    const result = await updateUserEmailViaHttp(
      this.authnBaseUrl,
      stepUpToken ?? bearerToken,
      change,
    );
    if (result.kind === "step-up-required" && useStepUpCredential) {
      this.retainedStepUpCredential = null;
    }
    return result;
  }

  async revokeAllSessions(
    bearerToken: string,
  ): Promise<RevokeAllSessionsFetchResult> {
    const result = await revokeAllSessionsViaHttp(
      this.authnBaseUrl,
      this.activeRetainedStepUpToken() ?? bearerToken,
    );
    this.retainedStepUpCredential = null;
    return result;
  }

  mintHostCredential(
    bearerToken: string,
    request: MintHostCredentialRequest,
  ): Promise<MintHostCredentialFetchResult> {
    // The caller's own bearer: the mint is not step-up gated, so a retained
    // step-up credential must not be substituted here.
    return mintHostCredentialViaHttp(
      this.authnBaseUrl,
      bearerToken,
      request,
      null,
    );
  }

  requestStepUpChallenge(
    bearerToken: string,
  ): Promise<StepUpChallengeFetchResult> {
    return requestStepUpChallengeViaHttp(this.authnBaseUrl, bearerToken);
  }

  mintLinkLoginCode(
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<MintLinkLoginCodeFetchResult> {
    // In-process shell: the shared HTTP helper runs directly, and the caller's
    // signal aborts the request for real.
    return mintLinkLoginCodeViaHttp(this.authnBaseUrl, bearerToken, signal);
  }
  linkLoginStatus(
    bearerToken: string,
    code: string,
    signal: AbortSignal,
  ): Promise<LinkLoginStatusFetchResult> {
    return linkLoginStatusViaHttp(this.authnBaseUrl, bearerToken, code, signal);
  }

  respondLinkLogin(
    bearerToken: string,
    code: string,
    approve: boolean,
  ): Promise<RespondLinkLoginFetchResult> {
    return respondLinkLoginViaHttp(
      this.authnBaseUrl,
      bearerToken,
      code,
      approve,
    );
  }

  async verifyStepUpChallenge(
    bearerToken: string,
    code: string,
  ): Promise<RetainedStepUpVerifyFetchResult> {
    const result = await verifyStepUpChallengeViaHttp(
      this.authnBaseUrl,
      bearerToken,
      code,
    );
    if (result.kind === "ok") {
      this.retainedStepUpCredential = {
        accessToken: result.response.access_token,
        expiresAtMs:
          Date.now() +
          Math.max(
            0,
            result.response.expires_in * 1_000 - STEP_UP_EXPIRY_SKEW_MS,
          ),
      };
    }
    // Only expiry metadata crosses back out; the bearer stays in here.
    return toRetainedStepUpVerifyResult(result);
  }

  /**
   * Self-nulls on expiry so a dead credential is never re-sent, matching the
   * desktop closure and `MockRunnerHost` - the three must not drift.
   */
  private activeRetainedStepUpToken(): string | null {
    if (this.retainedStepUpCredential === null) {
      return null;
    }
    if (this.retainedStepUpCredential.expiresAtMs <= Date.now()) {
      this.retainedStepUpCredential = null;
      return null;
    }
    return this.retainedStepUpCredential.accessToken;
  }

  updateHostVersionPolicy(
    bearerToken: string,
    hostId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<UpdateHostVersionPolicyFetchResult> {
    // Addresses any registered host by id, not a local one.
    return updateHostVersionPolicyViaHttp(
      this.authnBaseUrl,
      bearerToken,
      hostId,
      input,
    );
  }

  readHostOwnership(
    bearer: string,
    hostId: string,
  ): Promise<HostOwnershipResult> {
    return readHostOwnershipViaHttp(this.authnBaseUrl, bearer, hostId);
  }

  listTeamComputers(
    bearer: string,
    environmentId: string,
  ): Promise<TeamComputersResult> {
    return listTeamComputersViaHttp(this.authnBaseUrl, bearer, environmentId);
  }
  mintTeamComputerInstallToken(
    bearerToken: string,
    environmentId: string,
  ): Promise<TeamComputerInstallTokenResult> {
    return mintTeamComputerInstallTokenViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
    );
  }

  releaseTeamComputer(
    bearer: string,
    hostId: string,
    environmentId: string,
  ): Promise<TeamComputerReleaseResult> {
    return releaseTeamComputerViaHttp(
      this.authnBaseUrl,
      bearer,
      hostId,
      environmentId,
    );
  }

  deregisterHostFromAccount(
    bearerToken: string,
    hostId: string,
  ): Promise<DeregisterHostFetchResult> {
    // Registry-only write, same vantage as the version policy above: it can
    // remove any registered host by id.
    return deregisterHostViaHttp(this.authnBaseUrl, bearerToken, hostId);
  }

  listSandboxSetupBuilds: SandboxSetupBuildCalls["listSandboxSetupBuilds"] = (
    bearer,
    environmentId,
  ) =>
    this.sandboxSetupBuildCalls.listSandboxSetupBuilds(bearer, environmentId);

  readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"] =
    (bearer, environmentId, buildId, before) =>
      this.sandboxSetupBuildCalls.readSandboxSetupBuildLog(
        bearer,
        environmentId,
        buildId,
        before,
      );

  rebuildSandboxSetup: SandboxSetupBuildCalls["rebuildSandboxSetup"] = (
    bearer,
    environmentId,
    approval,
  ) =>
    this.sandboxSetupBuildCalls.rebuildSandboxSetup(
      bearer,
      environmentId,
      approval,
    );

  cancelSandboxSetupBuild: SandboxSetupBuildCalls["cancelSandboxSetupBuild"] = (
    bearer,
    environmentId,
    approval,
  ) =>
    this.sandboxSetupBuildCalls.cancelSandboxSetupBuild(
      bearer,
      environmentId,
      approval,
    );

  useSandboxSetupBuild: SandboxSetupBuildCalls["useSandboxSetupBuild"] = (
    bearer,
    environmentId,
    buildId,
    turnOnCount,
  ) =>
    this.sandboxSetupBuildCalls.useSandboxSetupBuild(
      bearer,
      environmentId,
      buildId,
      turnOnCount,
    );

  private sandboxSendId = 0;
  private readonly preparedProxies = new Map<number, string | null>();
  readonly sandboxListTransport: SandboxListTransport = {
    inProcess: {
      reader: this.listChecks,
      capture: (userId, bearer) => {
        const version = this.tokenStore.credentialVersion();
        return () =>
          this.tokenStore.credentialVersion() === version &&
          this.tokenStore.matches(userId, bearer);
      },
    },
    prepare: async () => {
      const proxy = await this.proxyToken();
      const id = ++this.sandboxSendId;
      this.preparedProxies.set(id, proxy);
      return { id, serverBaseUrl: this.serverBaseUrl };
    },
    send: async (id, request) => {
      const proxy = this.preparedProxies.get(id);
      if (proxy === undefined) throw new Error("Sandbox list request expired");
      this.preparedProxies.delete(id);
      return exchangeSandboxList(this.serverBaseUrl, proxy, request);
    },
    finish: async (id, outcome) => {
      this.preparedProxies.delete(id);
      if (outcome === "accept-whole") listVolume.note("sandboxes", "fallbacks");
      if (outcome !== "discard") listVolume.note("sandboxes", "accepted");
    },
  };

  async listSandboxes(
    bearerToken: string,
    read: ListRead | void,
  ): Promise<SandboxListFetchResult> {
    return listSandboxesViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      read ?? this.listReads.directory,
    );
  }

  // Through the shell's environment transport, which follows no redirect.
  async listEnvironments(
    bearerToken: string,
  ): Promise<EnvironmentDirectoryResult> {
    return listEnvironmentsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
    );
  }

  async saveAutoPolicy(
    bearerToken: string,
    body: string,
  ): Promise<AutoPolicySaveResult> {
    return saveAutoPolicyViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
      body,
    );
  }

  async attachTaskEnvironment(
    bearerToken: string,
    request: TaskEnvironmentAttachmentRequest,
  ): Promise<TaskEnvironmentAttachmentResult> {
    return attachTaskEnvironmentViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
      request,
    );
  }

  async botConnectorSettings(
    bearerToken: string,
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    return botConnectorSettingsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
      request,
    );
  }

  async taskMove(
    bearerToken: string,
    call: TaskMoveCall,
  ): Promise<TaskMoveResult> {
    return taskMoveViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
      call,
    );
  }

  async skillsRequest(
    bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> {
    return skillsRequestViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
      route,
      body,
    );
  }

  async a2aReviewRequest(
    bearerToken: string,
    route: A2aReviewRoute,
    body: object,
  ): Promise<A2aReviewRequestResult> {
    return a2aReviewRequestViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      this.environmentTransport,
      route,
      body,
    );
  }

  async getSandboxCosts(
    bearerToken: string,
    timezone: string | null,
  ): Promise<SandboxCostsFetchResult> {
    const stored = await this.tokenStore.get();
    if (stored === null || stored.token !== bearerToken)
      return { kind: "unauthorized" };
    const userId = stored.user.id;
    const principal = {
      userId,
      bearerToken,
      isCurrent: async () => {
        const current = await this.tokenStore.get();
        return current?.token === bearerToken && current.user.id === userId;
      },
    };
    return this.readSandboxCosts(principal, timezone);
  }

  async getSandboxCost(
    bearerToken: string,
    sandboxId: string,
    timezone: string | null,
  ): Promise<SandboxCostFetchResult> {
    return fetchSandboxCostViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
      timezone,
    );
  }

  async getSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult> {
    return fetchSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
    );
  }

  async getSandboxCatalogue(
    bearerToken: string,
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    return fetchSandboxCatalogueViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      context,
    );
  }

  async getTraycerModels(
    bearerToken: string,
  ): Promise<TraycerModelsFetchResult> {
    return fetchTraycerModelsViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
    );
  }

  // The read and cleared state of the Traycer notifications the OS shows,
  // from the person's own feed, whatever computer the app is connected to.
  async getNotificationEntryStates(
    bearerToken: string,
    entryIds: readonly string[],
  ): Promise<NotificationEntryStatesFetchResult> {
    return fetchNotificationEntryStatesViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      entryIds,
    );
  }

  async getVoiceAvailability(
    bearerToken: string,
  ): Promise<VoiceAvailabilityFetchResult> {
    return voiceSessionsAvailabilityViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
    );
  }

  async mintVoiceSession(
    bearerToken: string,
    request: VoiceSessionMintRequest,
  ): Promise<VoiceSessionMintFetchResult> {
    return voiceSessionsMintViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      request,
    );
  }

  async answerVoiceCard(
    bearerToken: string,
    voiceSessionId: string,
    request: VoiceAnswerRequest,
  ): Promise<VoiceAnswerFetchResult> {
    return voiceSessionsAnswerViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      voiceSessionId,
      request,
    );
  }

  async endVoiceSession(
    bearerToken: string,
    voiceSessionId: string,
  ): Promise<VoiceSessionEndFetchResult> {
    return voiceSessionsEndViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      voiceSessionId,
    );
  }

  async createSandbox(
    bearerToken: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult> {
    return createSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      request,
    );
  }

  async destroySandbox(
    bearerToken: string,
    sandboxId: string,
    onlyIfIdle: SandboxDestroyGuard,
    answerOnceRecorded: boolean | void,
  ): Promise<SandboxVerbFetchResult> {
    return destroySandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
      onlyIfIdle,
      answerOnceRecorded,
    );
  }

  async patchSandbox(
    bearerToken: string,
    sandboxId: string,
    request: SandboxPatchRequest,
  ): Promise<SandboxVerbFetchResult> {
    return patchSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
      request,
    );
  }

  async updateSandboxVersionPolicy(
    bearerToken: string,
    sandboxId: string,
    input: UpdateHostVersionPolicyInput,
  ): Promise<SandboxVersionPolicyFetchResult> {
    return updateSandboxVersionPolicyViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
      input,
    );
  }

  async keepSandbox(
    bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxVerbFetchResult> {
    return keepSandboxViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
    );
  }

  async runSandboxVerb(
    bearerToken: string,
    sandboxId: string,
    verb: SandboxLifecycleVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
    waitForCapacity: boolean | void,
    answerOnceRecorded: boolean | void,
    force: boolean | void,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    return runSandboxVerbViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
      verb,
      gesture,
      timeoutMs,
      waitForCapacity,
      answerOnceRecorded,
      force,
    );
  }

  supportsCapacityWait(): boolean {
    return true;
  }

  async cancelSandboxWake(
    bearerToken: string,
    sandboxId: string,
    operationId: string,
  ): Promise<SandboxCancelWakeFetchResult> {
    return cancelSandboxWakeViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      sandboxId,
      operationId,
      null,
    );
  }

  async getSandboxAutomation(
    bearerToken: string,
    environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    return getSandboxAutomationViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      environmentId,
    );
  }

  async openSandboxAutomation(
    bearerToken: string,
    target: SandboxAutomationOpenTarget | null,
  ): Promise<SandboxAutomationOpenFetchResult> {
    return openSandboxAutomationViaHttp(
      this.serverBaseUrl,
      bearerToken,
      await this.proxyToken(),
      target,
    );
  }

  getSandboxGrants(
    bearerToken: string,
    environmentId: string | null,
    hostId: string,
  ): Promise<SandboxGrantsFetchResult> {
    return fetchSandboxGrantsViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
      hostId,
    );
  }

  getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult> {
    return fetchTeamEnvironmentViaHttp(this.authnBaseUrl, bearerToken, teamId);
  }

  replaceEnvironmentApiKey(
    bearerToken: string,
    request: EnvironmentApiKeyReplaceRequest,
  ): Promise<EnvironmentApiKeyReplaceResult> {
    return replaceEnvironmentApiKeyViaHttp(
      this.authnBaseUrl,
      bearerToken,
      request,
    );
  }

  getEnvironmentProviders(
    bearerToken: string,
    environmentId: string,
  ): Promise<EnvironmentProvidersFetchResult> {
    return fetchEnvironmentProvidersViaHttp(
      this.authnBaseUrl,
      bearerToken,
      environmentId,
    );
  }

  async getLastKnownLocalHostId(): Promise<string | null> {
    // This shell never runs a host, so there is no pid metadata to read and
    // no "my own host, currently down" case to disambiguate.
    return null;
  }

  async getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]> {
    void schemes;
    return [];
  }

  async openFullDiskAccessSettings(): Promise<void> {
    // No Full Disk Access pane, and no login import, in a page.
  }

  setVoiceSessionIndicator(indicator: VoiceSessionIndicator): Promise<void> {
    // No menu-bar or notification-area item outside the desktop app.
    void indicator;
    return Promise.resolve();
  }

  onVoiceTrayAction(handler: (action: VoiceTrayAction) => void): Disposable {
    // No voice item outside the desktop app, so no action ever comes from one.
    void handler;
    return disposable();
  }

  onLocalHostChange(
    handler: (snapshot: LocalHostSnapshot | null) => void,
  ): Disposable {
    handler(null);
    return disposable();
  }

  onLocalHostUnresponsive(
    handler: (state: LocalHostUnresponsive | null) => void,
  ): Disposable {
    handler(null);
    return disposable();
  }

  async requestHostRespawn(): Promise<HostRestartRequestResult> {
    // Nothing in the page can restart a host: the machine running it owns its
    // lifecycle. `declined` carries that back as a normal outcome the calling
    // surface renders - the lane never rejects.
    return {
      kind: "declined",
      message: "Restart this host from the machine running it.",
    };
  }

  async forceRestartUnresponsiveHost(): Promise<HostRestartRequestResult> {
    // This shell runs no local host, so it never offers this restart.
    return this.requestHostRespawn();
  }
}

const noopTrayState: ITrayState = {
  showsEpics: false,
  setEpics: async (epics: readonly TrayEpic[]): Promise<void> => {
    void epics;
  },
  setIndicator: async (state: TrayIndicatorState): Promise<void> => {
    void state;
  },
  onEpicSelected: (handler: (epicId: string) => void): Disposable => {
    void handler;
    return disposable();
  },
};
