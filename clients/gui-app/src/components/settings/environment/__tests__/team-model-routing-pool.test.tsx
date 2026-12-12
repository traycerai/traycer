import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  configurationItem,
  mountTeamPageOnPoolBuild,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamHostBoundary,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { useContext } = await import("react");
  return {
    ...actual,
    useHostClient: () => {
      const binding = useContext(actual.HostRuntimeContext);
      return binding !== null && binding.hostId !== null
        ? binding.hostClient
        : requireTeamHostClient();
    },
    useHostBinding: () =>
      useContext(actual.HostRuntimeContext) ??
      requireTeamEnvironmentAuthnBinding(),
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (id: string | null) =>
    id === null ? null : requireTeamHostClient().createRequesterForHostId(id),
}));

beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});
afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSelectionAuthorityStore.getState().reset();
});

it("requires a fresh binding from the new answering peer before preview", async () => {
  const local = mockLocalHostEntry.hostId;
  const remote = mockRemoteHostEntry.hostId;
  recordNegotiatedHostManifest(local, {
    "environment.status": { major: 1, minor: 1 },
    "providers.fallbackPolicy.previewTierGroups": { major: 1, minor: 1 },
  });
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: local, kind: "local", teamOwned: false, route: "direct" },
      { hostId: remote, kind: "remote", teamOwned: false, route: "relay" },
    ],
    localHostId: local,
    savedPick: remote,
    readyComputers: [local, remote],
  });
  authority.connectComputer(remote);
  expect(await authority.activate(remote)).toEqual({ ok: true });
  const matched: EnvironmentHostBinding = {
    hostId: local,
    environment: {
      environmentId: "env-a",
      ownerKind: "organization",
      ownerId: "team-a",
      roomId: "room-a",
      label: "Acme",
    },
    explicit: true,
    enrolledByUserId: "user-me",
    canUnbind: false,
  };
  let bindingRead = (): Promise<EnvironmentHostBinding> =>
    Promise.resolve(matched);
  let generation = 1;
  const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
    "environment.configuration.items": () => ({
      items: [
        configurationItem({
          kind: "fallback_policy",
          key: "fallback",
          revision: 3,
          value: {
            document: {
              enabled: true,
              ladder: ["profile", "tier", "wait", "notify"],
              graceWindowSeconds: 15,
              maxWaitMinutes: 360,
              returnToPreferred: "prompt",
              tierGroups: [
                {
                  id: "fast",
                  candidates: [
                    {
                      harnessId: "claude",
                      modelFamily: "sonnet*",
                      reasoningEffort: null,
                    },
                  ],
                },
              ],
              defaultTierGroupId: "fast",
            },
          },
        }),
      ],
    }),
    "environment.host.list": () => ({
      hosts: [
        {
          hostId: local,
          hostLabel: "Mac",
          hostPlatform: "darwin",
          enrolledByUserId: "user-me",
          kind: "personal",
          boundAt: 1,
          reachable: true,
          lastReportedAt: 1,
          hasLocalRow: false,
          applied: [],
        },
      ],
    }),
    "environment.status": () =>
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        bindingGeneration: generation,
      }),
    "environment.binding.read": () => bindingRead(),
    "providers.fallbackPolicy.previewTierGroups": () => ({ candidates: [] }),
  });
  const directory = teamHostBoundary.directory;
  if (directory === null) throw new Error("Missing host directory");
  vi.spyOn(directory, "getLocalHostId").mockReturnValue(local);
  render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });
  expect(
    await screen.findByRole("button", { name: "Test a model" }),
  ).toBeTruthy();

  const oldRead = Promise.withResolvers<EnvironmentHostBinding>();
  let oldReads = 0;
  bindingRead = () => {
    oldReads += 1;
    return oldRead.promise;
  };
  generation = 2;
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      predicate: (query) => query.queryKey.includes("environment.status"),
    });
  });
  await waitFor(() => {
    expect(oldReads).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Test a model" })).toBeNull();
  });

  const newRead = Promise.withResolvers<EnvironmentHostBinding>();
  let newReads = 0;
  bindingRead = () => {
    newReads += 1;
    return newRead.promise;
  };
  const newKey = [
    "host",
    remote,
    "environment.binding.read",
    { hostId: local },
    "user-me",
  ];
  harness.queryClient.setQueryData(newKey, matched);
  act(() => {
    recordNegotiatedHostManifest(remote, {
      "environment.binding.read": { major: 1, minor: 0 },
    });
  });
  await waitFor(() => {
    expect(hostEnvironmentBindingQueryKey(local, "user-me")).toEqual(newKey);
    expect(newReads).toBeGreaterThan(0);
    expect(harness.queryClient.getQueryState(newKey)?.data).toEqual(matched);
    expect(harness.queryClient.getQueryState(newKey)?.fetchStatus).toBe(
      "fetching",
    );
  });
  await act(async () => {
    oldRead.resolve(matched);
    await oldRead.promise;
  });
  expect(screen.queryByRole("button", { name: "Test a model" })).toBeNull();
  await act(async () => {
    await harness.queryClient.cancelQueries({ queryKey: newKey, exact: true });
  });
  expect(harness.queryClient.getQueryState(newKey)?.data).toEqual(matched);
  expect(screen.queryByRole("button", { name: "Test a model" })).toBeNull();
  bindingRead = () => Promise.resolve(matched);
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      queryKey: newKey,
      exact: true,
    });
  });
  expect(
    await screen.findByRole("button", { name: "Test a model" }),
  ).toBeTruthy();
  await act(async () => {
    newRead.resolve({
      ...matched,
      environment: { ...matched.environment, environmentId: "env-b" },
    });
    await newRead.promise;
  });
  expect(screen.getByRole("button", { name: "Test a model" })).toBeTruthy();
});
