import "../../../../../__tests__/test-browser-apis";
import { useContext } from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authnMcpServerItemValueSchema } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderId,
  ProvidersListRequest,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorNamed, standingOf } from "./connector-list-test-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { lastLocalHostIdKey } from "@/lib/persist";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  providerState,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import {
  hostIdsOf,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  requireViewingHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";

// The page's own host is the local one; the binding the viewing-host binding
// re-provides beneath it carries the viewing host's client.
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/host/runtime")>();
  const useHostBinding = () => {
    const provided = useContext(original.HostRuntimeContext);
    return {
      ...requireTeamEnvironmentAuthnBinding(),
      ...(provided ?? {
        hostId: "host-local",
        hostClient: requireTeamHostClient(),
      }),
    };
  };
  return {
    ...original,
    useHostBinding,
    useHostClient: () => useHostBinding().hostClient,
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: (await import("@/lib/host/runtime")).useHostClient,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return hostId === mockRemoteHostEntry.hostId
      ? requireViewingHostClient()
      : requireTeamHostClient();
  },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() },
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  window.localStorage.removeItem(lastLocalHostIdKey());
  vi.mocked(toast.error).mockClear();
});

const CAPABLE: readonly ProviderId[] = ["codex"];

const METHODS = {
  "environment.configuration.mcpServers.list": { major: 1, minor: 0 },
  "environment.configuration.items.put": { major: 1, minor: 0 },
  "environment.configuration.items": { major: 1, minor: 0 },
} as const;

