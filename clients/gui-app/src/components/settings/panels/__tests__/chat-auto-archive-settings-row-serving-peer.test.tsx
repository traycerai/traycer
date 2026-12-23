// "Archive idle agents automatically" reads and saves through the peer that
// answers `chatAutoArchive.*`: the computer serving the app when it lists the
// pair, Traycer cloud otherwise, so it works with no computer. The REAL row,
// hooks and dispatch run; only the runtime binding is stood in.
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatAutoArchiveSettingsRow } from "@/components/settings/panels/chat-auto-archive-settings-row";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  COMPUTER_HOST_ID,
  POOL_HOST_ID,
  manifestOf,
  mountAccountWidePeers,
  resetAccountWidePeerFixture,
  type AccountWidePeers,
} from "./account-wide-peer-fixture";

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { useEffectiveHostId } =
    await import("@/hooks/host/use-effective-host-id");
  const fixture = await import("./account-wide-peer-binding");
  return {
    ...actual,
    getHostBindingSnapshot: fixture.runtimeBinding,
    useHostBinding: fixture.runtimeBinding,
    useHostClient: () =>
      fixture.requesterForEffectiveHost(useEffectiveHostId()),
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const fixture = await import("./account-wide-peer-binding");
  return { useAddressableHostId: () => fixture.bindingMock.addressableHostId };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-a",
}));
vi.mock("@/lib/analytics", () => ({
  trackSettingChanged: () => undefined,
}));

const ROW_NAME = "Archive idle agents automatically";
const PAIR = ["chatAutoArchive.get", "chatAutoArchive.set"] as const;
const POLICY = {
  enabled: true,
  includeUserCreated: false,
  idleSeconds: 3600,
  updatedAt: 1,
};
const BOUNDS = { minSeconds: 60, maxSeconds: 31_536_000 };

// The tier plan is frozen per process from the build; this file's build has a pool.
beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  resetAccountWidePeerFixture();
});

function renderRow(input: {
  readonly computerServes: boolean;
  readonly computerMethods: readonly string[] | null;
  readonly poolMethods: readonly string[];
}): AccountWidePeers {
  const peers = mountAccountWidePeers({
    computerServes: input.computerServes,
    computerManifest:
      input.computerMethods === null
        ? null
        : manifestOf(input.computerMethods, {}),
    poolManifest: manifestOf(input.poolMethods, {}),
    handlers: {
      "chatAutoArchive.get": () => ({ policy: POLICY, bounds: BOUNDS }),
      "chatAutoArchive.set": (request) => ({
        policy: { ...POLICY, ...request, updatedAt: 2 },
        bounds: BOUNDS,
      }),
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  render(
    <QueryClientProvider client={peers.queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <ChatAutoArchiveSettingsRow />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return peers;
}

describe("<ChatAutoArchiveSettingsRow /> serving peer", () => {
  it("shows the cloud's policy with no computer and saves a change to the cloud", async () => {
    const peers = renderRow({
      computerServes: false,
      computerMethods: null,
      poolMethods: PAIR,
    });

    const toggle = await screen.findByRole("switch", { name: ROW_NAME });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
    expect(peers.sentTo("chatAutoArchive.get")).toEqual([POOL_HOST_ID]);

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(peers.sentTo("chatAutoArchive.set")).toEqual([POOL_HOST_ID]);
    });
    expect(peers.messenger.calls.at(-1)?.params).toMatchObject({
      enabled: false,
    });
  });

  it("reads and saves through the serving computer when it lists the pair", async () => {
    const peers = renderRow({
      computerServes: true,
      computerMethods: PAIR,
      poolMethods: PAIR,
    });

    const toggle = await screen.findByRole("switch", { name: ROW_NAME });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(peers.sentTo("chatAutoArchive.set")).toEqual([COMPUTER_HOST_ID]);
    });
    expect(peers.sentTo("chatAutoArchive.get")).toEqual([COMPUTER_HOST_ID]);
  });

  it("draws no row and sends nothing when the cloud lists neither method", () => {
    const peers = renderRow({
      computerServes: false,
      computerMethods: null,
      poolMethods: ["host.status"],
    });

    // The pool's handshake is recorded before the row mounts, so the gate
    // decided at render.
    expect(screen.queryByRole("switch")).toBeNull();
    expect(peers.sentMethods()).toEqual([]);
  });

  it("goes to the cloud when an older computer without the pair serves and the cloud lists it", async () => {
    const peers = renderRow({
      computerServes: true,
      computerMethods: ["host.status"],
      poolMethods: PAIR,
    });

    const toggle = await screen.findByRole("switch", { name: ROW_NAME });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(peers.sentTo("chatAutoArchive.set")).toEqual([POOL_HOST_ID]);
    });
    expect(peers.sentTo("chatAutoArchive.get")).toEqual([POOL_HOST_ID]);
  });
});
