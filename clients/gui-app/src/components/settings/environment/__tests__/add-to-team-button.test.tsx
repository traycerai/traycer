import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { BotAddToTeam } from "@/components/settings/environment/add-to-team-button";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  connectorServicesEnvironmentKey,
  useConnectorServices,
} from "@/hooks/environment/use-connector-services";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  chatMention,
  createServer,
  EDITABLE,
  UNCONNECTED_GITHUB,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";

const BOT_HOST = "host-bot";
const TEAMS_INSTALL = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const APP_ENVIRONMENT = "env-team-a";
const BOT_ENVIRONMENT = "env-team-b";
const BOT_LINK =
  "https://teams.microsoft.com/l/app/manifest-1?tenantId=tenant-b";
const APP_LINK =
  "https://teams.microsoft.com/l/app/manifest-1?tenantId=tenant-a";

/** The app's computer is in one team environment and the bot's in another. */
const HOST_IN_ENVIRONMENT = new Map([
  [APP_ENVIRONMENT, WINDOW_HOST],
  [BOT_ENVIRONMENT, BOT_HOST],
]);

const directory = {
  environments: [APP_ENVIRONMENT, BOT_ENVIRONMENT].map(
    (environmentId, index) => ({
      environmentId,
      ownerKind: "organization",
      ownerId: `team-${index + 1}`,
      roomId: `room-${environmentId}`,
      label: environmentId,
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    }),
  ),
};

function serviceRow(
  catalogueId: "teams" | "discord",
  status: "connected" | "awaiting_approval",
  teamsAddUrl: string | null,
): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools: null,
    events: {
      status,
      installs: [
        {
          id: TEAMS_INSTALL,
          environmentId: BOT_ENVIRONMENT,
          provider: catalogueId,
          vendorAccountId: "tenant-b",
          vendorAccountLabel: null,
          botAddress: null,
          status,
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: TEAMS_INSTALL,
        ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
        credentialRevision: 1,
      },
    },
    ...(teamsAddUrl === null ? {} : { teamsAddUrl }),
  };
}

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let services: (environmentId: string) => Response | Promise<Response>;

function connectorsResponse(
  connectors: readonly EnvironmentConnectorSummary[],
): Response {
  return jsonResponse(200, { connectors });
}

function environmentsAsked(): string[] {
  return transport.requests
    .map((request) => request.url.pathname)
    .filter((path) => path.endsWith("/connector-services"))
    .map((path) => path.split("/")[4]);
}

const added = vi.fn();

/** Shows where the bot environment's read is, in the same render as the subject. */
function BotEnvironmentRead(): ReactNode {
  const read = useConnectorServices(BOT_ENVIRONMENT);
  const answered = read.isSuccess ? "answered" : "waiting";
  return <p>{read.isError ? "read failed" : `read ${answered}`}</p>;
}

/** `subject` under the bot's computer and the environments, as in the app. */
function world(subject: ReactNode): ReactNode {
  const host = buildEnvironmentClient({
    hostId: BOT_HOST,
    handlers: {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Team" },
        }),
    },
  });
  host.hosts.set(WINDOW_HOST, hostEntryFixture(WINDOW_HOST));
  return (
    <OwnEnvironmentAuthProvider
      binding={{ ...runtime.binding, hostClient: host.spine }}
    >
      {subject}
    </OwnEnvironmentAuthProvider>
  );
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retryDelay: 0,
        // As in the app: an answer is kept for a minute, and focus rereads nothing.
        staleTime: 60_000,
        refetchOnWindowFocus: false,
      },
    },
  });
}

function renderOver(queryClient: QueryClient, subject: ReactNode) {
  return render(
    world(
      <RunnerHostContext.Provider value={runtime.runnerHost}>
        <QueryClientProvider client={queryClient}>
          {subject}
        </QueryClientProvider>
      </RunnerHostContext.Provider>,
    ),
  );
}

const TEAMS_ACTIONS = (
  <BotAddToTeam
    hostId={BOT_HOST}
    disabled={false}
    buttonClassName=""
    onAdded={added}
  >
    <button type="button">Connect</button>
  </BotAddToTeam>
);

function mount(beside: ReactNode) {
  const queryClient = newQueryClient();
  renderOver(
    queryClient,
    <>
      {TEAMS_ACTIONS}
      {beside}
    </>,
  );
  return { queryClient };
}

/** Channels tabs side by side, by name, over a server where Teams is not connected yet. */
function mountTabs(
  tabs: Readonly<Record<string, Partial<HarnessOptions>>>,
): Server {
  const server = createServer({
    channels: [
      { provider: "discord", state: "not_connected" },
      { provider: "teams", state: "not_connected" },
    ],
    descriptors: [UNCONNECTED_GITHUB],
    chatMentions: [],
  });
  const queryClient = newQueryClient();
  render(
    world(
      Object.entries(tabs).map(([name, options]) => (
        <HarnessTree
          key={name}
          queryClient={queryClient}
          server={server}
          options={{ ...EDITABLE, hostId: BOT_HOST, ...options }}
          runnerHost={runtime.runnerHost}
        />
      )),
    ),
  );
  return server;
}

