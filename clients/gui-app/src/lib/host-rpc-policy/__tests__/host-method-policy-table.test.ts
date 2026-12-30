import { opencodeProviderRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  HOST_UNARY_RPC_ROUTES,
  RETAINED_SKILL_CONFIGURATION_METHODS,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { ConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { CATALOG_PROBE_TIMEOUT_MAX_SECONDS } from "@traycer/protocol/config/schema";
import { CATALOG_LIST_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/catalog-list-response-timeout";
import { COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/communication-graph-page-response-timeout";
import { DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS } from "@/lib/drafts/draft-blob-transport-budget";
import {
  CHAT_PUBLICATION_WAIT_POLL_LANE,
  GIT_DIRTY_SUBMODULE_POLL_LANE,
  GIT_INITIAL_ERROR_POLL_LANE,
  GIT_STALE_ERROR_POLL_LANE,
  HARNESS_ALL_AVAILABLE_POLL_LANE,
  HARNESS_INITIAL_ERROR_POLL_LANE,
  HARNESS_PENDING_POLL_LANE,
  HARNESS_STALE_ERROR_POLL_LANE,
  HARNESS_UNAVAILABLE_POLL_LANE,
  HOST_METHOD_POLL_TABLE,
  NOTIFICATION_INDICATOR_ERROR_POLL_LANE,
  ONBOARDING_DRAFT_INITIAL_ERROR_POLL_LANE,
  ONBOARDING_DRAFT_PROVIDERS_UNSETTLED_POLL_LANE,
  ONBOARDING_DRAFT_STALE_ERROR_POLL_LANE,
  PROVIDERS_INITIAL_ERROR_POLL_LANE,
  PROVIDERS_INSTALLING_POLL_LANE,
  PROVIDERS_LIMITED_POLL_LANE,
  PROVIDERS_PENDING_POLL_LANE,
  PROVIDERS_RETRY_OBSERVATION_GRACE_MS,
  PROVIDERS_RETRY_SCHEDULED_POLL_LANE,
  PROVIDERS_STALE_ERROR_POLL_LANE,
  PROVIDERS_STEADY_POLL_LANE,
  SPEECH_MODEL_INITIAL_ERROR_POLL_LANE,
  SPEECH_MODEL_DOWNLOADING_POLL_LANE,
  SPEECH_MODEL_STALE_ERROR_POLL_LANE,
  WORKTREE_SETUP_INITIAL_ERROR_POLL_LANE,
  WORKTREE_SETUP_IN_FLIGHT_POLL_LANE,
  WORKTREE_SETUP_STALE_ERROR_POLL_LANE,
  assertExactHostMethodPollTableKeys,
  hostRpcSchedulingPolicy,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import type {
  ConditionPollLane,
  ErasedConditionPollPolicy,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import type {
  HostAvailableManifest,
  HostUpdateCheckResponseV11,
} from "@traycer/protocol/host/maintenance/index";
import { UPDATE_CHECK_CLI_RECOVERY_POLL_LANE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import { SIMULATOR_OPEN_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/simulator-open-response-timeout";
import { HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/host-service-register-response-timeout";
import { HOST_START_ADOPTION_ACK_WAIT_MS } from "@traycer-clients/shared/host-start-adoption/spawn-edge-bounds";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";

const typedProvidersClassifier = (
  data: ResponseOfMethod<HostRpcRegistry, "providers.list"> | undefined,
): ConditionPollLane | false =>
  data === undefined ? false : PROVIDERS_STEADY_POLL_LANE;

const typedToErasedPolicy: ErasedConditionPollPolicy<"providers.list"> = {
  kind: "condition",
  method: "providers.list",
  classify: typedProvidersClassifier,
  initialErrorLane: PROVIDERS_INITIAL_ERROR_POLL_LANE,
  staleDataErrorLane: PROVIDERS_STALE_ERROR_POLL_LANE,
  resetLaneIds: new Set([PROVIDERS_STEADY_POLL_LANE.id]),
};

function floorManifest(options: {
  latest: string;
  floorVersion: string;
  floorReason: string;
  yanked: boolean;
  floorSha256: string;
}): HostAvailableManifest {
  const { latest, floorVersion, floorReason, yanked, floorSha256 } = options;
  const entry = (version: string, refused: boolean) => ({
    version,
    releasedAt: "2026-09-06T00:00:00Z",
    releaseNotesUrl: "https://example.invalid/notes",
    yanked: refused ? yanked : false,
    deprecationReason: null,
    requiredCliVersion: refused ? "1.3.0" : null,
    platforms: {
      "darwin-arm64": {
        available: !refused,
        unavailableReason: refused ? floorReason : null,
        url: "https://example.invalid/host.tar.gz",
        sizeBytes: 100,
        sha256: refused ? floorSha256 : "a".repeat(64),
        signatureUrl: "https://example.invalid/host.tar.gz.minisig",
        signatureAlgorithm: "minisign" as const,
        publicKeyId: "key-1",
      },
    },
  });
  const versions = [entry(latest, latest === floorVersion)];
  if (floorVersion !== latest) {
    versions.push(entry(floorVersion, true));
  }
  return {
    schemaVersion: 1,
    generatedAt: "2026-09-06T00:00:00Z",
    latest,
    versions,
  };
}

function checkResponse(
  manifest: HostAvailableManifest,
  source: "stable-default" | "installed-rc",
): HostUpdateCheckResponseV11 {
  return {
    outcome: "ok",
    manifest,
    effectiveIncludePreReleases: source === "installed-rc",
    includePreReleasesSource: source,
  };
}

const EXPECTED_RETAINED_SKILL_CONFIGURATION_METHODS = [
  "environment.configuration.skills.list",
  "environment.configuration.skills.remove",
  "environment.configuration.skills.setPolicy",
  "environment.configuration.skills.setProviders",
].sort();

// @ts-expect-error The phantom method field must reject a policy under another key.
const wrongKeyPolicy: ErasedConditionPollPolicy<"agent.gui.listHarnesses"> =
  typedToErasedPolicy;

describe("host method poll policy table", () => {
  it("has no scheduling entries for retired team provider profile calls", () => {
    for (const method of [
      "environment.providers.list",
      "environment.providers.signOutProfile",
      "environment.providers.removeProfile",
      "environment.providers.renameProfile",
    ]) {
      expect(Object.hasOwn(HOST_METHOD_POLL_TABLE, method)).toBe(false);
    }
  });

  it("has exactly the client-routable host method keys", () => {
    expect(() =>
      assertExactHostMethodPollTableKeys(HOST_METHOD_POLL_TABLE),
    ).not.toThrow();
    expect(Object.keys(HOST_METHOD_POLL_TABLE).sort()).toEqual(
      Object.keys(HOST_UNARY_RPC_ROUTES).sort(),
    );
  });

  it("keeps the typed classifier assignable to erased storage without casts", () => {
    expect(typedToErasedPolicy.method).toBe("providers.list");
    expect(typedToErasedPolicy.classify(undefined)).toBe(false);
    expect(wrongKeyPolicy.method).toBe("providers.list");
  });

  it("declares scheduling posture and a join timeout for every client-routable method", () => {
    for (const entry of Object.values(HOST_METHOD_POLL_TABLE)) {
      expect(
        entry.mode === "latest" ||
          entry.mode === "fifo" ||
          entry.mode === "join" ||
          entry.mode === "newest" ||
          typeof entry.mode === "function",
      ).toBe(true);
      expect(
        entry.joinResponseTimeoutMs === null || entry.joinResponseTimeoutMs > 0,
      ).toBe(true);
    }
  });

  it("omits exactly the protocol-retained skill configuration methods from app policy and polling", () => {
    const retained: readonly string[] = [
      ...RETAINED_SKILL_CONFIGURATION_METHODS,
    ].sort();
    expect(retained).toEqual(EXPECTED_RETAINED_SKILL_CONFIGURATION_METHODS);
    expect(
      Object.keys(hostRpcRegistry)
        .filter((method) => retained.includes(method))
        .sort(),
    ).toEqual(retained);
    expect(
      Object.keys(HOST_METHOD_POLL_TABLE).filter((method) =>
        retained.includes(method),
      ),
    ).toEqual([]);

    const queryClient = new QueryClient();
    const coordinator = new ConditionPollEpisodeCoordinator(queryClient);
    try {
      for (const method of retained) {
        expect(coordinator.pollOptionsFor(method, true)).toEqual({});
      }
    } finally {
      coordinator.dispose();
      queryClient.clear();
    }
  });

  it("keeps usage summary above the host and server response budgets", () => {
    expect(USAGE_SUMMARY_RESPONSE_TIMEOUT_MS).toBe(90_000);
    expect(USAGE_SUMMARY_RESPONSE_TIMEOUT_MS).toBeGreaterThan(75_000);
    expect(HOST_METHOD_POLL_TABLE["host.usage.summary"]).toMatchObject({
      joinResponseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    });
    expect(
      hostRpcSchedulingPolicy.joinResponseTimeoutMs("host.usage.summary"),
    ).toBe(USAGE_SUMMARY_RESPONSE_TIMEOUT_MS);
    expect(HOST_METHOD_POLL_TABLE["host.status"].joinResponseTimeoutMs).toBe(
      null,
    );
  });

  it("lets a catalog read outlast the host's longest probe bound", () => {
    expect(CATALOG_LIST_RESPONSE_TIMEOUT_MS).toBe(210_000);
    expect(CATALOG_LIST_RESPONSE_TIMEOUT_MS).toBeGreaterThan(
      CATALOG_PROBE_TIMEOUT_MAX_SECONDS * 1_000,
    );
    for (const method of [
      "agent.gui.listModels",
      "agent.gui.listCommands",
    ] as const) {
      expect(HOST_METHOD_POLL_TABLE[method]).toMatchObject({
        joinResponseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
      });
      expect(hostRpcSchedulingPolicy.joinResponseTimeoutMs(method)).toBe(
        CATALOG_LIST_RESPONSE_TIMEOUT_MS,
      );
    }
  });

  it("keeps ambiguous verbs on their declared side of the command/read boundary", () => {
    expect(HOST_METHOD_POLL_TABLE["workspace.prepareFolders"].mode).toBe(
      "fifo",
    );
    expect(HOST_METHOD_POLL_TABLE["speech.ensureModel"].mode).toBe("fifo");
    expect(
      HOST_METHOD_POLL_TABLE["workspace.resolvePathsByRepoIdentifiers"].mode,
    ).toBe("latest");
    expect(HOST_METHOD_POLL_TABLE["providers.touchLogin"].mode).toBe("fifo");
    expect(HOST_METHOD_POLL_TABLE["providers.setProfileEnabled"]).toMatchObject(
      { mode: "fifo", poll: null },
    );
    expect(HOST_METHOD_POLL_TABLE["worktree.retrySetup"].mode).toBe("fifo");
  });

  it("declares both bound update dispatches as FIFO, unpolled one-shot commands", () => {
    // Same reason as `host.update.install`: they mutate the host's own
    // lifecycle, so two in flight must never collapse to "the latest".
    // Unpolled - progress is read from `host.status.updateOperation`, never
    // by re-asking the method what happened.
    expect(HOST_METHOD_POLL_TABLE["host.update.activate"]).toEqual({
      mode: "fifo",
      joinResponseTimeoutMs: null,
      poll: null,
    });
    expect(HOST_METHOD_POLL_TABLE["host.update.continue"]).toEqual({
      mode: "fifo",
      joinResponseTimeoutMs: null,
      poll: null,
    });
  });

  it("declares the two chat-sharing writes as independent fifo queues", () => {
    // fifo is per (method, params). These two methods never share a
    // coordinator queue; cross-surface ordering is the client-side
    // one-in-flight gate, not this table.
    expect(HOST_METHOD_POLL_TABLE["epic.setCloudChatVisibility"].mode).toBe(
      "fifo",
    );
    expect(HOST_METHOD_POLL_TABLE["epic.setChatSharingDefault"].mode).toBe(
      "fifo",
    );
    expect(
      hostRpcSchedulingPolicy.modeFor("epic.setCloudChatVisibility", {
        taskId: "task-1",
        chatId: "chat-1",
        visibility: "private",
      }),
    ).toBe("fifo");
    expect(
      hostRpcSchedulingPolicy.modeFor("epic.setChatSharingDefault", {
        taskId: "task-1",
        defaultVisibility: "private",
        applyToExisting: true,
      }),
    ).toBe("fifo");
  });

  it("schedules chat choice reads as latest and writes as fifo", () => {
    expect(
      HOST_METHOD_POLL_TABLE["epic.chatChoices"].mode({
        kind: "read",
        epicId: "epic-1",
      }),
    ).toBe("latest");
    expect(
      HOST_METHOD_POLL_TABLE["epic.chatChoices"].mode({
        kind: "save",
        epicId: "epic-1",
        mark: "mark-1",
        choices: [
          {
            chatId: "chat-1",
            place: { kind: "bot" },
          },
        ],
      }),
    ).toBe("fifo");
  });

  // fifo here is not the usual "it is a write, so serialize it". The
  // coordinator keys queues by [hostId, userId, method, params], so two
  // Delivers naming different subsets are already distinct jobs and `latest`
  // would leave them alone - but the common press names no subset at all, and
  // two of THOSE are byte-identical params on one queue. Under `latest` the
  // second would coalesce into the first and vanish, while releasing a hold
  // advances a DURABLE delivery cursor: the human is left looking at a list
  // that may or may not still be held, with no way to tell which.
  it("keeps deliverHeld on fifo, including the whole-chat press that names no ids", () => {
    expect(HOST_METHOD_POLL_TABLE["managedCommand.deliverHeld"].mode).toBe(
      "fifo",
    );
    expect(
      hostRpcSchedulingPolicy.modeFor("managedCommand.deliverHeld", {
        epicId: "epic-1",
        chatId: "chat-1",
        commandIds: null,
      }),
    ).toBe("fifo");
    // A mutation, and the held set a poll would watch for arrives unprompted
    // on `chat.subscribe` - so polling it would be a second, slower source of
    // truth for something already pushed.
    const neverPolled: null =
      HOST_METHOD_POLL_TABLE["managedCommand.deliverHeld"].poll;
    expect(neverPolled).toBeNull();
  });

  it("keeps ordinary provider listing latest but serializes forced auth refresh", () => {
    expect(
      hostRpcSchedulingPolicy.modeFor("providers.list", { native: null }),
    ).toBe("latest");
    expect(
      hostRpcSchedulingPolicy.modeFor("providers.list", {
        forceAuthRefresh: true,
        native: null,
      }),
    ).toBe("fifo");
  });

  it("joins provider login waits under the fixed sixteen-minute response budget", () => {
    expect(HOST_METHOD_POLL_TABLE["providers.awaitLogin"].mode).toBe("join");
    expect(
      hostRpcSchedulingPolicy.joinResponseTimeoutMs("providers.awaitLogin"),
    ).toBe(16 * 60 * 1_000);
  });

  it("re-reads a secret's rotation every three seconds and the mounted configuration reads every five, while Verify and every write are never polled", () => {
    expect(HOST_METHOD_POLL_TABLE["environment.secrets.rotation"]).toEqual({
      mode: "latest",
      joinResponseTimeoutMs: null,
      poll: { kind: "fixed", intervalMs: 3_000 },
    });
    for (const method of [
      "environment.secrets.list",
      "environment.secrets.versions",
      "environment.configuration.revision",
      "environment.configuration.items",
      "environment.plans.list",
    ] as const) {
      expect(HOST_METHOD_POLL_TABLE[method]).toEqual({
        mode: "latest",
        joinResponseTimeoutMs: null,
        poll: {
          kind: "fixed",
          intervalMs: 5_000,
          requiresWindowAttention: true,
        },
      });
    }
    for (const method of [
      "environment.secrets.verify",
      "environment.secrets.destroy",
      "environment.secrets.replaceValue",
      "environment.configuration.items.put",
      "environment.configuration.items.delete",
    ] as const) {
      const neverPolled: null = HOST_METHOD_POLL_TABLE[method].poll;
      expect(neverPolled).toBeNull();
    }
  });

  it("asks for selection export eligibility on the addressed peer without polling", () => {
    const method = "epic.index.canExportSelection";
    expect(HOST_UNARY_RPC_ROUTES[method]).toBe("addressed-peer");
    expect(HOST_METHOD_POLL_TABLE[method]).toEqual({
      mode: "latest",
      joinResponseTimeoutMs: null,
      poll: null,
    });
  });

  it("narrows null and fixed policies", () => {
    const neverPolled: null = HOST_METHOD_POLL_TABLE["host.identity.get"].poll;
    expect(neverPolled).toBeNull();

    const fixed = HOST_METHOD_POLL_TABLE["host.getRateLimitUsage"].poll;
    const intervalMs: number = fixed.intervalMs;
    expect(intervalMs).toBe(15 * 60 * 1_000);
  });

  describe("host.update.check recovery lanes", () => {
    const policy = HOST_METHOD_POLL_TABLE["host.update.check"].poll;

    it("polls only the CLI's absence: a floor-refused catalog row is not a lane here", () => {
      // The CLI-floor recheck used to be a lane in this table, keyed on the
      // response alone. Which floored row the Overview offers a remedy for is
      // its summary walk's answer - the matching stable and the later RCs on
      // the INSTALLED line - and the response carries no installed version,
      // so the classifier kept a 30 s cadence on floored rows no remedy named
      // (any row of an `installed-rc` catalog, another release line included).
      // The recheck belongs to the Overview now (`useHostOverviewUpdates`,
      // keyed on the remedy it renders). Restoring a floor arm here would
      // classify either response below to a lane and turn this pin RED.
      const flooredLatest = checkResponse(
        floorManifest({
          latest: "1.3.0",
          floorVersion: "1.3.0",
          floorReason:
            "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
          yanked: false,
          floorSha256: "",
        }),
        "stable-default",
      );
      expect(policy.classify(flooredLatest)).toBe(false);
      const flooredRcOnAnyLine = checkResponse(
        floorManifest({
          latest: "1.2.0",
          floorVersion: "1.4.0-rc.1",
          floorReason:
            "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
          yanked: false,
          floorSha256: "",
        }),
        "installed-rc",
      );
      expect(policy.classify(flooredRcOnAnyLine)).toBe(false);
    });

    it("preserves the existing cli-unavailable recovery lane", () => {
      // Removing the cli-unavailable arm would classify this response to
      // `false` and lose the one DATA-driven recovery poll this table still
      // owns for the method (its two error lanes are separate); this lane pin
      // must turn RED under that ablation.
      const response: HostUpdateCheckResponseV11 = {
        outcome: "cli-unavailable",
      };
      expect(policy.classify(response)).toBe(
        UPDATE_CHECK_CLI_RECOVERY_POLL_LANE,
      );
    });
  });

  // `host.status` used to be un-polled entirely. It is now opted in
  // (`poll: { kind: "fixed", intervalMs: 10_000 }`) for one caller: the
  // Overview's drain affordance, whose `liveBusySessionCount` must stay a LIVE
  // reading under the query's 30s `staleTime` — see `host-overview-rpc.ts` and
  // `liveBusySessionCount` in `my-hosts-model.ts`.
  it("polls host.status on a fixed 10s cadence, comfortably under its query's staleTime", () => {
    const policy = HOST_METHOD_POLL_TABLE["host.status"].poll;
    const intervalMs: number = policy.intervalMs;
    expect(intervalMs).toBe(10_000);
    // The interval must stay strictly under the 30s `staleTime` that demotes a
    // retained `liveBusySessionCount` to `null` — inverting the two would make
    // a healthy query flicker between live and unknown on every tick.
    expect(intervalMs).toBeLessThan(30_000);
  });

  it("polls a running move through environment.status", () => {
    const statusPolicy = HOST_METHOD_POLL_TABLE["environment.status"].poll;
    expect(
      statusPolicy.classify(
        environmentStatusFixture({
          move: {
            state: "running",
            attemptId: "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60",
            acceptanceId: "c3d4e5f6-0718-4a29-8b3c-4d5e6f708192",
            target: { kind: "personal" },
          },
        }),
      ),
    ).toEqual({
      id: "environment.status.move-running",
      initialDelayMs: 500,
      maxDelayMs: 2_000,
    });
  });

  // `host.getInstallationInfo` used to have no cadence at all. It is now
  // opted in for one caller: the Overview derives the two record-derived
  // parks (`legacy-update-facts.ts`) from the install/staged records beside
  // the live `host.status` read, and those records change UNDER a mounted
  // page — a detached `traycer host update` commits or parks, Desktop's
  // launch converge swaps bytes — so a read that only goes stale on its own
  // never observes them.
  it("polls host.getInstallationInfo on a fixed 10s cadence, matching host.status", () => {
    const policy = HOST_METHOD_POLL_TABLE["host.getInstallationInfo"].poll;
    const intervalMs: number = policy.intervalMs;
    expect(intervalMs).toBe(10_000);
  });

  it("consumes condition cache data as unknown", () => {
    const data: unknown = {
      providers: [
        {
          enabled: true,
          authPending: true,
          availabilityPending: false,
          candidates: [],
          profiles: [],
        },
      ],
    };
    const policy = HOST_METHOD_POLL_TABLE["providers.list"].poll;
    expect(policy.classify(data)).toBe(PROVIDERS_PENDING_POLL_LANE);
  });

  it("polls a second managed line through download and scheduled retry", () => {
    const policy = HOST_METHOD_POLL_TABLE["providers.list"].poll;
    expect(
      policy.classify({
        providers: [
          opencodeProviderRow(
            { status: "downloading", percent: null },
            { enabled: false },
          ),
        ],
      }),
    ).toBe(PROVIDERS_INSTALLING_POLL_LANE);
    expect(
      policy.classify({
        providers: [
          opencodeProviderRow(
            {
              status: "error",
              reason: "network",
              message: "offline",
              retryAtMs: Date.now() + 1000,
            },
            {},
          ),
        ],
      }),
    ).toBe(PROVIDERS_RETRY_SCHEDULED_POLL_LANE);
  });
  it("orders providers lanes installing, pending, retry, limited, then steady", () => {
    const policy = HOST_METHOD_POLL_TABLE["providers.list"].poll;

    expect(policy.classify(undefined)).toBe(false);
    // Ahead of the probe lane, and the fixture proves the ordering rather than
    // the arm: both conditions hold at once here, which is the ordinary first
    // boot (shell probe running, packs converging). Classified as `pending` a
    // download's progress would decay to a 30-second refresh.
    expect(
      policy.classify({
        providers: [
          {
            enabled: true,
            authPending: true,
            availabilityPending: false,
            candidates: [],
            profiles: [],
            managedInstallState: { status: "downloading", percent: 40 },
          },
        ],
      }),
    ).toBe(PROVIDERS_INSTALLING_POLL_LANE);
    // ...and it is the DOWNLOADING arm specifically, not "a managed pack
    // exists". A settled pack must fall straight through to steady, or every
    // host with a registry would poll `providers.list` every 5s forever.
    expect(
      policy.classify({
        providers: [
          {
            enabled: true,
            authPending: false,
            availabilityPending: false,
            candidates: [],
            profiles: [],
            managedInstallState: { status: "installed" },
          },
        ],
      }),
    ).toBe(PROVIDERS_STEADY_POLL_LANE);
    expect(
      policy.classify({
        providers: [
          {
            enabled: true,
            authPending: true,
            availabilityPending: false,
            candidates: [],
            profiles: [{ rateLimitStatus: "near_limit" }],
          },
        ],
      }),
    ).toBe(PROVIDERS_PENDING_POLL_LANE);
    expect(
      policy.classify({
        providers: [
          {
            enabled: false,
            authPending: false,
            availabilityPending: false,
            candidates: [],
            profiles: [{ rateLimitStatus: "hard_limit" }],
          },
        ],
      }),
    ).toBe(PROVIDERS_LIMITED_POLL_LANE);
    expect(policy.classify({ providers: [] })).toBe(PROVIDERS_STEADY_POLL_LANE);
  });

  // Integration seam: non-blocking installPackVersion leaves only the
  // user-lane version row as downloading while the automatic slot stays
  // settled. Classifying that as steady freezes the progress bar at 15 min.
  it("selects the installing lane when only a user-lane version row is downloading", () => {
    const policy = HOST_METHOD_POLL_TABLE["providers.list"].poll;
    expect(
      policy.classify({
        providers: [
          {
            enabled: true,
            authPending: false,
            availabilityPending: false,
            candidates: [],
            profiles: [],
            // Automatic lane settled — the case the old classifier missed.
            managedInstallState: { status: "installed", version: "1.0.0" },
            managedVersions: {
              autoDownload: true,
              pinnedVersion: null,
              updateAvailable: null,
              sharedWithProviders: [],
              totalSizeBytes: 0,
              available: [
                {
                  version: "1.2.0",
                  sizeBytes: 40_000_000,
                  certification: "eligible",
                  recommended: false,
                  current: false,
                  // Sibling-owned transfer: percent null still needs the fast
                  // lane so completion is noticed promptly.
                  installState: { status: "downloading", percent: null },
                },
              ],
            },
          },
        ],
      }),
    ).toBe(PROVIDERS_INSTALLING_POLL_LANE);
  });

  it("selects the installing lane for a determinate user-lane download too", () => {
    const policy = HOST_METHOD_POLL_TABLE["providers.list"].poll;
    expect(
      policy.classify({
        providers: [
          {
            enabled: true,
            authPending: false,
            availabilityPending: false,
            candidates: [],
            profiles: [],
            managedInstallState: { status: "absent" },
            managedVersions: {
              autoDownload: false,
              pinnedVersion: null,
              updateAvailable: { version: "1.3.0" },
              sharedWithProviders: [],
              totalSizeBytes: null,
              available: [
                {
                  version: "1.3.0",
                  sizeBytes: 10_000_000,
                  certification: "eligible",
                  recommended: true,
                  current: false,
                  installState: { status: "downloading", percent: 42 },
                },
              ],
            },
          },
        ],
      }),
    ).toBe(PROVIDERS_INSTALLING_POLL_LANE);
  });

  // Not cosmetic, and the reason it is asserted as a bound rather than as two
  // magic numbers: `providers.list` is the ONLY source of managed-install
  // progress, and the host reports `downloading` at a full fraction for the
  // whole extract-and-verify phase. At the pending lane's 30s ceiling - let
  // alone steady's 15 minutes - a finished-looking bar sits frozen on screen
  // for exactly the stretch where a user concludes the install is hung.
  it("keeps the installing lane fast enough to animate a progress bar", () => {
    expect(PROVIDERS_INSTALLING_POLL_LANE.maxDelayMs).toBeLessThanOrEqual(
      5 * 1_000,
    );
    expect(PROVIDERS_INSTALLING_POLL_LANE.maxDelayMs).toBeLessThan(
      PROVIDERS_PENDING_POLL_LANE.maxDelayMs,
    );
  });

  // Before this lane an `error` cell fell straight to `providers.steady`,
  // so a wifi blip the host recovered from in a minute left "Setup failed" on
  // screen for up to fifteen - and post-cutover that is a user who cannot run
  // the turn that would have refreshed the list.
  describe("the providers retry-scheduled lane", () => {
    const NOW_MS = 1_800_000_000_000;

    afterEach(() => {
      vi.useRealTimers();
    });

    const classifyAt = (
      nowMs: number,
      retryAtMs: number | null,
    ): ConditionPollLane | false => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      return HOST_METHOD_POLL_TABLE["providers.list"].poll.classify({
        providers: [
          {
            enabled: true,
            authPending: false,
            availabilityPending: false,
            candidates: [],
            profiles: [],
            managedInstallState: {
              status: "error",
              reason: "network",
              retryAtMs,
            },
          },
        ],
      });
    };

    it("watches a failure whose retry is still ahead", () => {
      expect(classifyAt(NOW_MS, NOW_MS + 45_000)).toBe(
        PROVIDERS_RETRY_SCHEDULED_POLL_LANE,
      );
    });

    // The half that a bare `retryAtMs > now` check would get wrong. Nothing on
    // the host fires AT `retryAtMs` - it is a backoff memo, and the attempt
    // rides on the next kick - so the transition lands after eligibility, not
    // at it. Dropping to steady the instant the deadline passes would miss
    // exactly the window the lane was added for.
    it("keeps watching through the grace window after eligibility arrives", () => {
      expect(
        classifyAt(
          NOW_MS,
          NOW_MS - PROVIDERS_RETRY_OBSERVATION_GRACE_MS + 1_000,
        ),
      ).toBe(PROVIDERS_RETRY_SCHEDULED_POLL_LANE);
    });

    // ...and the bound is real. A cell whose retry came due long ago is not
    // about to heal; it is waiting for a kick nobody scheduled, and the kick's
    // own arrival refreshes the list anyway.
    it("stops watching once the grace window closes", () => {
      expect(
        classifyAt(NOW_MS, NOW_MS - PROVIDERS_RETRY_OBSERVATION_GRACE_MS),
      ).toBe(PROVIDERS_STEADY_POLL_LANE);
    });

    // `unrepairable` and the deliberately un-memoed failures report
    // `retryAtMs: null`. Watching them would poll forever for a transition the
    // host has already said will never come.
    it("leaves a terminal failure on the steady lane", () => {
      expect(classifyAt(NOW_MS, null)).toBe(PROVIDERS_STEADY_POLL_LANE);
    });

    it("yields to a download in flight and to an unsettled probe", () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW_MS);
      const failing = {
        enabled: true,
        authPending: false,
        availabilityPending: false,
        candidates: [],
        profiles: [],
        managedInstallState: {
          status: "error",
          reason: "network",
          retryAtMs: NOW_MS + 45_000,
        },
      };
      const policy = HOST_METHOD_POLL_TABLE["providers.list"].poll;
      expect(
        policy.classify({
          providers: [
            failing,
            {
              enabled: true,
              authPending: false,
              availabilityPending: false,
              candidates: [],
              profiles: [],
              managedInstallState: { status: "downloading", percent: 12 },
            },
          ],
        }),
      ).toBe(PROVIDERS_INSTALLING_POLL_LANE);
      expect(
        policy.classify({
          providers: [
            failing,
            {
              enabled: true,
              authPending: true,
              availabilityPending: false,
              candidates: [],
              profiles: [],
            },
          ],
        }),
      ).toBe(PROVIDERS_PENDING_POLL_LANE);
      // ...but it outranks the rate-limit lane, which starts at the ceiling
      // this one only decays to.
      expect(
        policy.classify({
          providers: [
            failing,
            {
              enabled: true,
              authPending: false,
              availabilityPending: false,
              candidates: [],
              profiles: [{ rateLimitStatus: "near_limit" }],
            },
          ],
        }),
      ).toBe(PROVIDERS_RETRY_SCHEDULED_POLL_LANE);
    });

    // The whole point of the lane, stated as a bound rather than as the two
    // numbers: it has to be faster than the lane it replaces, or it is a new
    // id doing nothing.
    it("is faster than the steady lane it takes the cell off", () => {
      expect(PROVIDERS_RETRY_SCHEDULED_POLL_LANE.maxDelayMs).toBeLessThan(
        PROVIDERS_STEADY_POLL_LANE.initialDelayMs,
      );
      expect(PROVIDERS_RETRY_SCHEDULED_POLL_LANE.initialDelayMs).toBeLessThan(
        PROVIDERS_RETRY_OBSERVATION_GRACE_MS,
      );
    });
  });

  it("keeps condition error counters independent from their data lanes", () => {
    const policies = [
      {
        policy: HOST_METHOD_POLL_TABLE["agent.gui.listHarnesses"].poll,
        dataLane: HARNESS_PENDING_POLL_LANE,
        initialErrorLane: HARNESS_INITIAL_ERROR_POLL_LANE,
        staleErrorLane: HARNESS_STALE_ERROR_POLL_LANE,
      },
      {
        policy:
          HOST_METHOD_POLL_TABLE[
            "agent.selectionGuide.getGlobalOnboardingDraft"
          ].poll,
        dataLane: ONBOARDING_DRAFT_PROVIDERS_UNSETTLED_POLL_LANE,
        initialErrorLane: ONBOARDING_DRAFT_INITIAL_ERROR_POLL_LANE,
        staleErrorLane: ONBOARDING_DRAFT_STALE_ERROR_POLL_LANE,
      },
      {
        policy: HOST_METHOD_POLL_TABLE["speech.getModelStatus"].poll,
        dataLane: SPEECH_MODEL_DOWNLOADING_POLL_LANE,
        initialErrorLane: SPEECH_MODEL_INITIAL_ERROR_POLL_LANE,
        staleErrorLane: SPEECH_MODEL_STALE_ERROR_POLL_LANE,
      },
      {
        policy: HOST_METHOD_POLL_TABLE["worktree.getBinding"].poll,
        dataLane: WORKTREE_SETUP_IN_FLIGHT_POLL_LANE,
        initialErrorLane: WORKTREE_SETUP_INITIAL_ERROR_POLL_LANE,
        staleErrorLane: WORKTREE_SETUP_STALE_ERROR_POLL_LANE,
      },
      {
        policy: HOST_METHOD_POLL_TABLE["git.listChangedFiles"].poll,
        dataLane: GIT_DIRTY_SUBMODULE_POLL_LANE,
        initialErrorLane: GIT_INITIAL_ERROR_POLL_LANE,
        staleErrorLane: GIT_STALE_ERROR_POLL_LANE,
      },
      {
        policy: HOST_METHOD_POLL_TABLE["providers.list"].poll,
        dataLane: PROVIDERS_PENDING_POLL_LANE,
        initialErrorLane: PROVIDERS_INITIAL_ERROR_POLL_LANE,
        staleErrorLane: PROVIDERS_STALE_ERROR_POLL_LANE,
      },
    ];

    for (const entry of policies) {
      expect(entry.policy.initialErrorLane).toBe(entry.initialErrorLane);
      expect(entry.policy.staleDataErrorLane).toBe(entry.staleErrorLane);
      expect(entry.initialErrorLane.id).not.toBe(entry.dataLane.id);
      expect(entry.staleErrorLane.id).not.toBe(entry.dataLane.id);
      expect(entry.initialErrorLane.id).not.toBe(entry.staleErrorLane.id);
      expect(entry.initialErrorLane.initialDelayMs).toBe(
        entry.dataLane.initialDelayMs,
      );
      expect(entry.initialErrorLane.maxDelayMs).toBe(entry.dataLane.maxDelayMs);
      expect(entry.staleErrorLane.initialDelayMs).toBe(
        entry.dataLane.initialDelayMs,
      );
      expect(entry.staleErrorLane.maxDelayMs).toBe(entry.dataLane.maxDelayMs);
    }
  });

  it("orders harness lanes pending, unavailable, then all-available", () => {
    const policy = HOST_METHOD_POLL_TABLE["agent.gui.listHarnesses"].poll;

    expect(policy.classify(undefined)).toBe(false);
    expect(
      policy.classify({
        harnesses: [
          { availabilityPending: true, available: false },
          { availabilityPending: false, available: false },
        ],
      }),
    ).toBe(HARNESS_PENDING_POLL_LANE);
    expect(
      policy.classify({
        harnesses: [{ availabilityPending: false, available: false }],
      }),
    ).toBe(HARNESS_UNAVAILABLE_POLL_LANE);
    expect(
      policy.classify({
        harnesses: [{ availabilityPending: false, available: true }],
      }),
    ).toBe(HARNESS_ALL_AVAILABLE_POLL_LANE);
  });

  it("polls onboarding drafts only while providers are unsettled and content is absent", () => {
    const policy =
      HOST_METHOD_POLL_TABLE["agent.selectionGuide.getGlobalOnboardingDraft"]
        .poll;

    expect(policy.classify({ content: null, providersSettled: false })).toBe(
      ONBOARDING_DRAFT_PROVIDERS_UNSETTLED_POLL_LANE,
    );
    expect(policy.classify({ content: null, providersSettled: true })).toBe(
      false,
    );
    expect(policy.classify({ content: "draft", providersSettled: false })).toBe(
      false,
    );
  });

  it("polls speech model status only while downloading", () => {
    const policy = HOST_METHOD_POLL_TABLE["speech.getModelStatus"].poll;

    expect(policy.classify({ downloadState: "downloading" })).toBe(
      SPEECH_MODEL_DOWNLOADING_POLL_LANE,
    );
    expect(policy.classify({ downloadState: "ready" })).toBe(false);
  });

  it("polls worktree bindings while any entry is pending or running", () => {
    const policy = HOST_METHOD_POLL_TABLE["worktree.getBinding"].poll;

    expect(
      policy.classify({
        binding: { entries: [{ mode: "worktree", setupState: "pending" }] },
      }),
    ).toBe(WORKTREE_SETUP_IN_FLIGHT_POLL_LANE);
    expect(
      policy.classify({
        binding: { entries: [{ mode: "worktree", setupState: "running" }] },
      }),
    ).toBe(WORKTREE_SETUP_IN_FLIGHT_POLL_LANE);
    expect(
      policy.classify({
        binding: { entries: [{ mode: "worktree", setupState: "ready" }] },
      }),
    ).toBe(false);
    expect(
      policy.classify({
        binding: { entries: [{ mode: "directory", setupState: "pending" }] },
      }),
    ).toBe(false);
    expect(policy.classify({ binding: null })).toBe(false);
  });

  it("polls dirty git submodule snapshots and stops when clean", () => {
    const policy = HOST_METHOD_POLL_TABLE["git.listChangedFiles"].poll;

    expect(
      policy.classify({
        submodules: [{ availability: { state: "unavailable" }, files: [] }],
      }),
    ).toBe(GIT_DIRTY_SUBMODULE_POLL_LANE);
    expect(
      policy.classify({
        submodules: [{ availability: { state: "ok" }, files: [{}] }],
      }),
    ).toBe(GIT_DIRTY_SUBMODULE_POLL_LANE);
    expect(policy.classify({ submodules: [] })).toBe(false);
  });

  it.each([
    "epic.listHtmlArtifactVersions",
    "epic.listFileArtifactVersions",
  ] as const)(
    "asks %s again each minute only while no listed version holds what the artifact holds now",
    (method) => {
      const policy = HOST_METHOD_POLL_TABLE[method].poll;
      const everyMinute = { initialDelayMs: 60_000, maxDelayMs: 60_000 };

      expect(policy.classify({ currentVersionNumber: null })).toMatchObject(
        everyMinute,
      );
      expect(policy.classify({ currentVersionNumber: 4 })).toBe(false);
      expect(policy.classify(undefined)).toBe(false);
      expect(policy.initialErrorLane).toMatchObject(everyMinute);
      expect(policy.staleDataErrorLane).toMatchObject(everyMinute);
    },
  );

  it("keeps notification indicator polling terminal until a future classifier is declared", () => {
    const policy =
      HOST_METHOD_POLL_TABLE["host.notifications.indicatorState"].poll;

    expect(policy.classify(undefined)).toBe(false);
    expect(policy.initialErrorLane).toBe(
      NOTIFICATION_INDICATOR_ERROR_POLL_LANE,
    );
    expect(policy.staleDataErrorLane).toBe(
      NOTIFICATION_INDICATOR_ERROR_POLL_LANE,
    );
  });
});

// The defect that mattered: without reading `definitive` first, a
// permanently halted publication reports `published: false` - byte for byte
// what a chat mid-first-sweep reports - so the client re-asks every 30s
// forever while telling the user to wait. See chat-publication-definitive.ts
// and epic.chatPublicationState's own doc for the wire contract this
// classifier depends on.
describe("epic.chatPublicationState poll lane terminates on `definitive`", () => {
  const policy = HOST_METHOD_POLL_TABLE["epic.chatPublicationState"].poll;

  it("polls while unpublished or the boundary is uncovered, with definitive: null", () => {
    expect(
      policy.classify({
        published: false,
        boundaryCovered: null,
        definitive: null,
      }),
    ).toBe(CHAT_PUBLICATION_WAIT_POLL_LANE);
    expect(
      policy.classify({
        published: true,
        boundaryCovered: false,
        definitive: null,
      }),
    ).toBe(CHAT_PUBLICATION_WAIT_POLL_LANE);
  });

  it("stops polling once `definitive` names a reason, for every reason including one this build does not recognise", () => {
    // Same base fixture (published: false) that would otherwise poll forever
    // - only `definitive` varies across the four cases, isolating it as the
    // cause of the lane dropping rather than some other field.
    for (const definitive of [
      "chat-deleted",
      "lineage-superseded",
      "backup-halted",
      "a-reason-this-build-does-not-know",
    ]) {
      expect(
        policy.classify({
          published: false,
          boundaryCovered: null,
          definitive,
        }),
      ).toBe(false);
    }
  });

  it("does NOT stop polling when `definitive` is merely absent - a pre-field host", () => {
    // A host built before `definitive` negotiates the same method version,
    // so its response takes the un-parsed same-version path and the field
    // genuinely arrives missing at runtime. Reading that absence as
    // terminal would mark every older host permanently halted - the same
    // hang inverted. This is the same fixture as the polling case above
    // with the key omitted entirely rather than set to null.
    expect(policy.classify({ published: false, boundaryCovered: null })).toBe(
      CHAT_PUBLICATION_WAIT_POLL_LANE,
    );
    expect(policy.classify({ published: true, boundaryCovered: false })).toBe(
      CHAT_PUBLICATION_WAIT_POLL_LANE,
    );
  });

  it("stays terminal for an already-covered boundary regardless of a null definitive", () => {
    expect(
      policy.classify({
        published: true,
        boundaryCovered: true,
        definitive: null,
      }),
    ).toBe(false);
  });
});

const PUT_BLOB_PARAMS: RequestOfMethod<HostRpcRegistry, "drafts.putBlob"> = {
  sha256: "ab".repeat(32),
  bytesBase64: "AQID",
};

function buildHostClient(handlers: MockHandlerMap<HostRpcRegistry>): {
  readonly requester: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
} {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "budget-req",
    handlers,
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-budget",
    }),
  );
  return {
    requester: spine.createRequester(mockLocalHostEntry),
    messenger,
  };
}

it("starts the replacement index read after cancelling an unfinished remote read", async () => {
  type Reply = ResponseOfMethod<HostRpcRegistry, "epic.index.read">;
  const oldResponse = Promise.withResolvers<Reply>();
  const started = Promise.withResolvers<void>();
  const fresh: Reply = {
    authorityEpoch: "epoch-1",
    revision: { published: 1, edits: 0 },
    windows: [],
    ids: [],
    ancestors: [],
    reveal: null,
  };
  const read = vi
    .fn<() => Promise<Reply>>()
    .mockImplementationOnce(() => {
      started.resolve();
      return oldResponse.promise;
    })
    .mockResolvedValueOnce(fresh);
  const { requester } = buildHostClient({ "epic.index.read": read });
  const params: RequestOfMethod<HostRpcRegistry, "epic.index.read"> = {
    epicId: "epic-1",
    authorityEpoch: "epoch-1",
    windows: [],
    ids: ["artifact-1"],
  };
  const abort = new AbortController();
  const options = {
    idempotencyKey: null,
    responseTimeoutMs: null,
    requiredHostMethodVersion: null,
  };
  const abandoned = requester.requestWithOptions("epic.index.read", params, {
    ...options,
    signal: abort.signal,
  });
  const aborted = expect(abandoned).rejects.toBeDefined();
  try {
    await started.promise;
    abort.abort();
    await expect(
      requester.requestWithOptions("epic.index.read", params, {
        ...options,
        signal: undefined,
      }),
    ).resolves.toEqual(fresh);
    await aborted;
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    oldResponse.resolve(fresh);
  }
});

function buildPutBlobHostClient() {
  return buildHostClient({
    "drafts.putBlob": () => ({ ok: true as const }),
  });
}

const FEED_PAGE_PARAMS: RequestOfMethod<
  HostRpcRegistry,
  "host.communicationGraph.readPage"
> = {
  epicId: "epic-1",
  direction: "before",
  cursor: null,
  includeCursor: false,
  maxRows: 100,
  maxBytes: 4096,
};

const FEED_PAGE_ANSWER: ResponseOfMethod<
  HostRpcRegistry,
  "host.communicationGraph.readPage"
> = {
  taskId: "epic-1",
  events: [],
  next: null,
  resumeCursor: {
    ingestVersion: 0,
    eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
  },
  chats: [],
};

const EVENT_DETAILS_PARAMS: RequestOfMethod<
  HostRpcRegistry,
  "host.communicationGraph.readDetails"
> = {
  epicId: "epic-1",
  eventIds: ["018f2e34-1234-7abc-8def-000000000001"],
  maxBytes: 4096,
};

const EVENT_DETAILS_ANSWER: ResponseOfMethod<
  HostRpcRegistry,
  "host.communicationGraph.readDetails"
> = { entries: [], settledCount: 1 };

describe.each([
  {
    method: "host.communicationGraph.readPage",
    params: FEED_PAGE_PARAMS,
    answer: FEED_PAGE_ANSWER,
  },
  {
    method: "environment.communicationGraph.readPage",
    params: { ...FEED_PAGE_PARAMS, environmentId: "environment-1" },
    answer: FEED_PAGE_ANSWER,
  },
  {
    method: "host.communicationGraph.readDetails",
    params: EVENT_DETAILS_PARAMS,
    answer: EVENT_DETAILS_ANSWER,
  },
  {
    method: "environment.communicationGraph.readDetails",
    params: { ...EVENT_DETAILS_PARAMS, environmentId: "environment-1" },
    answer: EVENT_DETAILS_ANSWER,
  },
] as const)("$method declared budget", ({ method, params, answer }) => {
  it("reaches the messenger with its response timeout", async () => {
    const { requester, messenger } = buildHostClient({
      "host.communicationGraph.readPage": () => FEED_PAGE_ANSWER,
      "environment.communicationGraph.readPage": () => FEED_PAGE_ANSWER,
      "host.communicationGraph.readDetails": () => EVENT_DETAILS_ANSWER,
      "environment.communicationGraph.readDetails": () => EVENT_DETAILS_ANSWER,
    });
    const timeoutSpy = vi.spyOn(messenger, "requestWithResponseTimeout");

    await expect(
      requester.requestWithOptions(method, params, {
        idempotencyKey: null,
        responseTimeoutMs: COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion: null,
        signal: undefined,
      }),
    ).resolves.toEqual(answer);

    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    expect(timeoutSpy).toHaveBeenCalledWith(
      method,
      params,
      COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS,
      expect.anything(),
    );
    expect(messenger.calls).toHaveLength(1);
  });
});

describe.each([
  "host.communicationGraph.readPairPage",
  "environment.communicationGraph.readPairPage",
] as const)("%s poll policy", (method) => {
  it("reads the latest, and is never polled", () => {
    expect(HOST_METHOD_POLL_TABLE[method]).toEqual({
      mode: "latest",
      joinResponseTimeoutMs: null,
      poll: null,
    });
  });
});

describe("drafts.putBlob declared budget", () => {
  it("declares fifo, a four-minute join timeout, and no poll", () => {
    expect(HOST_METHOD_POLL_TABLE["drafts.putBlob"]).toEqual({
      mode: "fifo",
      joinResponseTimeoutMs: 240_000,
      poll: null,
    });
  });

  it("HostClient dispatches only the declared budget and refuses any other before the messenger", async () => {
    const declared = buildPutBlobHostClient();
    const declaredTimeoutSpy = vi.spyOn(
      declared.messenger,
      "requestWithResponseTimeout",
    );

    await expect(
      declared.requester.requestWithOptions("drafts.putBlob", PUT_BLOB_PARAMS, {
        idempotencyKey: PUT_BLOB_PARAMS.sha256,
        responseTimeoutMs: DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion: null,
        signal: undefined,
      }),
    ).resolves.toEqual({ ok: true });

    expect(declaredTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(declaredTimeoutSpy).toHaveBeenCalledWith(
      "drafts.putBlob",
      PUT_BLOB_PARAMS,
      DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS,
      expect.objectContaining({
        idempotencyKey: PUT_BLOB_PARAMS.sha256,
      }),
    );
    expect(declared.messenger.calls).toHaveLength(1);

    const refused = buildPutBlobHostClient();
    const refusedTimeoutSpy = vi.spyOn(
      refused.messenger,
      "requestWithResponseTimeout",
    );
    const refusedRequestSpy = vi.spyOn(refused.messenger, "request");

    await expect(
      refused.requester.requestWithOptions("drafts.putBlob", PUT_BLOB_PARAMS, {
        idempotencyKey: PUT_BLOB_PARAMS.sha256,
        responseTimeoutMs: 60_000,
        requiredHostMethodVersion: null,
        signal: undefined,
      }),
    ).rejects.toThrow("does not permit response timeout 60000");

    expect(refusedRequestSpy).not.toHaveBeenCalled();
    expect(refusedTimeoutSpy).not.toHaveBeenCalled();
    expect(refused.messenger.calls).toHaveLength(0);
  });
});

describe("agent.resolveMessagePeer poll policy", () => {
  const policy = HOST_METHOD_POLL_TABLE["agent.resolveMessagePeer"].poll;
  const peer = {
    epicId: "epic-2",
    agentId: "agent-2",
    hostId: "host-2",
    title: "Peer",
    surface: "gui",
  } as const;

  it("backs off from 2s to 5min while the peer is unresolved", () => {
    for (const pending of [undefined, { peer: null }]) {
      expect(policy.classify(pending)).toMatchObject({
        id: "a2a-peer-pending",
        initialDelayMs: 2_000,
        maxDelayMs: 5 * 60_000,
      });
    }
  });

  it("keeps backing off for a resolved peer whose title has not been generated yet", () => {
    expect(policy.classify({ peer: { ...peer, title: null } })).toMatchObject({
      id: "a2a-peer-pending",
      initialDelayMs: 2_000,
      maxDelayMs: 5 * 60_000,
    });
  });

  it("stops polling once a named peer resolves, so the other task can be reclaimed", () => {
    expect(policy.classify({ peer })).toBe(false);
  });
});

describe("simulator.open declared budget", () => {
  it("lets a cold open outlast the host's three-minute boot deadline", () => {
    // The host answers a boot that misses its deadline with an error of its
    // own; the client budget has to be the one that is NOT the first to give
    // up, or every long boot reads as a client-side failure while the host
    // goes on to boot the simulator.
    expect(SIMULATOR_OPEN_RESPONSE_TIMEOUT_MS).toBe(210_000);
    expect(HOST_METHOD_POLL_TABLE["simulator.open"]).toEqual({
      mode: "fifo",
      joinResponseTimeoutMs: SIMULATOR_OPEN_RESPONSE_TIMEOUT_MS,
      poll: null,
    });
    expect(
      hostRpcSchedulingPolicy.joinResponseTimeoutMs("simulator.open"),
    ).toBe(SIMULATOR_OPEN_RESPONSE_TIMEOUT_MS);
  });
});

describe("host.service.register declared budget", () => {
  it("outlasts the CLI's adoption wait and the host's runtime bound while leaving deregister on the transport default", () => {
    expect(HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS).toBe(
      HOST_START_ADOPTION_ACK_WAIT_MS + 20_000 + 30_000,
    );
    expect(HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS).toBe(126_000);
    expect(HOST_METHOD_POLL_TABLE["host.service.register"]).toEqual({
      mode: "fifo",
      joinResponseTimeoutMs: HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS,
      poll: null,
    });
    expect(
      hostRpcSchedulingPolicy.joinResponseTimeoutMs("host.service.register"),
    ).toBe(HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS);
    expect(
      HOST_METHOD_POLL_TABLE["host.service.deregister"].joinResponseTimeoutMs,
    ).toBeNull();
  });
});
