import { act, cleanup, screen } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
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
import {
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import {
  retireSignedOutConnections,
  type ConnectorRuntime,
} from "@/components/settings/environment/connector-return-broker";
import { bindUnifiedConnectorConnectRuntime } from "@/components/settings/environment/unified-connector-connect";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  createServer,
  EDITABLE,
  mount,
  signIn,
  signOut,
  type Mounted,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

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
export const CONNECTED = APP;
export const [ENGINEERING, MARKETING, SALES, SUPPORT] =
  TEAMS_PAGE_CHOICES.choices;
export const LINK = "https://traycer.example/connect/teams/7k4mq2xd";
export const BOT_ADDRESS = "bot-address-1";
export const OPTIONS = { ...EDITABLE, botName: "Reviewer" };

export const NOT_CONNECTED = {
  state: "not_connected",
  askName: null,
} satisfies TeamsAppState;
export const NONE_FULL = {
  state: "none",
  access: "full",
  refusal: null,
  refusalName: null,
  request: null,
} satisfies TeamsAppState;
export const NONE_EACH = {
  ...NONE_FULL,
  access: "each",
} satisfies TeamsAppState;
export const ASKED = {
  state: "asked",
  answer: "waiting",
  request: { ask: "full", link: LINK },
} satisfies TeamsAppState;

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

export function answered(body: unknown): EnvironmentTransportAnswer {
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
export let cloud: Cloud;
let unbind: () => void;
let environments = 0;
export let environmentId = "";

export function open(server: Server): Mounted {
  return openWith(server, OPTIONS);
}

export function openWith(
  server: Server,
  options: Parameters<typeof mount>[1],
): Mounted {
  const view = mount(server, options);
  brokerClient = view.queryClient;
  return view;
}

export function teamsServer(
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
export async function readAgain(view: Mounted): Promise<void> {
  await act(() => view.queryClient.refetchQueries());
}

export function connectTeams(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Add to Teams" });
}

export async function pressTeams(user: UserEvent): Promise<void> {
  await user.click(await connectTeams());
}

export async function openMenu(user: UserEvent): Promise<void> {
  await user.click(
    await screen.findByRole("button", { name: "More for Teams" }),
  );
}

export async function choose(user: UserEvent, item: string): Promise<void> {
  await openMenu(user);
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

export function teamBox(name: string): Promise<HTMLElement> {
  return screen.findByRole("checkbox", { name: new RegExp(name) });
}

export function writes(server: Server) {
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

export function waitForTeams<T>(check: () => T) {
  return vi.waitFor(check, { interval: 5 });
}