function openedLinks() {
  return vi
    .spyOn(runtime.runnerHost, "openExternalLink")
    .mockResolvedValue(undefined);
}

/**
 * The subject has worked out the bot's environment and is reading it beside
 * `BotEnvironmentRead`, which shows `state` in the same render.
 */
async function subjectReading(
  queryClient: QueryClient,
  state: "read waiting" | "read failed" | "read answered",
): Promise<void> {
  await waitFor(() => {
    const read = queryClient.getQueryCache().find({
      queryKey: connectorServicesEnvironmentKey(BOT_ENVIRONMENT),
      exact: false,
    });
    expect(read?.getObserversCount()).toBe(2);
    expect(queryClient.isFetching()).toBe(state === "read waiting" ? 1 : 0);
    expect(screen.getByText(state)).toBeTruthy();
  });
}

function actions(): (string | null)[] {
  return screen.getAllByRole("button").map((button) => button.textContent);
}

beforeEach(async () => {
  added.mockClear();
  transport = installOwnEnvironmentTransport((request) => {
    const path = request.url.pathname;
    if (path === "/api/environments") return jsonResponse(200, directory);
    const environmentId = path.split("/")[4];
    if (path.endsWith("/hosts")) {
      return jsonResponse(200, {
        hosts: [
          authnHostRowFixture({
            hostId: HOST_IN_ENVIRONMENT.get(environmentId),
          }),
        ],
      });
    }
    if (path.endsWith("/members")) {
      return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
    }
    if (path.endsWith("/connector-services")) return services(environmentId);
    return undefined;
  }, directory);
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({
    shareableTeams: [
      { teamId: "team-1", slug: "team-a", avatarUrl: null },
      { teamId: "team-2", slug: "team-b", avatarUrl: null },
    ],
  });
  recordNegotiatedHostMethods(WINDOW_HOST, ["environment.status"]);
  recordNegotiatedHostMethods(BOT_HOST, ["environment.status"]);
});

afterEach(() => {
  cleanup();
  transport.restore();
  runtime.dispose();
  useAuthStore.setState({ status: "signed-out" });
  resetNegotiatedManifests();
});

