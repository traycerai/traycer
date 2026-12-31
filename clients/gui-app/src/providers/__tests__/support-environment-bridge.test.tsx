interface BridgeHarness {
  hostId: string;
  methods: Set<string>;
  client: HostClient<HostRpcRegistry> | null;
  /** How often the component that holds the host's reads was drawn. */
  readsDrawn: number;
}

const harness = vi.hoisted((): BridgeHarness => ({
  hostId: "host-env",
  methods: new Set<string>(),
  client: null,
  readsDrawn: 0,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => harness.hostId,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => {
    harness.readsDrawn += 1;
    return harness.client;
  },
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    harness.methods.has(method),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentReachDiagnosticsResponse } from "@traycer/protocol/host/environment-schemas";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  __resetSupportContextRegistryForTests,
  getSupportEnvironmentSection,
  knownField,
  setSupportEnvironmentSection,
} from "@/lib/support-context-registry";
import type { SupportEnvironmentSection } from "@/lib/support-environment-section";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  signInOwnEnvironment,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import { SupportEnvironmentBridge } from "@/providers/support-environment-bridge";

const HOST_ID = "host-env";
const TEAM_ENV_ID = "env-window-host";

const STALE_SECTION: SupportEnvironmentSection = {
  hostId: "some-earlier-host",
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

let authRuntime: OwnEnvironmentAuthRuntime;
let authnTransport: OwnEnvironmentTransport;

function renderBridge(client: HostClient<HostRpcRegistry>): QueryClient {
  harness.client = client;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <OwnEnvironmentAuthProvider binding={authRuntime.binding}>
      <QueryClientProvider client={queryClient}>
        <SupportEnvironmentBridge />
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>,
  );
  return queryClient;
}

beforeEach(async () => {
  harness.methods.clear();
  harness.client = null;
  authnTransport = installOwnEnvironmentTransport(() => undefined, {
    environments: [
      {
        environmentId: TEAM_ENV_ID,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: "Acme",
      },
    ],
  });
  authRuntime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(authRuntime);
});

afterEach(() => {
  cleanup();
  authnTransport.restore();
  authRuntime.dispose();
  __resetSupportContextRegistryForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("SupportEnvironmentBridge", () => {
  it("leaves the section unavailable when the host does not serve environment.status", async () => {
    // A section an earlier host left behind: the bridge must overwrite it,
    // not merely fail to add one.
    setSupportEnvironmentSection(knownField(STALE_SECTION));
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {},
    });

    renderBridge(client);

    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toEqual({
        status: "unavailable",
      });
    });
  });

  it("carries the host's reach denials and served task when it serves environment.reachDiagnostics", async () => {
    for (const method of [
      "environment.status",
      "environment.reachDiagnostics",
    ]) {
      harness.methods.add(method);
    }
    const reach: EnvironmentReachDiagnosticsResponse = {
      denials: [
        {
          denialId: "denial-1",
          at: 1_700_000_000_000,
          sourceHostRef: "host-ref-source",
          targetHostRef: "host-ref-target",
          taskRef: "task-ref-1",
          reason: "principal_mismatch",
          sourcePrincipal: "personal",
          targetPrincipal: "team",
          count: 2,
        },
      ],
      servedTask: { taskRef: "task-ref-1", otherHostPrincipals: ["team"] },
    };
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.status": () => environmentStatusFixture({}),
        "environment.reachDiagnostics": () => reach,
      },
    });

    renderBridge(client);

    await waitFor(() => {
      const field = getSupportEnvironmentSection();
      if (field.status !== "known") throw new Error("not known yet");
      expect(field.value.reachDenials).toHaveLength(1);
    });

    const field = getSupportEnvironmentSection();
    if (field.status !== "known") throw new Error("the section is not known");
    expect(field.value.reachDenials).toEqual(reach.denials);
    expect(field.value.servedTask).toEqual(reach.servedTask);
  });

  it("asks about the task that arrived without drawing the host's other reads", async () => {
    harness.methods.add("environment.status");
    harness.methods.add("environment.reachDiagnostics");
    const store = useEpicCanvasStore.getState();
    const first = store.openEpicTab("epic-a", "A");
    store.openEpicTab("epic-b", "B");
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.status": () => environmentStatusFixture({}),
        "environment.reachDiagnostics": ({ epicId }) => ({
          denials: [],
          servedTask: { taskRef: `ref-of-${epicId}`, otherHostPrincipals: [] },
        }),
      },
    });
    renderBridge(client);
    const servedTask = (taskRef: string) => ({
      status: "known",
      value: { servedTask: { taskRef } },
    });
    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toMatchObject(
        servedTask("ref-of-epic-b"),
      );
    });

    const before = harness.readsDrawn;
    act(() => useEpicCanvasStore.getState().setActiveTab(first));
    expect(harness.readsDrawn).toBe(before);

    await waitFor(() => {
      expect(getSupportEnvironmentSection()).toMatchObject(
        servedTask("ref-of-epic-a"),
      );
    });
  });
});
