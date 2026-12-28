import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
} from "@traycer-clients/shared/platform/connector-return";
import type {
  TeamsAppState,
  TeamsConnection,
} from "@traycer/protocol/environment/connector-teams-app";
import type { ConnectorServiceName } from "@traycer/protocol/environment/connector-service-name";
import {
  INSTALL_KEY,
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import {
  retireSignedOutConnections,
  type ConnectorRuntime,
} from "@/components/settings/environment/connector-return-broker";
import { bindUnifiedConnectorConnectRuntime } from "@/components/settings/environment/unified-connector-connect";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import {
  ENABLED_SLACK,
  BOT,
  chatMention,
  createServer,
  EDITABLE,
  mount,
  opsOf,
  signIn,
  signOut,
  statusLine,
  UNCONNECTED_GITHUB,
  type Mounted,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";

const boundary = vi.hoisted((): { cloud: EnvironmentCloud | null } => ({
  cloud: null,
}));

vi.mock("@/hooks/environment/use-environment-cloud", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >();
  const source = (): EnvironmentCloud => {
    if (boundary.cloud === null) throw new Error("no cloud");
    return boundary.cloud;
  };
  return {
    ...actual,
    useEnvironmentCloud: () => source,
    useCloudSavePress: () => () => ({ cloud: source(), notice: null }),
    onPressedSignIn: <T,>(
      _pressed: unknown,
      _method: unknown,
      _message: unknown,
      run: (cloud: EnvironmentCloud) => Promise<T>,
    ) => run(source()),
  };
});

const APP = TEAMS_PAGE_STATES.on.app;
if (APP.state !== "connected") throw new Error("not connected");
const CONNECTED = APP;
const [ENGINEERING, MARKETING, SALES, SUPPORT] = TEAMS_PAGE_CHOICES.choices;
const LINK = "https://traycer.example/connect/teams/7k4mq2xd";
const BOT_ADDRESS = "bot-address-1";
const OPTIONS = { ...EDITABLE, botName: "Reviewer" };

const NOT_CONNECTED: TeamsAppState = {
  state: "not_connected",
  askName: null,
};
const NONE_FULL: TeamsAppState = {
  state: "none",
  access: "full",
  refusal: null,
  refusalName: null,
  request: null,
};
const NONE_EACH: TeamsAppState = { ...NONE_FULL, access: "each" };
const ASKED: TeamsAppState = {
  state: "asked",
  answer: "waiting",
  request: { ask: "full", link: LINK },
};

/** The environment's side: the browser trip and the Teams connection. */
interface Cloud {
  readonly sent: EnvironmentTransportRequest[];
  connection: TeamsConnection;
  connectionRead: Promise<EnvironmentTransportAnswer> | null;
  /** Answers each change of the connection; a held one is awaited. */
  answerChange: () => Promise<EnvironmentTransportAnswer>;
  /** How the open trip stands, when read; null is a read that fails. */
  status: unknown;
  /** Answers the trip's cancel in place of "cancelled"; a held one is awaited. */
  cancel: Promise<EnvironmentTransportAnswer> | null;
}

function answered(body: unknown): EnvironmentTransportAnswer {
  return { status: 200, text: JSON.stringify(body) };
}

function cloudSide(): Cloud {
  const side: Cloud = {
    sent: [],
    connectionRead: null,
    connection: {
      state: "connected",
      access: "full",
      organization: "Acme",
      fullAsked: null,
      signIn: null,
    },
    answerChange: () =>
      Promise.resolve(
        answered({ teams: { state: "not_connected", askName: null } }),
      ),
    status: null,
    cancel: null,
  };
  let attemptId = "";
  const envelope = (result: unknown) =>
    answered({
      attemptId,
      phaseId: "22222222-2222-4222-8222-222222222222",
      expiresAtMs: Date.now() + 60_000,
      result,
    });
  const route = (
    request: EnvironmentTransportRequest,
  ): Promise<EnvironmentTransportAnswer> => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/connector-installs/teams/connection"))
      return request.method === "GET"
        ? (side.connectionRead ??
            Promise.resolve(answered({ teams: side.connection })))
        : side.answerChange();
    if (path.endsWith("/connector-returns/capabilities"))
      return Promise.resolve(
        answered({
          version: 1,
          providers: ["teams"],
          fixedMcpCatalogueIds: [],
          teamsOwnApps: true,
        }),
      );
    if (path.endsWith("/connector-services"))
      return Promise.resolve(
        answered({
          connectors: [
            {
              catalogueId: "teams",
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot: { tools: null, install: null },
            },
          ],
        }),
      );
    if (path.endsWith("/prepare")) {
      const body: unknown = request.body;
      if (typeof body === "object" && body !== null && "attemptId" in body)
        attemptId = String(body.attemptId);
      return Promise.resolve(
        answered({ attemptId, expiresAtMs: Date.now() + 60_000 }),
      );
    }
    if (path.endsWith("/start"))
      return Promise.resolve(
        envelope({
          kind: "authorize",
          url: "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1",
          launchNonce: "A".repeat(43),
        }),
      );
    if (path.endsWith("/cancel"))
      return side.cancel ?? Promise.resolve(envelope({ kind: "cancelled" }));
    if (path.endsWith("/status") && side.status !== null)
      return Promise.resolve(envelope(side.status));
    return Promise.resolve({ status: 404, text: "{}" });
  };
  boundary.cloud = {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "session" },
    onOriginSignIn: () => true,
    transport: (request) => {
      side.sent.push(request);
      return route(request);
    },
  };
  return side;
}

/** What the app's connector mount gives the broker. */
function bindBroker(): () => void {
  const records = new Map<string, ConnectorAttemptRecord>();
  const runtime: Omit<ConnectorRuntime, "client"> = {
    scope: { userId: "user-1", familyId: "family-1" },
    store: {
      save: (_scope: ConnectorAttemptScope, record) => {
        records.set(record.attemptId, record);
        return Promise.resolve();
      },
      remove: (_scope, attemptId) => {
        records.delete(attemptId);
        return Promise.resolve();
      },
      restore: () => Promise.resolve([...records.values()]),
    },
    scheme: "traycer-dev",
    openLaunch: () => Promise.resolve(true),
    copyLaunch: () => Promise.resolve(),
    stillCurrent: () => true,
    // The mount's reread of the bot, for a trip that can change its row.
    refresh: (_environmentId, bots) =>
      bots === "none"
        ? Promise.resolve()
        : invalidateBotConnectorSettings(brokerClient),
    handOver: () => undefined,
    openGithubAccounts: () => undefined,
    showGithub: () => undefined,
    githubReturned: () => undefined,
  };
  return bindUnifiedConnectorConnectRuntime(() => ({
    ...runtime,
    client: brokerClient,
  }));
}

let brokerClient: ConnectorRuntime["client"];
let cloud: Cloud;
let unbind: () => void;
let environments = 0;
let environmentId = "";

function open(server: Server) {
  const view = mount(server, OPTIONS);
  brokerClient = view.queryClient;
  return view;
}

function teamsServer(
  teamsApp: TeamsAppState,
  over: Partial<Server["state"]>,
): Server {
  return createServer({
    channels: [],
    teamsApp,
    teamsBotAddress: BOT_ADDRESS,
    teamsChoices: TEAMS_PAGE_CHOICES,
    teamsEnvironmentId: environmentId,
    ...over,
  });
}