describe("a bot's Add to a team", () => {
  it("opens the link of the bot's environment, not the app's, in the outside browser", async () => {
    services = (environmentId) =>
      connectorsResponse([
        serviceRow(
          "teams",
          "awaiting_approval",
          environmentId === BOT_ENVIRONMENT ? BOT_LINK : APP_LINK,
        ),
      ]);
    const openExternal = openedLinks();
    mount(null);

    const add = await screen.findByRole("button", { name: "Add to a team" });
    expect(actions()).toEqual(["Add to a team", "Connect"]);
    expect(environmentsAsked()).toEqual([BOT_ENVIRONMENT]);

    await userEvent.click(add);
    await waitFor(() => expect(openExternal.mock.calls).toEqual([[BOT_LINK]]));
  });

  it("says once that Teams has its team, when the person is back", async () => {
    services = () =>
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]);
    openedLinks();
    mount(null);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add to a team" }),
    );
    fireEvent.focus(window);
    await waitFor(() => expect(environmentsAsked()).toHaveLength(2));
    expect(added).not.toHaveBeenCalled();

    services = () =>
      connectorsResponse([serviceRow("teams", "connected", null)]);
    fireEvent.focus(window);

    await waitFor(() => expect(actions()).toEqual(["Connect"]));
    expect(added).toHaveBeenCalledOnce();
  });

  it("says so when the team was added while the tab was closed", async () => {
    services = () =>
      connectorsResponse([serviceRow("teams", "connected", null)]);
    const { queryClient } = mount(<BotEnvironmentRead />);

    await subjectReading(queryClient, "read answered");
    expect(added).toHaveBeenCalledOnce();
  });

  it("reads again when its tab reopens over an answer another view kept", async () => {
    services = () =>
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]);
    openedLinks();
    const queryClient = newQueryClient();
    renderOver(queryClient, <BotEnvironmentRead />);
    const tab = renderOver(queryClient, TEAMS_ACTIONS);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add to a team" }),
    );
    tab.unmount();

    services = () =>
      connectorsResponse([serviceRow("teams", "connected", null)]);
    renderOver(queryClient, TEAMS_ACTIONS);

    await waitFor(() => expect(added).toHaveBeenCalledOnce());
    expect(actions()).toEqual(["Connect"]);
  });

  it("says so when the person is back, after its tab reopened too early", async () => {
    services = () =>
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]);
    const queryClient = newQueryClient();
    renderOver(queryClient, <BotEnvironmentRead />);
    renderOver(queryClient, TEAMS_ACTIONS);
    await subjectReading(queryClient, "read answered");
    await waitFor(() => expect(environmentsAsked()).toHaveLength(2));
    await subjectReading(queryClient, "read answered");

    services = () =>
      connectorsResponse([serviceRow("teams", "connected", null)]);
    fireEvent.focus(window);

    await waitFor(() => expect(added).toHaveBeenCalledOnce());
    expect(actions()).toEqual(["Connect"]);
  });

  it("offers it again when the person is back after a read failed", async () => {
    services = () =>
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]);
    mount(null);
    await screen.findByRole("button", { name: "Add to a team" });

    services = () => jsonResponse(500, {});
    fireEvent.focus(window);
    await waitFor(() => expect(actions()).toEqual(["Connect"]));

    services = () =>
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]);
    fireEvent.focus(window);
    await waitFor(() =>
      expect(actions()).toEqual(["Add to a team", "Connect"]),
    );
  });

  it("draws only Connect while the environment is being read", async () => {
    const answer = Promise.withResolvers<Response>();
    services = () => answer.promise;
    const { queryClient } = mount(<BotEnvironmentRead />);

    await subjectReading(queryClient, "read waiting");
    expect(actions()).toEqual(["Connect"]);

    answer.resolve(
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]),
    );
    await waitFor(() =>
      expect(actions()).toEqual(["Add to a team", "Connect"]),
    );
  });

  it("draws only Connect when the read fails", async () => {
    services = () => jsonResponse(500, {});
    const { queryClient } = mount(<BotEnvironmentRead />);

    await subjectReading(queryClient, "read failed");
    expect(actions()).toEqual(["Connect"]);
  });

  it.each([
    {
      label: "no Teams row",
      connectors: [serviceRow("discord", "awaiting_approval", BOT_LINK)],
    },
    {
      label: "a connected Teams row",
      connectors: [serviceRow("teams", "connected", BOT_LINK)],
    },
    {
      label: "a pending Teams row with no link",
      connectors: [serviceRow("teams", "awaiting_approval", null)],
    },
    {
      label: "a pending Teams row whose link leads elsewhere",
      connectors: [
        serviceRow(
          "teams",
          "awaiting_approval",
          "https://example.test/l/app/manifest-1",
        ),
      ],
    },
  ])("draws only Connect over $label", async ({ connectors }) => {
    services = () => connectorsResponse(connectors);
    const { queryClient } = mount(<BotEnvironmentRead />);

    await subjectReading(queryClient, "read answered");
    expect(actions()).toEqual(["Connect"]);
  });
});

describe("the Teams row of a bot's Channels tab", () => {
  beforeEach(() => {
    services = () =>
      connectorsResponse([serviceRow("teams", "awaiting_approval", BOT_LINK)]);
  });

  function sectionButtons(): (string | null)[] {
    return within(screen.getByRole("region", { name: "Channels" }))
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
  }

  it("offers both, and turns into the bot's own row once a team is added", async () => {
    openedLinks();
    const server = mountTabs({ editor: {} });
    const add = await screen.findByRole("button", { name: "Add to a team" });
    expect(sectionButtons()).toEqual([
      "Connect Discord",
      "Add to a team",
      "Connect Teams",
      "Connect GitHub",
    ]);

    await userEvent.click(add);
    services = () =>
      connectorsResponse([serviceRow("teams", "connected", null)]);
    server.state.chatMentions = [chatMention("teams")];
    fireEvent.focus(window);

    expect(await screen.findByRole("switch", { name: "Teams" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add to a team" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect Teams" })).toBeNull();
  });

  it("offers only a disabled Connect to someone who cannot edit the bot", async () => {
    mountTabs({ viewer: { canEdit: false }, editor: {} });

    // The other tab, which can edit, shows that the environment was read.
    await screen.findByRole("button", { name: "Add to a team" });
    const [viewer, editor] = screen.getAllByRole("region", {
      name: "Channels",
    });
    const connect = within(viewer).getByRole("button", {
      name: "Connect Teams",
    });
    expect(connect).toHaveProperty("disabled", true);
    expect(
      within(viewer).queryByRole("button", { name: "Add to a team" }),
    ).toBeNull();
    expect(
      within(editor).getByRole("button", { name: "Add to a team" }),
    ).toHaveProperty("disabled", false);
  });

  it("holds both while the bot is being saved", async () => {
    mountTabs({ editor: { saving: true } });

    const add = await screen.findByRole("button", { name: "Add to a team" });
    expect(add).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Connect Teams" }),
    ).toHaveProperty("disabled", true);
  });
});
