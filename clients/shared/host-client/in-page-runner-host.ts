import {
  PHONE_BASE_COUNT,
  PHONE_BASE_TOTAL_BYTES,
} from "@traycer/protocol/common/list-check";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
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
  orderedTransport,
  readHostDirectory,
  type DirectoryRead,
  isWithinRelayFuseGrace,
  relayFleetRoute,
  type HostListFetchResult,
} from "./remote-fetcher";
import type { NativeHostListings } from "../platform/runner-host";
import {
  PhoneListings,
  type PhoneView,
  type ListedHostKey,
  type SavedHosts,
} from "./phone-listings";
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
  readonly hostKey?: ListedHostKey;
}

type FleetRead = {
  readonly response?: HostListResponse;
  readonly rows: readonly FleetHostRow[];
  readonly registry: ListedRegistry | null;
};

/** The computers a read named, and whether it can say there are no others. */
interface ListedRegistry {
  readonly hostIds: readonly string[];
  readonly complete: boolean;
}

/** One read of the registry, as both of its callers see it. */
type ListingAnswer =
  | Exclude<HostListFetchResult, { kind: "ok" }>
  | { readonly kind: "discarded" }
  | {
      readonly kind: "ok";
      readonly view: PhoneView;
    };

interface ListingReader {
  readonly identityKey: string | null;
  readonly generation: number;
  readonly credentialVersion: number;
}

function listedRegistry(view: PhoneView): ListedRegistry {
  return {
    hostIds: [...view.ids],
    complete: view.kind === "complete" && view.enumerate() !== null,
  };
}

