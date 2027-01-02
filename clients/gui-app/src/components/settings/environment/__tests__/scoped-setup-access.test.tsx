import { use } from "react";
import {
  ConnectorScope,
  useSettingsConnect,
  useGithubAccountSetup,
} from "../scoped-connector-context";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { connectFromSettings } from "../unified-connector-connect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scopedSession, HOME_ID } from "./scoped-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ConnectorInventory } from "@traycer/protocol/environment/environment-settings";
import {
  connectorSetupSchema,
  connectorCallbackSchema,
} from "@traycer/protocol/environment/settings-codecs";
import type { ItemContext } from "../scoped-items";
import { ConnectorSetupPanel } from "../scoped-connector-setup";

import { connectGithubAccount } from "@traycer-clients/shared/environment/configuration-github-accounts";
import type { GithubListAsker } from "@/stores/settings/github-accounts-store";
import {
  GITHUB_SELECTION_VERSION,
  githubRow,
  githubAccount,
  githubConnectedResult,
} from "./environment-connectors-support";

const previousAuth = useAuthStore.getState();
vi.mock("../unified-connector-connect", () => ({
  connectFromSettings: vi.fn(),
}));
vi.mock("@/hooks/environment/use-environment-cloud", async (original) => ({
  ...(await original<
    typeof import("@/hooks/environment/use-environment-cloud")
  >()),
  useEnvironmentCloud: vi.fn(),
}));

function setup(capabilities: readonly string[], startId: string | null) {
  const { ctx, requests } = scopedSession(
    capabilities,
    ["scoped.connector.setup", "scoped.connector.callback"],
    (request) => {
      if (new URL(request.url).pathname.endsWith("/setup")) {
        const payload = connectorSetupSchema.parse(request.body);
        return {
          operationId: startId ?? payload.operationId,
          environmentId: HOME_ID,
        };
      }
      if (request.url.endsWith("/accounts/connect"))
        return githubConnectedResult(githubAccount(1, {}));
      if (request.url.endsWith("/start") || request.url.endsWith("/check"))
        return {};
      const payload = connectorCallbackSchema.parse(request.body);
      return {
        ...payload,
        status: "available",
        installation: {
          installationId: "installed-custom",
          installationGeneration: "1",
          scopeGeneration: "1",
        },
      };
    },
  );
  const inventory: ConnectorInventory = {
    owner: ctx.owner.owner,
    directoryRevision: ctx.target.directoryRevision,
    environmentId: HOME_ID,
    capabilities: [],
    destinations: [
      {
        environmentId: HOME_ID,
        name: ctx.home.name,
        capabilities: ctx.home.capabilities,
      },
    ],
    installations: [],
  };
  return { ctx, inventory, requests };
}

function SetupPress() {
  const scope = use(ConnectorScope);
  const source = useEnvironmentCloud();
  const connect = useSettingsConnect();
  if (!scope?.picker) return null;
  return (
    <>
      {scope.picker}
      <button
        type="button"
        onClick={() =>
          void connect(
            {
              environmentId: HOME_ID,
              cloud: openCloud(source),
              name: "Tools",
              target: {
                kind: "custom",
                serverId: "server",
                updatedAt: "2026-12-12T10:00:00.000Z",
              },
              read: null,
              current: () => true,
              lifetime: () => true,
              refused: vi.fn(),
              needsBots: false,
            },
            undefined,
          )
        }
      >
        Connect
      </button>
      <button type="button" onClick={() => void scope.openCustom()}>
        Add custom
      </button>
      <button
        type="button"
        onClick={() => {
          void scope.prepare("notion", null);
          scope.clearChoice();
        }}
      >
        Notion
      </button>
      <button type="button" onClick={() => void scope.prepare("github", null)}>
        GitHub
      </button>
    </>
  );
}

function mount(ctx: ItemContext, inventory: ConnectorInventory) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConnectorSetupPanel ctx={ctx} inventory={inventory} checking={false}>
        <SetupPress />
      </ConnectorSetupPanel>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.mocked(connectFromSettings).mockReset();

  useAuthStore.setState(previousAuth, true);
});