/** The answer of the next read of the bot's app. */
async function readAgain(view: Mounted): Promise<void> {
  await act(() => view.queryClient.refetchQueries());
}

function connectTeams(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Add to Teams" });
}

async function pressTeams(user: UserEvent): Promise<void> {
  await user.click(await connectTeams());
}

async function openMenu(user: UserEvent): Promise<void> {
  await user.click(
    await screen.findByRole("button", { name: "More for Teams" }),
  );
}

async function choose(user: UserEvent, item: string): Promise<void> {
  await openMenu(user);
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

function teamBox(name: string): Promise<HTMLElement> {
  return screen.findByRole("checkbox", { name: new RegExp(name) });
}

function writes(server: Server) {
  return server.requests.filter((request) =>
    /^teams-app\.(teams|submit|disconnect)$/.test(request.op),
  );
}

beforeEach(() => {
  // The bot being added is kept by environment, so each case has its own.
  environments += 1;
  environmentId = `env-${String(environments)}`;
  cloud = cloudSide();
  unbind = bindBroker();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  unbind();
  signOut();
  retireSignedOutConnections();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("adding a bot with full access", () => {
  it("announces setup after creation whenever every team is still adding the bot", async () => {
    const note =
      "Teams is still setting up this bot. This can take a few hours. Traycer tells you when it's ready.";
    const server = teamsServer(TEAMS_PAGE_STATES.adding.app, {});
    const view = open(server);
    await screen.findByText("Adding @Reviewer");
    expect(screen.queryByText(note)).toBeNull();

    const app = TEAMS_PAGE_STATES["first-add"].app;
    if (app.state !== "connected") throw new Error("not connected");
    server.state.teamsApp = app;
    await readAgain(view);
    const notice = await screen.findByText(note);
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText("Adding @Reviewer")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).not.toBeNull();

    server.state.teamsApp = { ...app, reached: true, name: "Helper" };
    await readAgain(view);
    await screen.findByText("Adding @Helper");
    expect(screen.getByText(note)).not.toBeNull();
    server.state.teamsApp = CONNECTED;
    await readAgain(view);
    await waitFor(() => expect(screen.queryByText(note)).toBeNull());
  });

  it("keeps Change teams and Cancel usable through a long wait without offering Open in Teams", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const app = TEAMS_PAGE_STATES["first-add"].app;
    if (app.state !== "connected") throw new Error("not connected");
    const server = teamsServer(app, {
      onTeamsWrite: (request) =>
        request.op === "teams-app.disconnect"
          ? NONE_FULL
          : {
              ...app,
              teams: [
                ...app.teams,
                { ...MARKETING, state: "adding", hearsAll: true },
              ],
            },
    });
    const user = setupConnectorUser();
    const view = open(server);
    await screen.findByText("Adding @Reviewer");
    expect(screen.queryByRole("button", { name: "Open in Teams" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Change teams" }));
    const engineering = await teamBox(ENGINEERING.name);
    expect(engineering.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(119 * 60_000);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(121);
    await user.click(await teamBox(MARKETING.name));
    expect(opsOf(server, "teams-app.teams")).toMatchObject([
      { write: { add: [MARKETING.teamId], remove: [] } },
    ]);
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));
    await user.keyboard("{Escape}");

    // Hold the answer itself so it still names both teams after disconnect.
    const oldRead = Promise.withResolvers<void>();
    const send = server.client.send.bind(server.client);
    vi.spyOn(server.client, "send").mockImplementation(
      async (request, origin) => {
        const answer = await send(request, origin);
        if (request.op === "teams-app.get") await oldRead.promise;
        return answer;
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(122);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(opsOf(server, "teams-app.disconnect")).toMatchObject([
      { write: { installKey: INSTALL_KEY } },
    ]);
    await connectTeams();
    await act(async () => {
      oldRead.resolve();
      await vi.advanceTimersByTimeAsync(59_000);
    });
    // Read the cache before a fresh poll could cover up the stale answer.
    view.rerender(OPTIONS, server);
    expect(screen.queryByText("Adding @Reviewer")).toBeNull();
    expect(screen.getByRole("button", { name: "Add to Teams" })).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(122);
  });

  it("names a pending team alongside the active team's listening status until the next minute's read", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const server = teamsServer(TEAMS_PAGE_STATES["partial-add"].app, {});
    open(server);
    await screen.findByText(statusLine("@Reviewer · mentions only"));
    const note =
      "Still adding @Reviewer to Marketing. Teams is still setting up this bot. This can take a few hours.";
    expect(screen.getByText(note)).not.toBeNull();
    server.state.teamsApp = CONNECTED;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await screen.findByText("@Reviewer");
    await waitFor(() => expect(screen.queryByText(note)).toBeNull());
  });

  it("lets the owner retry where the bot can't answer yet", async () => {
    const server = teamsServer(
      {
        ...CONNECTED,
        teams: [{ ...ENGINEERING, state: "failed", hearsAll: false }],
      },
      {},
    );
    const user = setupConnectorUser();
    open(server);

    await screen.findByText("@Reviewer can't answer in Engineering yet");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(opsOf(server, "teams-app.teams")).toEqual([
      {
        op: "teams-app.teams",
        write: {
          ...BOT,
          installKey: INSTALL_KEY,
          add: [ENGINEERING.teamId],
          remove: [],
        },
      },
    ]);
  });

  it("opens the list on a press, and Add sends the ticked teams after the bot's picture", async () => {
    const server = teamsServer(NONE_FULL, {
      onTeamsWrite: () => ({ state: "creating", installKey: INSTALL_KEY }),
    });
    const user = setupConnectorUser();
    const view = mount(server, { ...OPTIONS, pictureRoutes: true });
    brokerClient = view.queryClient;

    await pressTeams(user);
    await user.click(await teamBox(ENGINEERING.name));
    await user.click(screen.getByRole("button", { name: "Add" }));

    await screen.findByText("Adding @Reviewer");
    expect(opsOf(server, "teams-app.teams")).toEqual([
      {
        op: "teams-app.teams",
        write: {
          ...BOT,
          installKey: null,
          add: [ENGINEERING.teamId],
          remove: [],
        },
      },
    ]);
    const order = server.requests.map((request) => request.op);
    expect(order.indexOf("picture.update")).toBeGreaterThan(-1);
    expect(order.indexOf("picture.update")).toBeLessThan(
      order.indexOf("teams-app.teams"),
    );

    server.state.teamsApp = CONNECTED;
    await readAgain(view);

    await screen.findByText("@Reviewer");
    expect(screen.queryByText("Adding @Reviewer")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open in Teams" }),
    ).not.toBeNull();
  });
});

describe("a connected Teams app name", () => {
  const key = `teams:${INSTALL_KEY}`;
  const name: ConnectorServiceName = {
    name: "Reviewer",
    followsDisplayName: true,
    version: "teams-v1",
    workspaceLabel: "Teams",
    maxLength: 30,
    username: null,
  };
  const pin = { ...name, name: "Release Reviewer", followsDisplayName: false };
  const target = { ...BOT, provider: "teams", installKey: INSTALL_KEY };

  it("shows only Cancelling during the write and restores setup if it fails", async () => {
    const failed = vi.spyOn(toast, "error");
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(TEAMS_PAGE_STATES["first-add"].app, {
      serviceNameByInstall: { [key]: { ...pin, refusal: "INVALID" } },
      teamsWriteGate: gate.promise,
      onTeamsWrite: () => ({ kind: "unavailable" }),
    });
    const user = setupConnectorUser();
    const view = open(server);
    const refused = "Teams doesn't allow this name.";
    await screen.findByText(refused);
    const note = /Teams is still setting up this bot/;
    await screen.findByText(note);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    try {
      await waitForTeams(() =>
        expect(opsOf(server, "teams-app.disconnect")).toHaveLength(1),
      );
      const line = await screen.findByText("Cancelling…");
      expect(
        line.closest('[role="status"]')?.querySelector('[aria-hidden="true"]'),
      ).toBeTruthy();
      expect(screen.queryByText("Adding @Reviewer")).toBeNull();
      expect(screen.queryByText(note)).toBeNull();
      expect(screen.queryByRole("button", { name: "Change teams" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(refused)).toBeNull();
      server.state.teamsApp = CONNECTED;
      await readAgain(view);
      expect(screen.getByText("Cancelling…")).not.toBeNull();
      expect(
        screen.queryByRole("button", { name: "More for Teams" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Open in Teams" }),
      ).toBeNull();
      server.state.teamsApp = TEAMS_PAGE_STATES["first-add"].app;
    } finally {
      gate.resolve();
    }
    await waitForTeams(() =>
      expect(failed).toHaveBeenCalledWith("Couldn't change Teams. Try again."),
    );
    expect(screen.getByText("Adding @Reviewer")).not.toBeNull();
    expect(screen.getByText(refused)).not.toBeNull();
    expect(screen.getByText(note)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Change teams" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).not.toBeNull();
  });

  it("opens the editor for this install and keeps the applied name after Save", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(CONNECTED, {
      serviceNameByInstall: { [key]: name },
    });
    open(server);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", { name: "Name in Teams" });
    const field = within(dialog).getByRole("textbox");
    expect(within(dialog).getByDisplayValue(name.name)).toBe(field);
    await user.clear(field);
    await user.type(field, pin.name);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await screen.findByText("Teams still shows @Reviewer");
    expect(opsOf(server, "service-name.get")).toEqual([
      { op: "service-name.get", query: target },
      { op: "service-name.get", query: target },
    ]);
    expect(opsOf(server, "service-name.update")).toEqual([
      {
        op: "service-name.update",
        write: { ...target, version: name.version, name: pin.name },
      },
    ]);
  });

  it("shows a published pin normally and resets it with a null write", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(
      { ...CONNECTED, name: pin.name },
      { serviceNameByInstall: { [key]: pin } },
    );
    open(server);
    await screen.findByText("@Release Reviewer");
    await choose(user, "Change name");
    await user.click(
      await screen.findByRole("button", { name: "Use the bot’s name" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "service-name.update")).toEqual([
        {
          op: "service-name.update",
          write: { ...target, version: pin.version, name: null },
        },
      ]);
    });
  });

  it.each([
    { applied: pin.name, wanted: pin, reads: 1 },
    { applied: name.name, wanted: pin, reads: 2 },
    {
      applied: "Earlier",
      wanted: { ...pin, refusal: "INVALID" as const },
      reads: 1,
    },
  ])(
    "makes $reads Teams reads for @$applied with choice $wanted after a minute",
    async ({ applied, wanted, reads }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = teamsServer(
        { ...CONNECTED, name: applied },
        { serviceNameByInstall: { [key]: wanted } },
      );
      const view = open(server);
      await waitForTeams(() => {
        expect(opsOf(server, "service-name.get")).toHaveLength(1);
        expect(view.queryClient.isFetching()).toBe(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_001);
      });
      expect(opsOf(server, "teams-app.get")).toHaveLength(reads);
    },
  );

  it("keeps the draft in the dialog on an immediate conflict", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(CONNECTED, {
      serviceNameByInstall: { [key]: name },
      serviceNameUpdateFailure: {
        kind: "service_name_refused",
        code: "SERVICE_NAME_CONFLICT",
      },
    });
    open(server);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", { name: "Name in Teams" });
    const field = within(dialog).getByRole("textbox");
    await user.clear(field);
    await user.type(field, pin.name);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "That name is already in use in Teams.",
    );
    expect(within(dialog).getByDisplayValue(pin.name)).toBe(field);
  });

  it("discovers a refusal even if Teams never showed a pending change", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = teamsServer(CONNECTED, {
      serviceNameByInstall: { [key]: pin },
    });
    open(server);
    await screen.findByText("Teams still shows @Reviewer");
    server.state.serviceNameByInstall[key] = { ...pin, refusal: "INVALID" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Teams doesn't allow this name.",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(2);
  });

  it("rereads the refusal when admin review ends, keeping Copy on the applied name", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(
      { ...CONNECTED, access: "each", change: "asked" },
      { serviceNameByInstall: { [key]: pin } },
    );
    const view = open(server);
    await screen.findByText("@Reviewer · new name waits for a Teams admin");
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );
    server.state.serviceNameByInstall[key] = { ...pin, refusal: "INVALID" };
    server.state.teamsApp = { ...CONNECTED, access: "each" };
    await act(() =>
      view.queryClient.refetchQueries({
        predicate: (query) => query.queryKey[1] === "teams-app",
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Teams doesn't allow this name.",
    );
    expect(screen.getByText("Teams still shows @Reviewer")).not.toBeNull();
    await openMenu(user);
    expect(
      await screen.findByRole("menuitem", { name: "Copy @Reviewer" }),
    ).not.toBeNull();
  });
});

describe("adding a bot with less access", () => {
  const REFUSED: TeamsAppState = {
    ...NONE_EACH,
    refusal: "custom_apps_off",
    refusalName: "Acme",
  };

  it("sends the bot in once, and not again after edit rights are lost and back", async () => {
    const server = teamsServer(NONE_EACH, {});
    const user = setupConnectorUser();
    const view = open(server);

    await pressTeams(user);
    await screen.findByText("Adding @Reviewer");
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));
    view.rerender({ ...OPTIONS, canEdit: false }, server);
    view.rerender(OPTIONS, server);
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));

    expect(writes(server)).toEqual([{ op: "teams-app.submit", bot: BOT }]);
  });

  it("says a refusal, hides it on Dismiss, and sends the bot in again on the next press", async () => {
    const server = teamsServer(NONE_EACH, { onTeamsWrite: () => REFUSED });
    const user = setupConnectorUser();
    open(server);

    await pressTeams(user);
    await screen.findByText("Acme blocks custom apps in Teams.");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Acme blocks custom apps in Teams.")).toBeNull();

    await pressTeams(user);

    await waitForTeams(() => expect(writes(server)).toHaveLength(2));
  });

  it("reports a failed Cancel queued before the bot had an install key", async () => {
    const failed = vi.spyOn(toast, "error");
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(NONE_EACH, {
      teamsWriteGate: gate.promise,
      onTeamsWrite: (request) =>
        request.op === "teams-app.submit"
          ? TEAMS_PAGE_STATES.submitted.app
          : { kind: "unavailable" },
    });
    const user = setupConnectorUser();
    const view = open(server);
    await pressTeams(user);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    try {
      await screen.findByText("Cancelling…");
    } finally {
      gate.resolve();
    }
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "teams-app.disconnect")).toHaveLength(1);
    expect(failed).toHaveBeenCalledWith("Couldn't change Teams. Try again.");
    expect(screen.getByText("Waiting for a Teams admin")).not.toBeNull();
  });

  it("stays cancelled when adding fails after Cancel", async () => {
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(NONE_EACH, {
      teamsWriteGate: gate.promise,
      onTeamsWrite: () => ({ kind: "unavailable" }),
    });
    const user = setupConnectorUser();
    const view = open(server);
    await pressTeams(user);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));

    gate.resolve();
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));

    await connectTeams();
    expect(screen.queryByText("Couldn't connect.")).toBeNull();
  });

  it("opens the Teams question from Connectors", async () => {
    await removeFromConnectors("teams", null);
    const gate = Promise.withResolvers<void>();
    const connection = Promise.withResolvers<EnvironmentTransportAnswer>();
    cloud.connectionRead = connection.promise;
    const server = teamsServer(CONNECTED, { teamsAppGetGate: gate.promise });
    const { queryClient } = open(server);
    await waitFor(() => expect(opsOf(server, "teams-app.get")).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => {
      gate.resolve();
      return gate.promise;
    });
    await waitForTeams(() =>
      expect(
        cloud.sent.some(({ url }) => url.endsWith("/teams/connection")),
      ).toBe(true),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      connection.resolve(answered({ teams: { state: "unavailable" } }));
      await connection.promise;
    });
    const question = await screen.findByRole("dialog", {
      name: /^Remove @.* from Teams/u,
    });
    expect(question.textContent).toContain(
      "It stops answering in Engineering and Marketing. Its app stays there until an admin deletes it.",
    );
    expect(opsOf(server, "teams-app.disconnect")).toEqual([]);
  });

  it("waits for an earlier write in flight before sending the bot in", async () => {
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(CONNECTED, {
      teamsWriteGate: gate.promise,
      onTeamsWrite: () => NONE_EACH,
    });
    const user = setupConnectorUser();
    const view = open(server);
    await choose(user, "Remove from Teams");
    const question = await screen.findByRole("dialog", { name: /^Remove @/ });
    await user.click(within(question).getByRole("button", { name: "Remove" }));
    await waitForTeams(() =>
      expect(opsOf(server, "teams-app.disconnect")).toHaveLength(1),
    );

    server.state.teamsApp = NONE_EACH;
    await readAgain(view);
    await pressTeams(user);
    await screen.findByText("Adding @Reviewer");

    expect(view.queryClient.isMutating()).toBe(1);
    expect(opsOf(server, "teams-app.submit")).toEqual([]);
    gate.resolve();

    await waitForTeams(() =>
      expect(opsOf(server, "teams-app.submit")).toEqual([
        { op: "teams-app.submit", bot: BOT },
      ]),
    );
  });
});

