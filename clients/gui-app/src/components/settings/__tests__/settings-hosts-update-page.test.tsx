import { vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  authnAnswer,
  hostIdsOf,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import {
  clearAnsweredDesiredVersions,
  recordAnsweredDesiredVersion,
} from "@/hooks/environment/answered-desired-versions";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  registerSweepHarness,
  renderSection,
  sweepHarness,
} from "./settings-cloud-sweep-support";
import { sweepHostOptions } from "./settings-cloud-sweep-hosts";
import { STUDIO_ID } from "./settings-cloud-sweep-record";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => {
    const actual =
      await original<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { recordingRouting } = await import("./settings-cloud-sweep-record");
    return { ...actual, ...recordingRouting(actual) };
  },
);
vi.mock("@/hooks/host/use-host-stream-client-for", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-stream-client-for")>();
  const { recordingStreamBinding } =
    await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostStreamClientFor: recordingStreamBinding(
      actual.useHostStreamClientFor,
    ),
  };
});
vi.mock("@/hooks/host/use-host-queries", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-queries")>();
  const { recordingQueries } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQueries: recordingQueries(actual.useHostQueries),
    useHostQueriesWithResponseMap: recordingQueries(
      actual.useHostQueriesWithResponseMap,
    ),
  };
});
vi.mock("@/hooks/host/use-host-query", async (original) => {
  const actual = await original<typeof import("@/hooks/host/use-host-query")>();
  const { recordingRead } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQuery: recordingRead(actual.useHostQuery),
    useHostQueryWithResponseMap: recordingRead(
      actual.useHostQueryWithResponseMap,
    ),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

const PERSONAL_ENVIRONMENT_ID = "env-personal";
const BEHIND = "1.4.1";
/** Studio's live version in the harness, so Studio is the one host up to date. */
const LATEST = studioVersion();
const AWAKE = "sandbox-awake";
const RESTING = "sandbox-resting";
const AUTOMATION = "sandbox-automation";
const STOPPED = "sandbox-stopped";
const HOST_LIST_METHOD = "environment.host.list";

function studioVersion(): string {
  const studio = sweepHostOptions().hosts.find(
    (host) => host.hostId === STUDIO_ID,
  );
  const version = studio?.version ?? null;
  if (version === null) throw new Error("the harness has no Studio version");
  return version;
}

interface InventoryHost {
  readonly hostId: string;
  readonly hostName: string;
  readonly hostKind: "personal" | "sandbox";
  readonly online: boolean;
  readonly appVersion: string;
  readonly sandboxState: SandboxSummary["state"] | null;
  readonly automation: boolean;
}

const STUDIO: InventoryHost = {
  hostId: STUDIO_ID,
  hostName: "Studio",
  hostKind: "personal",
  online: true,
  appVersion: LATEST,
  sandboxState: null,
  automation: false,
};

const SANDBOXES: readonly InventoryHost[] = [
  {
    hostId: AWAKE,
    hostName: "awake-box",
    hostKind: "sandbox",
    online: true,
    appVersion: BEHIND,
    sandboxState: "awake",
    automation: false,
  },
  {
    hostId: RESTING,
    hostName: "resting-box",
    hostKind: "sandbox",
    online: false,
    appVersion: BEHIND,
    sandboxState: "suspended",
    automation: false,
  },
  {
    hostId: AUTOMATION,
    hostName: "auto-box",
    hostKind: "sandbox",
    online: true,
    appVersion: BEHIND,
    sandboxState: "awake",
    automation: true,
  },
  {
    hostId: STOPPED,
    hostName: "stopped-box",
    hostKind: "sandbox",
    online: false,
    appVersion: BEHIND,
    sandboxState: "stopped",
    automation: false,
  },
];

/** One host-list request held until the test lets it answer. */
interface HeldRead {
  /** Resolves once the request is out. */
  readonly sent: Promise<void>;
  /** Answers with the hosts as authn read them when the request was sent. */
  readonly release: () => void;
}

/**
 * authn's `GET /environments/:id/hosts?include=…inventory`: each host's
 * version, its stored desired version and its sandbox state. A held request
 * answers with what authn held when it was sent.
 */
class InventoryServer {
  readonly desired = new Map<string, string>();
  private readonly hosts: readonly InventoryHost[];
  private readonly holds: Array<{
    readonly sent: () => void;
    readonly released: Promise<void>;
  }> = [];

  constructor(hosts: readonly InventoryHost[]) {
    this.hosts = hosts;
  }

  holdNext(): HeldRead {
    const sent = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.holds.push({ sent: sent.resolve, released: released.promise });
    return { sent: sent.promise, release: released.resolve };
  }

  async answer(): Promise<EnvironmentTransportAnswer> {
    const snapshot = authnAnswer(200, { hosts: this.rows() });
    const held = this.holds.shift();
    if (held !== undefined) {
      held.sent();
      await held.released;
    }
    return snapshot;
  }

  private rows(): unknown[] {
    return this.hosts.map((host) => ({
      hostId: host.hostId,
      hostName: host.hostName,
      hostKind: host.hostKind,
      reportedAt: 1,
      online: host.online,
      purgePending: false,
      items: [],
      hasLocalRow: false,
      enrolledByUserId: "user-me",
      boundAt: 1,
      hostPlatform: "linux",
      appVersion: host.appVersion,
      desiredVersion: this.desired.get(host.hostId) ?? null,
      updatePolicy: "manual",
      updatesExternallyManaged: host.automation,
      sandboxState: host.sandboxState,
      overrideCount: 0,
      latestAvailableVersion: LATEST,
    }));
  }
}

function sandboxRows(hosts: readonly InventoryHost[]): SandboxSummary[] {
  return hosts.flatMap((host) =>
    host.sandboxState === null
      ? []
      : [
          sandboxSummaryFixture({
            id: `sbx-${host.hostId}`,
            hostId: host.hostId,
            displayName: host.hostName,
            state: host.sandboxState,
            kind: host.automation ? "automation" : "agent",
            environmentId: PERSONAL_ENVIRONMENT_ID,
          }),
        ],
  );
}

interface Venue {
  readonly harness: TeamPageHarness;
  readonly server: InventoryServer;
  /** `hostId:version` for each version-policy write, in order. */
  readonly policyWrites: string[];
  /** Sandbox ids written through the team sandbox route. */
  readonly teamRouteWrites: string[];
}

function serveHosts(hosts: readonly InventoryHost[]): Venue {
  const harness = sweepHarness();
  const server = new InventoryServer(hosts);
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/hosts`,
    () => server.answer(),
  );
  harness.auth.listSandboxes = () =>
    Promise.resolve({
      kind: "ok",
      response: { sandboxes: sandboxRows(hosts) },
    });
  const policyWrites: string[] = [];
  const teamRouteWrites: string[] = [];
  vi.spyOn(harness.auth, "updateHostVersionPolicy").mockImplementation(
    (hostId, input) => {
      const version = input.desiredVersion ?? null;
      if (version !== null) {
        server.desired.set(hostId, version);
        policyWrites.push(`${hostId}:${version}`);
      }
      return Promise.resolve({
        kind: "ok",
        result: { hostId, updatePolicy: "manual", desiredVersion: version },
      });
    },
  );
  vi.spyOn(harness.auth, "updateSandboxVersionPolicy").mockImplementation(
    (sandboxId) => {
      teamRouteWrites.push(sandboxId);
      return Promise.resolve({ kind: "unauthorized" });
    },
  );
  return { harness, server, policyWrites, teamRouteWrites };
}

function isHostList(queryKey: readonly unknown[]): boolean {
  return hostQueryKeys.matchesMethodOnAnyHost(queryKey, HOST_LIST_METHOD);
}

/** A host-list read sent now; resolves once its answer is in the cache. */
function readHostList(client: QueryClient): Promise<void> {
  return client.refetchQueries({
    predicate: (query) => isHostList(query.queryKey),
  });
}

/** Resolves when the Update N hosts batch's mutation has settled. */
function batchSettled(client: QueryClient): Promise<void> {
  return new Promise((resolve, reject) => {
    const unsubscribe = client.getMutationCache().subscribe((event) => {
      if (event.type !== "updated") return;
      if (
        event.mutation.options.mutationKey?.[1] !==
        "updateHostVersionPolicyBatch"
      )
        return;
      const { status } = event.mutation.state;
      if (status === "success") {
        unsubscribe();
        resolve();
      } else if (status === "error") {
        unsubscribe();
        reject(new Error("the batch failed"));
      }
    });
  });
}

function batchButton(): HTMLElement | null {
  return screen.queryByTestId("hosts-update-batch-button");
}

registerSweepHarness("phone");
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearAnsweredDesiredVersions();
});

describe("Update N hosts on the Hosts page", () => {
  it("counts and names the awake and suspended sandboxes, writes only their version policy, and stays gone once the answer lands", async () => {
    const { harness, server, policyWrites, teamRouteWrites } = serveHosts([
      STUDIO,
      ...SANDBOXES,
    ]);
    await renderSection("host");

    const button = batchButton();
    expect(button?.textContent).toContain("Update 2 hosts");
    act(() => {
      fireEvent.click(screen.getByTestId("hosts-update-batch-button"));
    });
    const dialog = screen.getByTestId("hosts-batch-update-dialog");
    expect(dialog.textContent).toContain(`Update 2 hosts to Traycer ${LATEST}`);
    expect(dialog.textContent).not.toContain("when they resume");
    const targets = within(dialog).getByTestId("hosts-batch-update-targets");
    const names = [...targets.querySelectorAll("li")].map(
      (item) => item.textContent,
    );
    expect(names).toEqual([
      `awake-boxTraycer ${BEHIND} · Awake`,
      `resting-boxTraycer ${BEHIND} · Suspended · updates when it resumes`,
    ]);

    // The host-list read the answer starts stays out while the page is checked.
    const afterAnswer = server.holdNext();
    const settled = batchSettled(harness.queryClient);
    act(() => {
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    });
    await act(() => settled);
    await afterAnswer.sent;
    expect(batchButton()).toBeNull();

    afterAnswer.release();
    await act(() => readHostList(harness.queryClient));
    expect(batchButton()).toBeNull();
    expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
      "1 updating · 1 when it resumes",
    );
    expect([...policyWrites].sort()).toEqual([
      `${AWAKE}:${LATEST}`,
      `${RESTING}:${LATEST}`,
    ]);
    expect(teamRouteWrites).toEqual([]);
    expect(hostIdsOf(harness, "host.update.install")).toEqual([]);
  });

  it("offers no batch button for a single host that can update", async () => {
    serveHosts([
      STUDIO,
      ...SANDBOXES.map((host) =>
        host.hostId === RESTING ? { ...host, appVersion: LATEST } : host,
      ),
    ]);
    await renderSection("host");
    expect(screen.getByTestId("hosts-add-host-button")).toBeTruthy();
    expect(batchButton()).toBeNull();
  });

  it("a host-list read sent before an update's answer does not bring the count back; one sent after it speaks", async () => {
    const { harness, server } = serveHosts([STUDIO, ...SANDBOXES]);
    await renderSection("host");
    expect(batchButton()?.textContent).toContain("Update 2 hosts");

    const early = server.holdNext();
    const earlyRead = readHostList(harness.queryClient);
    await early.sent;
    act(() => {
      recordAnsweredDesiredVersion(
        harness.queryClient,
        AWAKE,
        LATEST,
        () => true,
      );
    });
    expect(batchButton()).toBeNull();

    early.release();
    await act(() => earlyRead);
    expect(batchButton()).toBeNull();

    // authn never stored this answer, and a read sent after it says so.
    await act(() => readHostList(harness.queryClient));
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
  });
});