describe("The MCP servers page, viewing another host", () => {
  it("uses the returned revision and readback toggles for the next tool press", async () => {
    negotiateMethods(METHODS);
    const host = {
      revision: 4,
      toolToggles: {} as Record<string, Record<string, boolean>>,
    };
    const sentRevisions: Array<number | null> = [];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      "environment.configuration.mcpServers.list": () => ({
        servers: [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: host.revision,
              toolToggles: host.toolToggles,
              offFor: [],
            },
          }),
        ],
      }),
      "environment.configuration.items.put": (request) => {
        sentRevisions.push(request.revision);
        host.revision += 1;
        host.toolToggles = authnMcpServerItemValueSchema.parse(
          request.value,
        ).toolToggles;
        return { outcome: "saved" as const, revision: host.revision };
      },
      "environment.host.list": () => ({
        hosts: [
          {
            hostId: mockRemoteHostEntry.hostId,
            hostLabel: "Studio",
            hostPlatform: "darwin",
            enrolledByUserId: "u-1",
            kind: "personal",
            boundAt: 1,
            reachable: true,
            lastReportedAt: 1,
            hasLocalRow: false,
            applied: [],
          },
        ],
      }),
      "environment.list": () => teamEnvironments,
      "providers.list": (request) =>
        request.native === null
          ? {
              providers: CAPABLE.map((id) => providerState(id, ["global"])),
              native: null,
            }
          : {
              providers: [],
              native: {
                ok: true as const,
                kind: "mcp" as const,
                servers: [hostMcpServer("github", ["search", "open"])],
              },
            },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    expect(screen.getByRole("switch", { name: "github Open" })).toBeTruthy();
    const listsBeforeSave = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    await userEvent.click(search);
    await waitFor(() => {
      expect(sentRevisions).toEqual([4]);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[0],
    ).toMatchObject({
      revision: 4,
      value: {
        toolToggles: {
          [providerIdToGuiHarnessId("codex")]: { search: false },
        },
      },
    });
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list").length,
      ).toBeGreaterThan(listsBeforeSave);
      expect(
        screen
          .getByRole("switch", { name: "github Open" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      screen
        .getByRole("switch", { name: "github Search" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await userEvent.click(screen.getByRole("switch", { name: "github Open" }));

    await waitFor(() => {
      expect(sentRevisions).toEqual([4, 5]);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[1],
    ).toMatchObject({
      revision: 5,
      value: {
        toolToggles: {
          [providerIdToGuiHarnessId("codex")]: {
            search: false,
            open: false,
          },
        },
      },
    });
  });
});

describe("Which computer a connector failed on", () => {
  const unreachable: ProviderMcpServer = {
    ...hostMcpServer("docs", []),
    status: "error",
    statusDetail: "connect ECONNREFUSED 127.0.0.1:4321",
  };

  type NativeRequest = NonNullable<ProvidersListRequest["native"]>;

  /** The computer's own answer that it can't do what it was asked. */
  const refusal = (): ProvidersListResponse => ({
    providers: [],
    native: { ok: false, code: "config_unreadable", detail: null },
  });

  interface Answer {
    readonly hostServers: readonly ProviderMcpServer[];
    readonly discoverServer?: () => ProviderMcpServer;
    readonly legacyNoNativeMcp?: boolean;
    readonly providers?: readonly ProviderId[];
    /** How a request to an agent fails, or null where it is answered. */
    readonly fail?: (native: NativeRequest) => ProvidersListResponse | null;
  }

  /** The page of a connector `answering` is asked about, in a window `serving` serves. */
  function openConnector(input: {
    readonly answering: HostDirectoryEntry;
    readonly thisComputer: string | null;
    readonly serving: HostDirectoryEntry;
    readonly answer: Answer;
  }) {
    const { answering, thisComputer, serving, answer } = input;
    negotiateMethods(ALL_METHODS);
    if (thisComputer === null)
      window.localStorage.removeItem(lastLocalHostIdKey());
    else window.localStorage.setItem(lastLocalHostIdKey(), thisComputer);
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: serving.hostId,
          kind: serving.kind === "local" ? "local" : "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: thisComputer,
      readyComputers: [serving.hostId],
      pool: "disabled",
    });
    const served = handlers({
      servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
      providers: CAPABLE,
      ...answer,
    });
    const providersList = served["providers.list"];
    if (providersList === undefined)
      throw new Error("The harness serves providers.list.");
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...served,
      "providers.list": (request) =>
        (request.native && answer.fail?.(request.native)) ??
        providersList(request),
      // The cloud's flag has lapsed for the computer that serves the window.
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: answering.hostId,
            reachable: answering.hostId !== serving.hostId,
          },
        ],
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    return harness;
  }

  function openOnAnotherComputer(answer: Answer) {
    return openConnector({
      answering: mockRemoteHostEntry,
      thisComputer: mockLocalHostEntry.hostId,
      serving: mockLocalHostEntry,
      answer,
    });
  }

  function closePage(): void {
    cleanup();
    resetTeamPageHarness();
  }

  async function rowReads(line: string): Promise<void> {
    await waitFor(() => expect(standingOf(connectorNamed("docs"))).toBe(line));
  }

  function toolsPanel(): HTMLElement {
    return screen.getByRole("group", { name: "Tools" });
  }

  async function panelReads(message: string): Promise<void> {
    await waitFor(() =>
      expect(within(toolsPanel()).getByText(message)).toBeTruthy(),
    );
  }

  it("names another computer but not this one", async () => {
    openOnAnotherComputer({ hostServers: [unreachable] });
    await rowReads(
      "On Mock Remote Host · Couldn’t reach this address · docs.invalid",
    );
    await press("docs", "Tools");
    await panelReads("On Mock Remote Host · Couldn’t reach this address");
    closePage();

    const harness = openConnector({
      answering: mockLocalHostEntry,
      thisComputer: mockLocalHostEntry.hostId,
      serving: mockLocalHostEntry,
      answer: { hostServers: [unreachable] },
    });
    await rowReads("Couldn’t reach this address · docs.invalid");
    await press("docs", "Tools");
    await panelReads("Couldn’t reach this address");
    expect(new Set(hostIdsOf(harness, "providers.list"))).toEqual(
      new Set([mockLocalHostEntry.hostId]),
    );
  });

  it("names another computer until it lists the tools", async () => {
    openOnAnotherComputer({
      hostServers: [unreachable],
      discoverServer: () => hostMcpServer("docs", ["search"]),
    });
    await press("docs", "Tools");
    await panelReads("On Mock Remote Host · Couldn’t reach this address");
    await userEvent.click(
      within(toolsPanel()).getByRole("button", { name: "Retry" }),
    );

    await panelReads("Search");
    await rowReads("Connected · docs.invalid");
    expect(document.body.textContent).not.toContain("Mock Remote Host");
  });

  it.each([
    { person: "without a computer", thisComputer: null },
    {
      person: "at another computer",
      thisComputer: mockLocalHostEntry.hostId,
    },
  ])(
    "names the remote computer that serves the app to a person $person",
    async ({ thisComputer }) => {
      openConnector({
        answering: mockRemoteHostEntry,
        thisComputer,
        serving: mockRemoteHostEntry,
        answer: { hostServers: [unreachable] },
      });

      await rowReads(
        "On Mock Remote Host · Couldn’t reach this address · docs.invalid",
      );
      await press("docs", "Tools");
      await panelReads("On Mock Remote Host · Couldn’t reach this address");
    },
  );

  it("names another computer that does not list the server, and none when nothing answered", async () => {
    openOnAnotherComputer({ hostServers: [], legacyNoNativeMcp: true });
    await press("docs", "Tools");
    await panelReads("On Mock Remote Host · Not checked yet");
    closePage();

    openOnAnotherComputer({ hostServers: [] });
    await press("docs", "Tools");
    await panelReads("On Mock Remote Host · Not connected");
    closePage();

    // This host predates Antigravity's list, so its only agent is never asked.
    const harness = openOnAnotherComputer({
      hostServers: [],
      providers: ["antigravity"],
    });
    await press("docs", "Tools");
    await settled(harness);
    await panelReads("Not connected");
  });

  it.each([
    {
      failure: "another computer's refusal",
      answering: mockRemoteHostEntry,
      fail: refusal,
      from: "On Mock Remote Host · ",
    },
    {
      failure: "this computer's refusal",
      answering: mockLocalHostEntry,
      fail: refusal,
      from: "",
    },
    {
      failure: "a request that failed",
      answering: mockRemoteHostEntry,
      fail: () => {
        throw new Error("The connection closed.");
      },
      from: "",
    },
  ])(
    "names only another computer that refused to list or refresh the tools: $failure",
    async ({ answering, fail, from }) => {
      let listed = false;
      openConnector({
        answering,
        thisComputer: mockLocalHostEntry.hostId,
        serving: mockLocalHostEntry,
        answer: {
          hostServers: [unreachable],
          fail: ({ kind }) =>
            listed && kind !== "mcpDiscover" ? null : fail(),
        },
      });
      await press("docs", "Tools");
      await panelReads(`${from}Couldn't read the tools`);

      listed = true;
      await userEvent.click(
        within(toolsPanel()).getByRole("button", { name: "Try again" }),
      );
      await userEvent.click(
        await within(toolsPanel()).findByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(
          vi.mocked(toast.error).mock.calls.map(([message]) => message),
        ).toEqual([`${from}Couldn't refresh MCP server tools.`]),
      );
    },
  );

  it("names no computer when only one of its agents refused and another was never reached", async () => {
    openOnAnotherComputer({
      hostServers: [],
      providers: ["codex", "claude-code"],
      fail: ({ providerId }) => {
        if (providerId === "codex") return refusal();
        throw new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-tools",
          method: "providers.list",
          fatalDetails: null,
        });
      },
    });
    await press("docs", "Tools");
    await panelReads("Couldn't read the tools");
  });
});