describe("adding a bot once the sign-in was approved, with no request", () => {
  it.each([
    { access: "full" as const, button: "Sign in to choose teams" },
    { access: "each" as const, button: "Sign in to add @Reviewer" },
  ])("says what the sign-in is for with $access access", async (entry) => {
    const user = setupConnectorUser();
    open(
      teamsServer(
        {
          state: "sign_in",
          reason: "approved",
          access: entry.access,
          name: null,
          request: null,
        },
        {},
      ),
    );

    await pressTeams(user);

    await screen.findByRole("button", { name: entry.button });
  });
});

describe("a bot waiting for an admin, seen by someone who can't write", () => {
  it("says it is waiting, with nothing to press", async () => {
    const app = TEAMS_PAGE_STATES.submitted.app;
    if (app.state !== "submitted") throw new Error("not submitted");
    open(teamsServer({ ...app, request: null }, {}));

    await screen.findByText("Waiting for a Teams admin");

    expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});

describe("adding a bot while Teams isn't connected", () => {
  it("starts a browser trip for the full approval, and Cancel ends it", async () => {
    const server = teamsServer(NOT_CONNECTED, {});
    const user = setupConnectorUser();
    open(server);

    await pressTeams(user);
    await screen.findByRole("button", { name: "Having trouble?" });

    const prepare = cloud.sent.find((request) =>
      new URL(request.url).pathname.endsWith("/prepare"),
    );
    expect(prepare?.body).toMatchObject({
      selection: { teamsApproval: "full", botAddress: BOT_ADDRESS },
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await connectTeams();
    expect(
      screen.queryByRole("button", { name: "Having trouble?" }),
    ).toBeNull();
  });

  it("holds an open trip's ways on and its Cancel while the editor saves", async () => {
    cloud.status = { kind: "waiting" };
    const server = teamsServer(NOT_CONNECTED, {});
    const user = setupConnectorUser();
    const first = open(server);
    await pressTeams(user);
    await screen.findByText("Finish connecting in your browser");
    first.unmount();

    mount(server, { ...OPTIONS, saving: true });

    const trouble = await screen.findByRole("button", {
      name: "Having trouble?",
    });
    expect(trouble.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("holds a failed trip's Dismiss while the editor saves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });
    const server = teamsServer(NOT_CONNECTED, {});
    const first = open(server);
    await pressTeams(user);
    await screen.findByText("Finish connecting in your browser");

    cloud.status = {
      kind: "refused",
      code: "connector_access_denied",
      reason: null,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await screen.findByRole("button", { name: "Dismiss" });
    first.unmount();

    mount(server, { ...OPTIONS, saving: true });

    expect(
      (await screen.findByRole("button", { name: "Dismiss" })).hasAttribute(
        "disabled",
      ),
    ).toBe(true);
  });

  it("reads an open trip again by itself, and says what it learns", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });
    const server = teamsServer(NOT_CONNECTED, {});
    open(server);
    await pressTeams(user);
    await screen.findByText("Finish connecting in your browser");

    server.state.teamsApp = ASKED;
    cloud.status = { kind: "awaiting_approval" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    await screen.findByText("Waiting for a Global admin");
  });

  it("keeps the row of a trip that ended as a request while the editor was closed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });
    const server = teamsServer(NOT_CONNECTED, {});
    const first = open(server);
    await pressTeams(user);
    await screen.findByText("Finish connecting in your browser");
    first.unmount();

    server.state.teamsApp = ASKED;
    cloud.status = { kind: "awaiting_approval" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    first.reopen();

    await screen.findByText("Waiting for a Global admin");
  });

  it("has one unworded Cancel out of an open trip, until a cancel fails", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    cloud.cancel = held.promise;
    cloud.status = { kind: "waiting" };
    const user = setupConnectorUser();
    open(teamsServer(NOT_CONNECTED, {}));
    await pressTeams(user);
    await screen.findByText("Finish connecting in your browser");
    const cancels = () => screen.queryAllByRole("button", { name: "Cancel" });

    expect(cancels().map((button) => button.textContent)).toEqual([""]);
    await user.click(cancels()[0]);
    await waitForTeams(() =>
      expect(
        cloud.sent.filter((request) => request.url.endsWith("/cancel")),
      ).toHaveLength(1),
    );
    expect(cancels().map((button) => button.hasAttribute("disabled"))).toEqual([
      true,
    ]);

    held.resolve({ status: 503, text: "{}" });

    await screen.findByRole("button", { name: "Cancel again" });
    expect(cancels()).toEqual([]);
  });

  it("copies the administrator's link while the trip asks for the full approval", async () => {
    cloud.answerChange = () => Promise.resolve(answered({ teams: ASKED }));
    const user = setupConnectorUser();
    open(teamsServer(NOT_CONNECTED, {}));

    await pressTeams(user);
    await user.click(
      await screen.findByRole("button", { name: "Having trouble?" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy request" }),
    );

    await waitForTeams(async () =>
      expect(await navigator.clipboard.readText()).toContain(LINK),
    );
    expect(
      cloud.sent.filter((request) => request.method === "POST").at(-1)?.body,
    ).toEqual({ action: "ask_full", botAddress: BOT_ADDRESS });
  });

  it("offers no request to copy while the trip asks for the smaller approval", async () => {
    const user = setupConnectorUser();
    open(teamsServer(ASKED, {}));

    await pressTeams(user);
    await user.click(
      await screen.findByRole("button", { name: "Ask for less access" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Having trouble?" }),
    );

    await screen.findByRole("menuitem", { name: "Copy link" });
    expect(screen.queryByRole("menuitem", { name: "Copy request" })).toBeNull();
  });

  it("goes on with the bot once Teams reads as connected, after the editor was closed and opened again", async () => {
    const server = teamsServer(ASKED, {});
    const user = setupConnectorUser();
    const first = open(server);
    await pressTeams(user);
    await screen.findByText("Waiting for a Global admin");
    first.unmount();

    server.state.teamsApp = NONE_FULL;
    open(server);

    await teamBox(ENGINEERING.name);
  });

  it("forgets a stale adding mark on not_connected with no trip so a later connection doesn't send the bot in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(NOT_CONNECTED, {});
    const view = open(server);
    await connectTeams();

    server.state.teamsApp = NONE_EACH;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitForTeams(() => {
      expect(opsOf(server, "teams-app.get").length).toBeGreaterThan(1);
      expect(view.queryClient.isMutating()).toBe(0);
    });

    expect(
      screen.queryByRole("button", { name: "Add to Teams" }),
    ).not.toBeNull();
    expect(writes(server)).toEqual([]);
  });
});

describe("cancelling a request to an administrator", () => {
  it("keeps the row until the cancel is answered, and when it fails", async () => {
    const failed = vi.spyOn(toast, "error");
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    cloud.answerChange = () => Promise.resolve({ status: 503, text: "{}" });
    const user = setupConnectorUser();
    open(teamsServer(ASKED, {}));
    await pressTeams(user);

    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitForTeams(() =>
      expect(failed).toHaveBeenCalledWith("Couldn't change Teams. Try again."),
    );
    expect(screen.getByText("Waiting for a Global admin")).not.toBeNull();

    cloud.answerChange = () => held.promise;
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitForTeams(() =>
      expect(
        cloud.sent.filter((request) => request.method === "POST"),
      ).toHaveLength(2),
    );
    expect(screen.getByText("Waiting for a Global admin")).not.toBeNull();
    expect(
      cloud.sent.filter((request) => request.method === "POST").at(-1)?.body,
    ).toEqual({ action: "cancel" });
    held.resolve(
      answered({ teams: { state: "not_connected", askName: null } }),
    );

    await connectTeams();
    expect(screen.queryByText("Waiting for a Global admin")).toBeNull();
  });

  it("still forgets adding when the cancel answers after the editor closed", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    cloud.answerChange = () => held.promise;
    const server = teamsServer(ASKED, {});
    const user = setupConnectorUser();
    const first = open(server);
    await pressTeams(user);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitForTeams(() =>
      expect(cloud.sent.some((request) => request.method === "POST")).toBe(
        true,
      ),
    );

    first.unmount();
    held.resolve(
      answered({ teams: { state: "not_connected", askName: null } }),
    );
    await waitForTeams(() => expect(first.queryClient.isMutating()).toBe(0));

    server.state.teamsApp = NONE_EACH;
    const second = open(server);
    await connectTeams();
    await waitForTeams(() =>
      expect(
        second.queryClient.isFetching() + second.queryClient.isMutating(),
      ).toBe(0),
    );

    expect(writes(server)).toEqual([]);
  });
});

describe("changing the teams", () => {
  const ONE_TEAM: TeamsAppState = {
    ...CONNECTED,
    teams: [CONNECTED.teams[0]],
  };

  async function openList(
    server: Server,
    user: UserEvent,
  ): Promise<{ engineering: HTMLElement; marketing: HTMLElement }> {
    open(server);
    await choose(user, "Change teams");
    return {
      engineering: await teamBox(ENGINEERING.name),
      marketing: await teamBox(MARKETING.name),
    };
  }

  const changes = (server: Server) =>
    opsOf(server, "teams-app.teams").map(({ write }) => [
      write.add,
      write.remove,
    ]);

  it("sends one write for each tick in order, showing what is on its way", async () => {
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(ONE_TEAM, { teamsWriteGate: gate.promise });
    const user = setupConnectorUser();
    const { engineering, marketing } = await openList(server, user);

    await user.click(marketing);
    await user.click(engineering);

    expect(marketing.getAttribute("aria-checked")).toBe("true");
    expect(engineering.getAttribute("aria-checked")).toBe("false");
    expect(changes(server)).toEqual([[[MARKETING.teamId], []]]);
    gate.resolve();

    await waitForTeams(() =>
      expect(changes(server)).toEqual([
        [[MARKETING.teamId], []],
        [[], [ENGINEERING.teamId]],
      ]),
    );
  });

  it("puts a tick back when its write fails", async () => {
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(ONE_TEAM, {
      teamsWriteGate: gate.promise,
      onTeamsWrite: () => ({ kind: "unavailable" }),
    });
    const user = setupConnectorUser();
    const { marketing } = await openList(server, user);

    await user.click(marketing);
    expect(marketing.getAttribute("aria-checked")).toBe("true");
    gate.resolve();

    await waitForTeams(() =>
      expect(marketing.getAttribute("aria-checked")).toBe("false"),
    );
  });

  it("says the teams didn't load, and reads them again on Retry", async () => {
    const server = teamsServer(ONE_TEAM, {
      teamsChoicesFailure: { kind: "unavailable" },
    });
    const user = setupConnectorUser();
    open(server);
    await choose(user, "Change teams");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load teams.",
    );

    server.state.teamsChoicesFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await teamBox(ENGINEERING.name);
    await teamBox(MARKETING.name);
  });

  it("closes the list on Escape and on a press outside it, and keeps the focus in it as the menu closes", async () => {
    const user = setupConnectorUser();
    await openList(teamsServer(ONE_TEAM, {}), user);
    const list = () =>
      screen.queryByRole("dialog", { name: "Teams with @Reviewer" });

    expect(list()?.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(list()).toBeNull();

    await choose(user, "Change teams");
    await teamBox(ENGINEERING.name);
    await user.click(screen.getByText("channels loaded"));
    expect(list()).toBeNull();
  });

  it("keeps an adding team ticked with Adding in the open list while the row says Adding", async () => {
    const server = teamsServer(ONE_TEAM, {
      onTeamsWrite: (request) => {
        if (request.op !== "teams-app.teams") return ONE_TEAM;
        if (request.write.add.includes(SALES.teamId))
          return {
            ...ONE_TEAM,
            teams: [
              ...ONE_TEAM.teams,
              { ...SALES, state: "adding", hearsAll: true },
            ],
          };
        return {
          ...ONE_TEAM,
          teams: [{ ...SALES, state: "adding", hearsAll: true }],
        };
      },
    });
    const user = setupConnectorUser();
    const view = open(server);
    await choose(user, "Change teams");
    const engineering = await teamBox(ENGINEERING.name);
    const sales = await teamBox(SALES.name);

    await user.click(sales);
    await user.click(engineering);
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));

    await screen.findByText("Adding @Reviewer");
    const panel = screen.getByRole("dialog", { name: "Teams with @Reviewer" });
    expect(sales.getAttribute("aria-checked")).toBe("true");
    expect(engineering.getAttribute("aria-checked")).toBe("false");
    expect(within(panel).getByText("Adding")).not.toBeNull();
  });

  it("marks only checked added teams that don't hear all as Mentions only, and pending adds as Adding", async () => {
    const notesOf = (panel: HTMLElement) =>
      within(panel)
        .getAllByRole("listitem")
        .map((item) => [
          TEAMS_PAGE_CHOICES.choices.find(({ name }) =>
            item.textContent.includes(name),
          )?.name,
          within(item).getByRole("checkbox").getAttribute("aria-checked") ===
            "true",
          ["Adding", "Mentions only"].filter(
            (note) => within(item).queryByText(note) !== null,
          ),
        ]);
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(
      {
        ...CONNECTED,
        teams: [
          { ...ENGINEERING, state: "added", hearsAll: true },
          { ...MARKETING, state: "added", hearsAll: false },
          { ...SUPPORT, state: "adding", hearsAll: false },
          { ...SALES, state: "failed", hearsAll: false },
        ],
      },
      { teamsWriteGate: gate.promise },
    );
    const user = setupConnectorUser();
    const view = open(server);
    await choose(user, "Change teams");
    const marketing = await teamBox(MARKETING.name);
    const sales = await teamBox(SALES.name);
    const panel = screen.getByRole("dialog", { name: "Teams with @Reviewer" });

    expect(notesOf(panel)).toEqual([
      ["Engineering", true, []],
      ["Marketing", true, ["Mentions only"]],
      ["Sales", false, []],
      ["Support", true, ["Adding"]],
    ]);

    await user.click(marketing);
    await user.click(sales);

    expect(notesOf(panel)).toEqual([
      ["Engineering", true, []],
      ["Marketing", false, []],
      ["Sales", true, ["Adding"]],
      ["Support", true, ["Adding"]],
    ]);

    gate.resolve();
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));
  });
});

describe("listening in Teams", () => {
  const ALERTS = placeRow({
    place: "T1:alerts",
    group: "Engineering",
    name: "Alerts",
    level: "everything",
  });
  const GENERAL = placeRow({
    place: "T1:general",
    group: "Engineering",
    name: "General",
    level: "mentions",
  });

  const press = async (user: UserEvent, name: string) => {
    await user.click(await screen.findByRole("button", { name }));
  };

  it("names a channel set to everything on the row, and opens and closes Listening in Teams", async () => {
    const server = teamsServer(CONNECTED, {
      places: placesPage({
        places: [ALERTS, GENERAL],
        counts: { places: 2, threads: 0 },
      }),
    });
    const user = setupConnectorUser();
    open(server);

    await screen.findByText(
      statusLine("@Reviewer · everything in Engineering › Alerts"),
    );
    await user.click(
      await screen.findByRole("button", { name: "Teams settings" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Teams",
    });

    await within(panel).findByRole("combobox", { name: "Who can message" });
    const list = await within(panel).findByRole("list", {
      name: "What it hears",
    });
    expect(list.textContent).toContain("Engineering › Alerts");
    expect(opsOf(server, "places.list")).toContainEqual({
      op: "places.list",
      query: { ...BOT, provider: "teams", view: "set" },
    });

    await user.click(screen.getByRole("button", { name: "Teams settings" }));
    expect(
      screen.queryByRole("dialog", { name: "Listening in Teams" }),
    ).toBeNull();
  });

  it("says mentions only when no active team hears all, and still opens Listening in Teams for Who can message", async () => {
    const server = teamsServer(TEAMS_PAGE_STATES["mentions-only"].app, {
      places: placesPage({}),
    });
    const user = setupConnectorUser();
    open(server);

    await screen.findByText(statusLine("@Reviewer · mentions only"));
    await user.click(
      await screen.findByRole("button", { name: "Teams settings" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Teams",
    });

    expect(
      await within(panel).findByRole("combobox", { name: "Who can message" }),
    ).not.toBeNull();
  });

  it("closes Listening in Teams when Change teams opens, and closes Change teams when Teams settings is pressed", async () => {
    const server = teamsServer(CONNECTED, { places: placesPage({}) });
    const user = setupConnectorUser();
    open(server);

    await user.click(
      await screen.findByRole("button", { name: "Teams settings" }),
    );
    await screen.findByRole("dialog", { name: "Listening in Teams" });

    await choose(user, "Change teams");
    await screen.findByRole("dialog", { name: "Teams with @Reviewer" });
    expect(
      screen.queryByRole("dialog", { name: "Listening in Teams" }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Teams settings" }));
    await screen.findByRole("dialog", { name: "Listening in Teams" });
    expect(
      screen.queryByRole("dialog", { name: "Teams with @Reviewer" }),
    ).toBeNull();
  });

  it.each([
    { channels: 6, button: "2 teams, 6 channels", line: null },
    { channels: 0, button: null, line: "In no channels yet" },
  ])(
    "counts the teams the bot is in over $channels channels",
    async ({ channels, button, line }) => {
      const server = teamsServer(
        {
          ...CONNECTED,
          teams: [
            { ...ENGINEERING, state: "added", hearsAll: true },
            { ...MARKETING, state: "added", hearsAll: true },
            { ...SUPPORT, state: "adding", hearsAll: true },
          ],
        },
        {
          places: placesPage({ counts: { places: channels, threads: 0 } }),
        },
      );
      const user = setupConnectorUser();
      open(server);

      await press(user, "Teams settings");
      const panel = await screen.findByRole("dialog", {
        name: "Listening in Teams",
      });
      await within(panel).findByRole("list", { name: "What it hears" });

      expect(
        within(panel).queryByRole("button", { name: /channel/ })?.textContent ??
          null,
      ).toBe(button);
      expect(
        within(panel).queryByText("In no channels yet")?.textContent ?? null,
      ).toBe(line);
      expect(within(panel).queryAllByText(/\d teams?\b/)).toHaveLength(
        button === null ? 0 : 1,
      );
    },
  );

  it("lets someone who may not edit read Listening in Teams, and no more", async () => {
    const server = teamsServer(CONNECTED, {
      places: placesPage({
        places: [ALERTS],
        counts: { places: 1, threads: 0 },
      }),
    });
    const user = setupConnectorUser();
    brokerClient = mount(server, { ...OPTIONS, canEdit: false }).queryClient;

    await press(user, "Teams settings");
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Teams",
    });
    const level = await within(panel).findByRole("combobox", {
      name: "What it hears in Engineering › Alerts",
    });

    expect(level.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "More for Teams" })).toBeNull();
  });

  it("keeps the list of teams and its tick when it closes Slack's panel", async () => {
    beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(ASKED, {
      channels: [ENABLED_SLACK],
    });
    const user = setupConnectorUser();
    const view = open(server);
    await press(user, "Slack");
    await screen.findByRole("dialog", { name: "Slack" });

    server.state.teamsApp = NONE_FULL;
    await readAgain(view);
    await teamBox(ENGINEERING.name);
    // A bare click: a pointer press would dismiss the list by itself.
    fireEvent.click(screen.getByRole("button", { name: "Close Slack" }));
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    await user.click(await teamBox(ENGINEERING.name));

    expect((await teamBox(ENGINEERING.name)).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("offers no Teams settings button on a server without places.list", async () => {
    const server = teamsServer(CONNECTED, { places: null });
    const view = open(server);

    await screen.findByText("@Reviewer");
    await waitForTeams(() => {
      expect(opsOf(server, "places.list")).toHaveLength(1);
      expect(view.queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByRole("button", { name: "Teams settings" })).toBeNull();
  });
});

describe("removing a bot from Teams", () => {
  const dialog = () => screen.findByRole("dialog", { name: /^Remove @/ });

  it("asks first, sends the app it saw, and doesn't add the bot again", async () => {
    const server = teamsServer(CONNECTED, {
      onTeamsWrite: () => NONE_EACH,
    });
    const user = setupConnectorUser();
    open(server);

    await choose(user, "Remove from Teams");
    const question = await dialog();
    expect(
      within(question).getByText(
        "It leaves Engineering and Marketing. Added again, it starts with no teams.",
      ),
    ).not.toBeNull();
    expect(writes(server)).toEqual([]);
    await user.click(within(question).getByRole("button", { name: "Remove" }));

    await connectTeams();
    expect(writes(server)).toEqual([
      {
        op: "teams-app.disconnect",
        write: { ...BOT, installKey: INSTALL_KEY },
      },
    ]);
  });

  it.each([
    {
      when: "with less access",
      app: { ...CONNECTED, access: "each" as const },
    },
    { when: "once the sign-in ended", app: CONNECTED },
  ])("says the app stays $when", async ({ app }) => {
    cloud.connection = {
      state: "connected",
      access: "full",
      organization: "Acme",
      fullAsked: null,
      signIn: { reason: "ended", name: null, request: null },
    };
    const user = setupConnectorUser();
    open(teamsServer(app, {}));
    await openMenu(user);
    // The connection has answered once the teams can no longer be changed.
    await waitForTeams(() =>
      expect(
        screen.queryByRole("menuitem", { name: "Change teams" }),
      ).toBeNull(),
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from Teams" }),
    );

    expect(
      within(await dialog()).getByText(
        "It stops answering in Engineering and Marketing. Its app stays there until an admin deletes it.",
      ),
    ).not.toBeNull();
  });
});

it("keeps the Teams menu and Listening for a bot editor outside its environment", async () => {
  cloud.connectionRead = Promise.resolve({
    status: 404,
    text: JSON.stringify({ code: "environment_not_found" }),
  });
  const user = setupConnectorUser();
  const server = teamsServer(CONNECTED, { places: placesPage({}) });
  const view = open(server);
  await screen.findByText("@Reviewer");
  await waitForTeams(() => {
    expect(
      cloud.sent.some((request) => request.url.endsWith("/teams/connection")),
    ).toBe(true);
    expect(view.queryClient.isFetching()).toBe(0);
  });
  view.rerender(OPTIONS, server);
  await openMenu(user);
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual(["Copy @Reviewer", "Change teams", "Remove from Teams"]);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Teams settings" }));
  await screen.findByRole("dialog", { name: "Listening in Teams" });
});

describe("a bot without a Teams app maker", () => {
  it.each(["full", "each"] as const)(
    "keeps only Open, Copy and Remove with %s access and hides the row after removal",
    async (access) => {
      cloud.connection = { state: "unavailable" };
      const server = teamsServer(
        { ...CONNECTED, access },
        {
          places: placesPage({}),
          onTeamsWrite: () => ({ state: "unavailable" }),
        },
      );
      const user = setupConnectorUser();
      const view = open(server);
      await screen.findByText("@Reviewer");
      await screen.findByRole("button", { name: "Open in Teams" });
      expect(
        screen.queryByRole("button", { name: "Teams settings" }),
      ).toBeNull();
      await openMenu(user);
      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(["Copy @Reviewer", "Remove from Teams"]);
      await user.click(
        screen.getByRole("menuitem", { name: "Remove from Teams" }),
      );
      const dialog = await screen.findByRole("dialog", { name: /^Remove @/ });
      expect(dialog.textContent).toContain("Its app stays there");
      await user.click(within(dialog).getByRole("button", { name: "Remove" }));

      await waitForTeams(() => {
        expect(writes(server)).toEqual([
          {
            op: "teams-app.disconnect",
            write: { ...BOT, installKey: INSTALL_KEY },
          },
        ]);
        expect(view.queryClient.isMutating()).toBe(0);
        expect(screen.queryByText("@Reviewer")).toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Add to Teams" })).toBeNull();
    },
  );

  it.each([
    ["submitted", "Waiting for a Teams admin", "Cancel"],
    ["submitted-refused", "A Teams admin turned this down.", "Dismiss"],
  ])("keeps the existing way out for %s", async (page, line, label) => {
    cloud.connection = { state: "unavailable" };
    const server = teamsServer(TEAMS_PAGE_STATES[page].app, {
      onTeamsWrite: () => ({ state: "unavailable" }),
    });
    const user = setupConnectorUser();
    open(server);

    await screen.findByText(line);
    await waitForTeams(() => {
      expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: label }));
    expect(writes(server)).toEqual([
      {
        op: "teams-app.disconnect",
        write: { ...BOT, installKey: INSTALL_KEY },
      },
    ]);
  });

  // Opening the menu closes the list, so watch each across the same reads.
  it.each(["list", "menu"])(
    "keeps the %s through a pending and failed read until Teams is unavailable",
    async (watch) => {
      const user = setupConnectorUser();
      const server = teamsServer(CONNECTED, {});
      const view = open(server);
      if (watch === "list") {
        await choose(user, "Change teams");
        await teamBox(ENGINEERING.name);
      } else {
        await openMenu(user);
        await screen.findByRole("menuitem", { name: "Change teams" });
      }
      const shown = () =>
        watch === "list"
          ? screen.queryByRole("dialog", { name: "Teams with @Reviewer" })
          : screen.queryByRole("menuitem", { name: "Change teams" });
      const read = Promise.withResolvers<EnvironmentTransportAnswer>();
      cloud.connectionRead = read.promise;
      const refresh = view.queryClient.refetchQueries({
        predicate: (query) => query.queryKey.at(-1) === "teams-connection",
      });
      try {
        await waitForTeams(() =>
          expect(
            cloud.sent.filter((request) =>
              request.url.endsWith("/teams/connection"),
            ),
          ).toHaveLength(2),
        );
        view.rerender(OPTIONS, server);
        expect(shown()).not.toBeNull();
      } finally {
        read.resolve({ status: 503, text: "{}" });
        await act(() => refresh);
      }
      view.rerender(OPTIONS, server);
      expect(shown()).not.toBeNull();

      cloud.connectionRead = null;
      cloud.connection = { state: "unavailable" };
      await readAgain(view);
      await waitForTeams(() => expect(shown()).toBeNull());
      if (watch === "menu")
        expect(
          screen.getByRole("menuitem", { name: "Remove from Teams" }),
        ).not.toBeNull();
    },
  );
});

describe("which Teams row a bot has", () => {
  /**
   * A server whose shared app lists Teams with the bot's mentions: `answers`
   * says whether the bot answers there as saved.
   */
  const shared = (answers: boolean) => ({
    descriptors: [{ ...UNCONNECTED_GITHUB, provider: "jira" as const }],
    chatMentions: [
      {
        ...chatMention("teams"),
        state: answers ? ("everywhere" as const) : ("removed" as const),
      },
    ],
  });
  const sharedRow = () => screen.queryByRole("switch", { name: "Teams" });

  it("retries the shared Teams mention beside the connected own app", async () => {
    const server = teamsServer(CONNECTED, shared(true));
    const { queryClient } = open(server);
    await screen.findByRole("switch", { name: "Teams" });
    await screen.findByText("@Reviewer");
    server.state.chatMentions = [];
    server.state.mentionsFailed = ["teams"];
    await act(() => queryClient.invalidateQueries());
    await waitForTeams(() => expect(sharedRow()).toBeNull());
    expect(screen.getByText("@Reviewer")).toBeTruthy();
    expect(screen.getByText("Couldn't load Teams.")).toBeTruthy();
    const own = opsOf(server, "teams-app.get").length;
    server.state.chatMentions = shared(true).chatMentions;
    server.state.mentionsFailed = [];
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("switch", { name: "Teams" });
    expect(opsOf(server, "teams-app.get")).toHaveLength(own);
  });

  it("keeps the shared app's row where the server has no apps for bots", async () => {
    open(createServer({ channels: [], ...shared(false) }));

    expect(await screen.findByRole("switch", { name: "Teams" })).not.toBeNull();
  });

  it("keeps the shared app's row, with its own app behind Add, for a bot that answers there", async () => {
    const user = setupConnectorUser();
    open(teamsServer(NONE_FULL, shared(true)));

    await screen.findByRole("switch", { name: "Teams" });
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(await connectTeams()).not.toBeNull();
  });

  it("shows a bot that doesn't answer in the shared app only its own row", async () => {
    open(teamsServer(CONNECTED, shared(false)));

    await screen.findByText("@Reviewer");
    // Listed by the same read as the shared app's Teams.
    await screen.findByRole("button", { name: "Add" });

    expect(sharedRow()).toBeNull();
  });

  it("offers Retry when the read failed", async () => {
    const server = teamsServer(CONNECTED, {
      teamsAppFailure: { kind: "unavailable" },
    });
    const user = setupConnectorUser();
    open(server);
    await screen.findByText("Couldn't load.");

    server.state.teamsAppFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByText("@Reviewer");
  });

  it.each(["forbidden", "not_found"] as const)(
    "draws no load error or Retry when teams-app.get is refused with %s",
    async (kind) => {
      const server = teamsServer(CONNECTED, {
        teamsAppFailure: { kind },
      });
      const view = open(server);

      await waitForTeams(() => {
        expect(opsOf(server, "teams-app.get")).toHaveLength(1);
        expect(view.queryClient.isFetching()).toBe(0);
      });

      expect(screen.queryByText("Couldn't load.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it("reads an asked bot again on a window focus, with no clock moved", async () => {
    beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(ASKED, {});
    open(server);
    await screen.findByText("Waiting for a Global admin");

    server.state.teamsApp = { ...ASKED, answer: "refused" };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await screen.findByText("Request turned down");
  });

  it("does not read a connected bot that is all well on a window focus", async () => {
    const server = teamsServer(CONNECTED, {});
    const view = open(server);
    await screen.findByText("@Reviewer");
    await waitForTeams(() => expect(view.queryClient.isFetching()).toBe(0));

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // The channel list is read on every return.
    await waitForTeams(() => {
      expect(opsOf(server, "channels.list")).toHaveLength(2);
      expect(view.queryClient.isFetching()).toBe(0);
    });

    expect(opsOf(server, "teams-app.get")).toHaveLength(1);
  });

  it.each([
    {
      when: "Teams still shows an older name",
      initial: TEAMS_PAGE_STATES["name-differs"].app,
      ready: () => screen.findByText("Teams still shows @Code reviewer"),
      next: CONNECTED,
      then: "@Reviewer",
    },
    {
      when: "Teams isn't connected yet",
      initial: NOT_CONNECTED,
      ready: () => connectTeams(),
      next: CONNECTED,
      then: "@Reviewer",
    },
    {
      when: "an administrator hasn't answered",
      initial: ASKED,
      ready: () => screen.findByText("Waiting for a Global admin"),
      next: { ...ASKED, answer: "refused" as const },
      then: "Request turned down",
    },
  ])("polls every 60 s while $when", async ({ initial, ready, next, then }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    if (initial === ASKED) beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(initial, {});
    open(server);
    await ready();

    server.state.teamsApp = next;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    await screen.findByText(then);
  });

  it("has Open in Teams only behind the menu while the row offers a request to copy", async () => {
    const app = TEAMS_PAGE_STATES["name-asked"].app;
    const user = setupConnectorUser();
    open(teamsServer(app, {}));

    await screen.findByRole("button", { name: "Copy request" });
    expect(screen.queryByRole("button", { name: "Open in Teams" })).toBeNull();
    await openMenu(user);

    expect(
      await screen.findByRole("menuitem", { name: "Open in Teams" }),
    ).not.toBeNull();
  });
});

describe("two bots of one environment", () => {
  it("adds the last one pressed, and ending the first doesn't end it", async () => {
    const other = { ...OPTIONS, bot: { ...BOT, botChatId: "chat-2" } };
    const user = setupConnectorUser();

    const first = open(teamsServer(ASKED, {}));
    await pressTeams(user);
    await screen.findByText("Waiting for a Global admin");
    first.unmount();

    const second = mount(teamsServer(ASKED, {}), other);
    await pressTeams(user);
    await screen.findByText("Waiting for a Global admin");
    second.unmount();

    const again = open(teamsServer(ASKED, {}));
    await connectTeams();
    expect(screen.queryByText("Waiting for a Global admin")).toBeNull();
    again.unmount();

    // The first bot's app is removed, which ends what was being added for it.
    const removed = open(
      teamsServer(TEAMS_PAGE_STATES.removed.app, {
        onTeamsWrite: () => NONE_FULL,
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Dismiss" }));
    await connectTeams();
    removed.unmount();

    mount(teamsServer(ASKED, {}), other);
    await screen.findByText("Waiting for a Global admin");
  });
});

function waitForTeams<T>(check: () => T) {
  return vi.waitFor(check, { interval: 5 });
}
