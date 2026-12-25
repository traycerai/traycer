// What the bridge writes while the selected host answers, stops answering, goes
// away or is swapped for another. The sibling suite pins one happy path and the
// unsupported one; this one pins the states a report is actually opened in:
// `unavailable` until the SELECTED host has answered, `stale` on a failed read,
// never another host's section, and the reads it makes (and does not make) of a
// host that lacks them.
//
// The same three process-wide hooks are pinned here as there; the account
// policy's own hook is stood in so its answer, body included, is a value the
// test controls.
interface BridgeHarness {
  hostId: string | null;
  methods: Set<string>;
  client: HostClient<HostRpcRegistry> | null;
  policy: { readonly data: unknown } | null;
}

const harness = vi.hoisted((): BridgeHarness => ({
  hostId: "host-env",
  methods: new Set<string>(),
  client: null,
  policy: null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => harness.hostId,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => harness.client,
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    harness.methods.has(method),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

vi.mock("@/hooks/auto-mode/use-auto-policy-query", () => ({
  useAutoPolicyQuery: () => harness.policy ?? { data: undefined },
}));

import {
  advanceLegendListTime,
  installLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";
import type { QueryClient } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  buildEnvironmentClient as buildHostEnvironmentClient,
  environmentStatusFixture,
  type EnvironmentClientFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  __resetSupportContextRegistryForTests,
  getSupportEnvironmentSection,
  knownField,
  setSupportEnvironmentSection,
} from "@/lib/support-context-registry";
import type { SupportEnvironmentSection } from "@/lib/support-environment-section";
import { SupportEnvironmentBridge } from "@/providers/support-environment-bridge";

const EARLIER_HOST_SECTION: SupportEnvironmentSection = {
  hostId: "host-earlier",
  principal: "personal",
  reachability: "connected",
  bindingGeneration: null,
  desiredRevision: null,
  receivedRevision: null,
  appliedRevision: null,
  receiptAgeMs: null,
  items: [],
  setupAttempts: null,
  policy: null,
  rotations: null,
  reachDenials: null,
  servedTask: null,
};

const NEVER: Promise<never> = new Promise(() => undefined);

let queryClient: QueryClient;

const handlersByClient = new WeakMap<
  HostClient<HostRpcRegistry>,
  MockHandlerMap<HostRpcRegistry>
>();

function buildBridgeClient(options: {
  readonly hostId: string;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
}): EnvironmentClientFixture {
  const built = buildHostEnvironmentClient(options);
  handlersByClient.set(built.client, options.handlers);
  return built;
}

function mountBridge(client: HostClient<HostRpcRegistry>): {
  readonly rerender: () => void;
} {
  harness.client = client;
  const handlers = handlersByClient.get(client);
  if (handlers === undefined) {
    throw new Error("the support bridge client has no registered handlers");
  }
  const environment = mountTeamPage(personalPoolSource(), {
    "environment.list": () => ({
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user",
          ownerId: "user-me",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 1,
          providerHandle: null,
        },
        {
          environmentId: "env-team",
          ownerKind: "organization",
          ownerId: "team-a",
          roomId: "room-team",
          label: "Acme",
          effectiveRole: "owner",
          kind: "team",
          hostCount: 1,
          providerHandle: "acme",
        },
      ],
    }),
    ...handlers,
  });
  queryClient = environment.queryClient;
  const tree = (): ReactNode => (
    <environment.Wrapper>
      <SupportEnvironmentBridge />
    </environment.Wrapper>
  );
  const view = render(tree());
  return { rerender: () => view.rerender(tree()) };
}

function supportAll(): void {
  for (const method of ["environment.status", "environment.setup.attempts"]) {
    harness.methods.add(method);
  }
}

function knownSection(): SupportEnvironmentSection {
  const field = getSupportEnvironmentSection();
  if (field.status !== "known") {
    throw new Error(`the section is ${field.status}, not known`);
  }
  return field.value;
}

beforeEach(() => {
  harness.hostId = "host-env";
  harness.methods.clear();
  harness.client = null;
  harness.policy = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetTeamPageHarness();
  __resetSupportContextRegistryForTests();
});

describe("SupportEnvironmentBridge's states", () => {
  it("is unavailable, not the last host's section, until the selected host has answered", async () => {
    supportAll();
    setSupportEnvironmentSection(knownField(EARLIER_HOST_SECTION));
    const { client } = buildBridgeClient({
      hostId: "host-env",
      handlers: { "environment.status": () => NEVER },
    });

    mountBridge(client);

    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toEqual({ status: "unavailable" });
    });
  });

  it("is unavailable when the window has no host at all", async () => {
    harness.hostId = null;
    setSupportEnvironmentSection(knownField(EARLIER_HOST_SECTION));
    const { client } = buildBridgeClient({ hostId: "x", handlers: {} });

    mountBridge(client);

    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toEqual({ status: "unavailable" });
    });
  });

  it("keeps the last answer, labelled stale, when the host stops answering", async () => {
    supportAll();
    let fail = false;
    const { client } = buildBridgeClient({
      hostId: "host-env",
      handlers: {
        "environment.status": () => {
          if (fail) throw new Error("host went away");
          return environmentStatusFixture({ reachability: "connected" });
        },
        "environment.setup.attempts": () => ({ attempts: [] }),
      },
    });
    mountBridge(client);
    await waitFor(() => {
      expect(getSupportEnvironmentSection().status).toBe("known");
    });

    fail = true;
    await queryClient.invalidateQueries();

    await waitFor(() => {
      expect(getSupportEnvironmentSection().status).toBe("stale");
    });
    const field = getSupportEnvironmentSection();
    if (field.status !== "stale") throw new Error("not stale");
    expect(field.value.hostId).toBe("host-env");
    expect(field.value.reachability).toBe("connected");
  });

  it("never carries the previous host's section after the selection moves", async () => {
    supportAll();
    const first = buildBridgeClient({
      hostId: "host-a",
      handlers: {
        "environment.status": () =>
          environmentStatusFixture({ reachability: "connected" }),
        "environment.setup.attempts": () => ({ attempts: [] }),
      },
    });
    harness.hostId = "host-a";
    const view = mountBridge(first.client);
    await waitFor(() => {
      expect(knownSection().hostId).toBe("host-a");
    });

    const second = buildBridgeClient({
      hostId: "host-b",
      handlers: { "environment.status": () => NEVER },
    });
    harness.hostId = "host-b";
    harness.client = second.client;
    view.rerender();

    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toEqual({ status: "unavailable" });
    });
  });

  it("asks a host that lacks environment.status for nothing else", async () => {
    installLegendListTestClock();
    harness.methods.add("environment.setup.attempts");
    let attempts = 0;
    const { client } = buildBridgeClient({
      hostId: "host-env",
      handlers: {
        "environment.setup.attempts": () => {
          attempts += 1;
          return { attempts: [] };
        },
      },
    });

    mountBridge(client);

    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toEqual({ status: "unavailable" });
    });
    await advanceLegendListTime(100);
    expect(attempts).toBe(0);
  });

  it("carries the account policy's source and read state, never its body", async () => {
    supportAll();
    harness.methods.add("autoPolicy.get");
    harness.policy = {
      data: {
        body: "ZZ_POLICY_BODY never ship",
        updatedAt: "2026-10-01T00:00:00.000Z",
        source: "account",
        readState: "stale",
      },
    };
    const { client } = buildBridgeClient({
      hostId: "host-env",
      handlers: {
        "environment.status": () => environmentStatusFixture({}),
        "environment.setup.attempts": () => ({ attempts: [] }),
      },
    });

    mountBridge(client);

    await waitFor(() => {
      expect(knownSection().policy).toEqual({
        source: "account",
        readState: "stale",
        teamState: null,
        teamPolicyVersion: null,
      });
    });
    expect(JSON.stringify(knownSection())).not.toContain("ZZ_POLICY_BODY");
  });

  it.each([
    ["applied", "42", { state: "applied", policyVersion: "42" }],
    ["lapsed", "42", { state: "lapsed", policyVersion: "42" }],
    ["none", null, { state: "none", policyVersion: null }],
  ] as const)(
    "shows a team host's policy state %s and its version, and still never a body",
    async (teamState, teamPolicyVersion, team) => {
      supportAll();
      harness.methods.add("autoPolicy.get");
      harness.policy = {
        data: {
          body: "ZZ_ACCOUNT_BODY never ship",
          updatedAt: "2026-10-01T00:00:00.000Z",
          source: "account",
          readState: "fresh",
          team,
        },
      };
      const { client } = buildBridgeClient({
        hostId: "host-env",
        handlers: {
          "environment.status": () => environmentStatusFixture({}),
          "environment.setup.attempts": () => ({ attempts: [] }),
        },
      });

      mountBridge(client);

      await waitFor(() => {
        expect(knownSection().policy).toEqual({
          source: "account",
          readState: "fresh",
          teamState,
          teamPolicyVersion,
        });
      });
      expect(JSON.stringify(knownSection())).not.toContain("ZZ_ACCOUNT_BODY");
    },
  );

  it("reads a personal host (team: null) and a host older than 1.1 (no team key) the same: null and null", async () => {
    supportAll();
    harness.methods.add("autoPolicy.get");
    harness.policy = {
      data: {
        body: null,
        updatedAt: null,
        source: "account",
        readState: "fresh",
        team: null,
      },
    };
    const { client } = buildBridgeClient({
      hostId: "host-env",
      handlers: {
        "environment.status": () => environmentStatusFixture({}),
        "environment.setup.attempts": () => ({ attempts: [] }),
      },
    });

    mountBridge(client);

    await waitFor(() => {
      expect(knownSection().policy).toEqual({
        source: "account",
        readState: "fresh",
        teamState: null,
        teamPolicyVersion: null,
      });
    });
  });
});