/** Why a read failed, in the words its caller already handles. */
function failedListing(cause: unknown): ListingAnswer {
  if (typeof cause !== "object" || cause === null || !("kind" in cause))
    return { kind: "network-error" };
  if ("discarded" in cause && cause.discarded === true)
    return { kind: "discarded" };
  if (cause.kind !== "unauthorized") return { kind: "network-error" };
  const status = "status" in cause ? cause.status : undefined;
  return status === 401 || status === 403
    ? { kind: "unauthorized", status }
    : { kind: "unauthorized" };
}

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
      registrationRevision: host.registrationRevision,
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
  signedIn(): { readonly userId: string; readonly bearer: string } | null;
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
  readonly savedHosts: SavedHosts | null;
  readonly info: (line: string) => void;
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
  readonly nativeHostListings: NativeHostListings;
  private readonly listings: PhoneListings;
  /** The registry's two callers here. Each one's newest read replaces its last. */
  private readonly fleetCaller = {};
  private readonly directoryCaller = {};
  /** The newest read each caller issued, until it settles. */
  private newestDirectoryRead: {
    readonly read: number;
    readonly answer: Promise<HostListFetchResult>;
  } | null = null;
  /** This sign-in's first listing while it is on its way. */
  private firstListing: {
    readonly reader: ListingReader;
    readonly settled: Promise<unknown>;
  } | null = null;
  private readonly listingListeners = new Set<() => (() => void) | null>();
  private latestListing: {
    readonly read: number;
    readonly generation: number;
    readonly response: HostListResponse;
  } | null = null;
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
  private readonly info: (line: string) => void;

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
    this.info = options.info;
    const { savedHosts } = options;
    this.listings = new PhoneListings(
      options.authnBaseUrl,
      savedHosts,
      options.blockedHosts,
    );
    this.nativeHostListings = {
      ...(this.fleetHostIds === null
        ? {
            probe: (bearer: string, accept: (view: PhoneView) => boolean) =>
              this.probeDirectory(bearer, accept),
          }
        : {}),
      started: () => this.fleetReadsStarted,
      current: (identity, bearer) => {
        const latest = this.latestListing;
        const live = this.selectionIdentity.current();
        if (
          !latest ||
          latest.generation !== live.generation ||
          identity !== live.identityKey ||
          !this.tokenStore.matches(identity, bearer)
        )
          return null;
        return {
          read: latest.read,
          response: this.listings.admitted(latest.response),
        };
      },
      subscribe: (stage) => {
        this.listingListeners.add(stage);
        const release = stage();
        this.recheckSeededRoutes();
        release?.();
        return () => this.listingListeners.delete(stage);
      },
      directoryFor: (response) => this.listings.viewOf(response),
      registrationOf: (view, hostId) =>
        this.listings.registrationOf(view, hostId),
      ...(savedHosts === null
        ? {}
        : {
            saved: (identity) => this.listings.saved(identity),
            save: (identity, view) => this.listings.save(identity, view),
          }),
    };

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
  protected invalidateListings(): void {
    this.listings.follow(this.tokenStore.signedIn());
    this.latestListing = null;
    this.listChecks.clear();
  }
  private syncSelectionIdentity(userId: string | null): void {
    if (this.selectionIdentity.current().identityKey === userId) {
      return;
    }
    this.invalidateListings();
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
    const reader = this.listingReader();
    const identity = this.selectionIdentity.current();
    const read = this.startFleetRead();
    const pending = this.resolveFleetHostIds(reader, read);
    this.noteFirstListing(reader, pending);
    let fleetRead: FleetRead | "discarded" | null;
    try {
      fleetRead = await pending;
    } catch {
      fleetRead = null;
    }
    if (!this.isCurrentReader(reader)) return { kind: "superseded" };
    if (fleetRead === "discarded") return { kind: "published" };
    if (fleetRead === null) {
      if (read > this.newestPublishedFleetRead) {
        this.fleetReadFailedGeneration = identity.generation;
        this.selectionFleet.publishReadFailed(identity.generation);
      }
      return { kind: "unavailable" };
    }
    if (this.fleetHostIds === null && this.isLateListing(read))
      return { kind: "published" };
    this.publishFleetRead(read, identity.generation, fleetRead);
    return { kind: "published" };
  }

  private startFleetRead(): number {
    this.fleetReadsStarted += 1;
    return this.fleetReadsStarted;
  }

  private listingReader(): ListingReader {
    const { identityKey, generation } = this.selectionIdentity.current();
    return {
      identityKey,
      generation,
      credentialVersion: this.tokenStore.credentialVersion(),
    };
  }

  private isCurrentReader(reader: ListingReader): boolean {
    return (
      this.selectionIdentity.current().generation === reader.generation &&
      this.selectionIdentity.current().identityKey === reader.identityKey &&
      this.tokenStore.credentialVersion() === reader.credentialVersion
    );
  }

  /**
   * A launch asks for its computers twice, for the fleet and for the
   * directory. Two reads at once cannot tell a missing computer from one the
   * other read is answering for, so the directory takes the first one's answer.
   */
  private noteFirstListing(
    reader: ListingReader,
    settled: Promise<unknown>,
  ): void {
    if (this.latestListing !== null || this.fleetHostIds !== null) return;
    const first = { reader, settled };
    this.firstListing = first;
    void settled
      .catch(() => undefined)
      .finally(() => {
        if (this.firstListing === first) this.firstListing = null;
      });
  }

  // Startup may have recovered a key after the fleet's first answer. Retire
  // any now-unusable route without claiming a new observation of membership.
  private recheckSeededRoutes(): void {
    const latest = this.latestListing;
    if (
      !latest ||
      latest.generation !== this.selectionIdentity.current().generation
    )
      return;
    const listing = this.listings.admitted(latest.response);
    if (listing === latest.response) return;
    const current = this.selectionFleet.snapshot();
    const admitted = new Set(listing.hosts.map((host) => host.hostId));
    const hosts = current.hosts.filter((host) => admitted.has(host.hostId));
    if (hosts.length !== current.hosts.length)
      this.selectionFleet.publishRegistry(
        current.identityGeneration,
        null,
        hosts,
        current.registryComplete ? (current.registryHostIds ?? []) : null,
      );
  }

  /** A later successful start supersedes this read, even if routes compare equal. */
  private publishFleetRead(
    read: number,
    generation: number,
    result: FleetRead,
  ): void {
    if (read < this.newestPublishedFleetRead) return;
    const { response } = result;
    const releases: Array<() => void> = [];
    if (response) {
      this.latestListing = { read, generation, response };
      for (const stage of this.listingListeners) {
        const release = stage();
        if (release !== null) releases.push(release);
      }
    }
    this.publishRoutes(read, generation, result);
    // Equal routes can hide changed keys, labels, or the first confirmed empty list.
    if (response && this.latestListing?.response === response) {
      for (const release of releases) release();
    }
  }

  private publishRoutes(
    read: number,
    generation: number,
    { rows, registry }: FleetRead,
  ): void {
    this.newestPublishedFleetRead = read;
    this.fleetReadFailedGeneration = null;
    const hosts = rows
      .filter(
        (row) =>
          row.hostKey === undefined ||
          this.listings.admits(row.hostId, row.hostKey),
      )
      .map((row) => ({
        hostId: row.hostId,
        kind: row.sandbox ? ("sandbox" as const) : ("remote" as const),
        teamOwned: row.teamOwned,
        route: row.route,
      }));
    const current = this.selectionFleet.snapshot();
    const observedIds =
      registry === null ? null : [...new Set(registry.hostIds)].sort();
    const sameRoutes =
      current.identityGeneration === generation &&
      current.localHostId === null &&
      sameFleetHosts(current.hosts, hosts);
    const confirms =
      read === this.fleetReadsStarted && registry?.complete === true;
    const agrees =
      observedIds !== null &&
      current.registryComplete === true &&
      current.registryHostIds?.length === observedIds.length &&
      observedIds.every(
        (hostId, index) => current.registryHostIds?.[index] === hostId,
      );
    // A read that cannot say it saw everything, or was overtaken, adds no
    // evidence by agreeing with the held complete answer, and ends nothing.
    if (sameRoutes && agrees) return;
    const registryIds = confirms ? observedIds : null;
    if (
      sameRoutes &&
      registryIds === null &&
      current.registryComplete === false
    )
      return;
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
    reader: ListingReader,
    read: number,
  ): Promise<FleetRead | "discarded" | null> {
    if (this.fleetHostIds !== null) {
      // The dev entry's discovery: its loopback host plus the registry's.
      const rows = await this.fleetHostIds(await this.tokenStore.get());
      return rows === null ? null : { rows, registry: null };
    }
    const stored = await this.tokenStore.get();
    if (stored === null) {
      // Signed out is an answer, not a failure: an empty fleet is what lets
      // the engine retire a previous account's derivation.
      return { rows: [], registry: null };
    }
    const answer = await this.readListing(
      stored.token,
      reader,
      read,
      "fleet",
      this.listReads.fleet,
    );
    if (answer.kind === "discarded") return "discarded";
    // A read that failed says so, even where a newer one has answered since.
    if (answer.kind !== "ok") return null;
    if (this.isLateListing(read)) return "discarded";
    return this.adoptFleetListing(answer.view);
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
    const reader = this.listingReader();
    const first = this.firstListing;
    // An arrival asks what the registry says from now on, so it reads itself.
    if (
      first !== null &&
      typeof trigger !== "object" &&
      this.isCurrentReader(first.reader)
    ) {
      await first.settled.catch(() => undefined);
      const listed = this.latestListing;
      if (!this.isCurrentReader(reader)) return { kind: "network-error" };
      if (
        listed !== null &&
        listed.generation === reader.generation &&
        this.tokenStore.matches(reader.identityKey, bearerToken)
      )
        return {
          kind: "ok",
          response: this.listings.admitted(listed.response),
        };
    }
    const read = this.startFleetRead();
    const answer = this.readForDirectory(
      bearerToken,
      reader,
      read,
      typeof trigger === "object"
        ? "registry-directory:ring"
        : (trigger ?? this.listReads.directory),
    );
    const own = { read, answer };
    this.newestDirectoryRead = own;
    try {
      return await answer;
    } finally {
      if (this.newestDirectoryRead === own) this.newestDirectoryRead = null;
    }
  }

  private adoptFleetListing(view: PhoneView): FleetRead {
    const response = this.listings.adopt(view);
    return {
      rows: fleetRowsOfListing(response),
      registry: listedRegistry(view),
      response,
    };
  }

  private async probeDirectory(
    bearer: string,
    accept: (view: PhoneView) => boolean,
  ): Promise<boolean> {
    const reader = this.listingReader();
    const read = this.startFleetRead();
    const answer = await this.readListing(
      bearer,
      reader,
      read,
      "probe",
      "registry-directory:timer",
    );
    if (
      answer.kind !== "ok" ||
      !this.isCurrentReader(reader) ||
      this.isLateListing(read) ||
      !accept(answer.view)
    )
      return false;
    this.publishFleetRead(
      read,
      reader.generation,
      this.adoptFleetListing(answer.view),
    );
    return true;
  }

  private async readForDirectory(
    bearerToken: string,
    reader: ListingReader,
    read: number,
    label: ListRead,
  ): Promise<HostListFetchResult> {
    const answer = await this.readListing(
      bearerToken,
      reader,
      read,
      "directory",
      label,
    );
    if (!this.isCurrentReader(reader)) return { kind: "network-error" };
    if (answer.kind === "discarded") {
      // A newer directory read took this one's place, and answers both.
      const newer = this.newestDirectoryRead;
      return newer !== null && newer.read > read
        ? newer.answer
        : { kind: "network-error" };
    }
    if (answer.kind !== "ok") return answer;
    const late = this.isLateListing(read);
    const response = late
      ? this.listings.bind(answer.view)
      : this.listings.adopt(answer.view);
    if (!late) {
      if (this.fleetHostIds === null)
        this.publishFleetRead(read, reader.generation, {
          rows: fleetRowsOfListing(response),
          registry: listedRegistry(answer.view),
          response,
        });
      // The dev entry's fleet adds a loopback host the registry does not
      // list, so it keeps its own discovery.
      else
        this.latestListing = {
          read,
          generation: reader.generation,
          response,
        };
    }
    if (!this.isCurrentReader(reader)) return { kind: "network-error" };
    const latest = this.latestListing;
    return {
      kind: "ok",
      response: this.listings.admitted(
        latest !== null && latest.read > read ? latest.response : response,
      ),
    };
  }

  private isLateListing(read: number): boolean {
    return this.latestListing !== null && read < this.latestListing.read;
  }

  /** Whether the stored sign-in is the one this read was asked for. */
  private async isStoredBearer(
    bearerToken: string,
    reader: ListingReader,
  ): Promise<boolean> {
    try {
      const stored = await this.tokenStore.get();
      return (
        stored !== null &&
        stored.token === bearerToken &&
        stored.user.id === reader.identityKey &&
        this.isCurrentReader(reader)
      );
    } catch {
      return false;
    }
  }

  private async readListing(
    bearerToken: string,
    reader: ListingReader,
    order: number,
    consumer: "fleet" | "directory" | "probe",
    label: ListRead,
  ): Promise<ListingAnswer> {
    const { identityKey, generation, credentialVersion } = reader;
    const matches = () => this.tokenStore.matches(identityKey, bearerToken);
    if (
      identityKey === null ||
      !this.isCurrentReader(reader) ||
      !(matches() || (await this.isStoredBearer(bearerToken, reader)))
    )
      return { kind: "network-error" };
    const current = () => this.isCurrentReader(reader);
    const send = orderedTransport(label);
    let correction: number | null = null;
    const result = await readHostDirectory(
      this.authnBaseUrl,
      bearerToken,
      {
        authority: this.listings.begin(identityKey, bearerToken),
        caller: consumer === "fleet" ? this.fleetCaller : this.directoryCaller,
        current,
        info: this.info,
        check: matches()
          ? {
              reader: this.listChecks,
              order,
              authority: ["user", identityKey, generation, credentialVersion],
              current: () => current() && matches(),
              fleetSuperseded: () =>
                consumer === "fleet" && order < this.newestPublishedFleetRead,
              deliverSuperseded: consumer === "directory",
              fallback: () => listVolume.note("hosts", "fallbacks"),
            }
          : undefined,
        // When two reads at once disagree, one further read settles it, and
        // its answer goes to everyone.
        live:
          this.fleetHostIds === null
            ? {
                current,
                bearer: () => bearerToken,
                changed: (view) => {
                  if (correction === null || this.isLateListing(correction))
                    return;
                  const response = this.listings.adopt(view);
                  this.publishFleetRead(correction, generation, {
                    rows: fleetRowsOfListing(response),
                    registry: listedRegistry(view),
                    response,
                  });
                },
              }
            : undefined,
      },
      (service, token, check, signal, corrective) => {
        if (corrective) correction = this.startFleetRead();
        return send(service, token, check, signal, corrective);
      },
    );
    if (result.kind === "discarded") return result;
    if (result.kind === "failed") return failedListing(result.cause);
    if (!(await this.isStoredBearer(bearerToken, reader)))
      return { kind: "network-error" };
    return { kind: "ok", view: result };
  }

  /** See `DevHostRegistrySource.admits`. */
  admitsListedHost(hostId: string, key: ListedHostKey): boolean {
    return this.listings.admits(hostId, key);
  }

  fleetHoldsListing(listing: HostListResponse): boolean {
    const latest = this.latestListing;
    return (
      this.fleetHostIds === null &&
      latest?.response === listing &&
      latest.generation === this.selectionIdentity.current().generation &&
      this.listings.admitted(listing) === listing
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