describe("scoped connector setup access", () => {
  it("starts custom setup for the fixed home and calls back only for the matching operation", async () => {
    const user = userEvent.setup();

    const { ctx, inventory, requests } = setup(
      ["read", "readSettings", "shareFrom", "shareInto"],
      null,
    );
    vi.mocked(connectFromSettings).mockImplementationOnce(async (press) => {
      await press.cloud.transport({
        url:
          press.cloud.authnBaseUrl +
          "/api/v3/environments/" +
          HOME_ID +
          "/mcp-servers/check",
        method: "POST",
        headers: {},
        body: null,
        signal: new AbortController().signal,
      });
      press.ended?.("connected", false);
    });
    mount(ctx, inventory);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(screen.queryByRole("alert")).toBeNull();
    const start = connectorSetupSchema.parse(requests[0].body);
    expect(start).toMatchObject({
      provider: "custom",
      scope: { kind: "fixed", environmentIds: [HOME_ID] },
      originEnvironmentId: HOME_ID,
    });
    expect(requests[1].headers["X-Traycer-Connector-Setup"]).toBe(
      start.operationId,
    );
    expect(new URL(requests[2].url).pathname).toBe(
      "/api/v3/teams/team/connectors/callback",
    );
    expect(requests[2].body).toEqual({
      operationId: start.operationId,
      owner: ctx.owner.owner,
    });
  });
  it.each(["browser", "direct"] as const)(
    "keeps one setup through %s GitHub account selection and confirms only the linked account",
    async (route) => {
      const { ctx, inventory, requests } = setup(
        ["read", "readSettings", "shareFrom", "shareInto"],
        null,
      );
      const client = new QueryClient();
      const { result } = renderHook(
        () => ({
          start: useSettingsConnect(),
          select: useGithubAccountSetup(),
          source: useEnvironmentCloud(),
        }),
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={client}>
              <ConnectorSetupPanel
                ctx={ctx}
                inventory={inventory}
                checking={false}
              >
                {children}
              </ConnectorSetupPanel>
            </QueryClientProvider>
          ),
        },
      );
      const cloud = openCloud(result.current.source);
      const linked = vi.fn();
      let askers: readonly GithubListAsker[] = [linked];
      if (route === "browser") {
        vi.mocked(connectFromSettings).mockImplementationOnce(async (press) => {
          if (press.target.kind !== "github")
            throw new Error("Expected GitHub");
          askers = press.target.askers;
          await press.cloud.transport({
            url:
              cloud.authnBaseUrl +
              "/api/v3/environments/" +
              HOME_ID +
              "/connector-returns/github/start",
            method: "POST",
            headers: {},
            body: null,
            signal: new AbortController().signal,
          });
        });
        await act(async () => {
          await result.current.start(
            {
              environmentId: HOME_ID,
              cloud,
              name: "GitHub",
              target: {
                kind: "github",
                row: githubRow([], false),
                trip: { trip: "connect" },
                askers,
                fromList: false,
              },
              read: null,
              current: () => true,
              lifetime: () => true,
              refused: vi.fn(),
              needsBots: true,
            },
            undefined,
          );
        });
        expect(requests).toHaveLength(2);
        expect(linked).not.toHaveBeenCalled();
      }
      await act(async () => {
        await result.current.select(
          { environmentId: HOME_ID, cloud },
          askers,
          () => true,
          async (origin, waiting) => {
            const answer = await connectGithubAccount(origin, HOME_ID, {
              installationId: "42",
              version: GITHUB_SELECTION_VERSION,
            });
            for (const tell of waiting)
              tell({ kind: "connected", ...answer.githubLink });
          },
        );
      });
      await waitFor(() => expect(requests.at(-1)?.url).toMatch(/\/callback$/));
      expect(requests).toHaveLength(route === "browser" ? 4 : 3);
      const start = connectorSetupSchema.parse(requests[0].body);
      expect(start.provider).toBe("github");
      expect(requests.at(-2)?.url).toMatch(/\/accounts\/connect$/);
      for (const request of requests.slice(1, -1))
        expect(request.headers["X-Traycer-Connector-Setup"]).toBe(
          start.operationId,
        );
      expect(requests.at(-1)?.body).toEqual({
        operationId: start.operationId,
        owner: ctx.owner.owner,
      });
      expect(linked).toHaveBeenCalledTimes(1);
    },
  );
  it("refuses another operation's setup response before custom input", async () => {
    const user = userEvent.setup();
    const { ctx, inventory } = setup(
      ["read", "readSettings", "shareFrom", "shareInto"],
      "another",
    );
    mount(ctx, inventory);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByRole("alert");
    expect(connectFromSettings).not.toHaveBeenCalled();
  });
  it.each(["fallback", "advertised"] as const)(
    "rejects a %s single-environment provider before sending a broad setup",
    async (source) => {
      const user = userEvent.setup();
      const { ctx, inventory, requests } = setup(
        ["read", "readSettings", "shareFrom", "shareInto", "shareWithFuture"],
        null,
      );
      const destinations =
        source === "advertised"
          ? inventory.destinations.map((entry) => ({
              ...entry,
              singleTargetProviders: ["custom"],
            }))
          : inventory.destinations;
      mount(ctx, {
        ...inventory,
        destinations,
        capabilities: ["shareWithFuture"],
      });
      await user.click(screen.getByRole("button", { name: "Who gets it" }));
      await user.click(
        screen.getByRole("radio", { name: /Every environment/ }),
      );
      await user.click(screen.getByRole("button", { name: "Apply" }));
      await user.click(
        screen.getByRole("button", {
          name: source === "advertised" ? "Connect" : "GitHub",
        }),
      );
      await screen.findByRole("alert");
      expect(requests).toHaveLength(0);
    },
  );
  it("preserves the chosen audience when a pasted address resolves to a catalogue service", async () => {
    const user = userEvent.setup();
    const { ctx, inventory, requests } = setup(
      ["read", "readSettings", "shareFrom", "shareInto", "shareWithFuture"],
      null,
    );
    mount(ctx, { ...inventory, capabilities: ["shareWithFuture"] });
    await user.click(screen.getByRole("button", { name: "Who gets it" }));
    expect(screen.queryByText("Available to every bot")).toBeNull();
    await user.click(screen.getByRole("radio", { name: /Every environment/ }));
    expect(screen.getByText("Available to every bot")).toBeDefined();
    expect(
      screen.getByText("Bots listen only where you set them up."),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Available to every bot")).toBeDefined();
    expect(
      screen.getByText("Bots listen only where you set them up."),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Add custom" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Notion" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    const [form, service] = requests.map((request) =>
      connectorSetupSchema.parse(request.body),
    );
    expect(form.provider).toBe("custom");
    expect(service.provider).toBe("notion");
    expect(service.scope).toEqual({ kind: "includingFuture" });
    expect(service.operationId).not.toBe(form.operationId);
    expect(screen.getByRole("button", { name: "Who gets it" })).toBeDefined();
  });

  it("does not render setup when the environment lacks shareInto", () => {
    const { ctx, inventory } = setup(
      ["read", "readSettings", "shareFrom"],
      null,
    );
    mount(ctx, inventory);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });
});
