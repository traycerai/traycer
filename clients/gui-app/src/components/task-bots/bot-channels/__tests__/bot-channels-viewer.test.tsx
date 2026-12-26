/**
 * Somebody who may not change a bot still reads whom to ask on Teams and on
 * Slack. They can copy the request and put the line away, and nothing they
 * press writes.
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import { TEAMS_PAGE_STATES } from "@/__tests__/browser/bot-teams-app-states";
import {
  addTile,
  createServer,
  DISABLED_SLACK,
  EDITABLE,
  mount,
  opsOf,
  sectionLoaded,
  signIn,
  signOut,
  slackService,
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

const OPTIONS = { ...EDITABLE, botName: "Reviewer" };

/** What was sent to the environment cloud, which answers nothing here. */
let cloudSent: EnvironmentTransportRequest[] = [];
let environments = 0;

beforeEach(() => {
  cloudSent = [];
  boundary.cloud = {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "session" },
    onOriginSignIn: () => true,
    transport: (request) => {
      cloudSent.push(request);
      // The task is shared with the viewer, but the environment is not.
      if (request.method === "GET" && request.url.endsWith("/teams/connection"))
        return Promise.resolve({
          status: 404,
          text: JSON.stringify({ code: "environment_not_found" }),
        });
      return Promise.resolve({ status: 404, text: "{}" });
    },
  };
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
});

function teamsApp(board: string): TeamsAppState {
  return TEAMS_PAGE_STATES[board].app;
}

/** A bot the person reading may not change. */
function teamsServer(app: TeamsAppState): Server {
  environments += 1;
  return createServer({
    channels: [],
    mayChange: false,
    teamsApp: app,
    // What a press keeps is kept by environment, so each case has its own.
    teamsEnvironmentId: `env-viewer-${String(environments)}`,
  });
}

function slackServer(service: Partial<ChatService>): Server {
  return createServer({
    channels: [DISABLED_SLACK],
    mayChange: false,
    slackApp: { state: "none", refusal: null },
    chatServices: [slackService(service)],
  });
}

/** Mounts Channels and waits until everything it reads has answered. */
async function open(server: Server): Promise<Mounted> {
  const view = mount(server, OPTIONS);
  await sectionLoaded();
  await idle(view);
  return view;
}

async function idle(view: Mounted): Promise<void> {
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
}

/** A row's line, which is its status with the whole of its text. */
function line(text: string): Promise<HTMLElement> {
  return screen.findByText(
    (_, element) =>
      element?.getAttribute("role") === "status" &&
      element.textContent === text,
  );
}

/** The names of everything in Channels that can be pressed. */
function pressable(): ReadonlyArray<string> {
  return within(screen.getByRole("region", { name: "Channels" }))
    .queryAllByRole("button")
    .filter((button) => !button.hasAttribute("disabled"))
    .map(
      (button) =>
        button.getAttribute("aria-label") ?? button.textContent.trim(),
    );
}

/** Every request that changes something, on the server or the cloud. */
function writes(server: Server): ReadonlyArray<string> {
  return [
    ...server.requests
      .map(({ op }) => op)
      .filter((op) =>
        /^(slack-app\.(connect|disconnect)|teams-app\.(teams|submit|disconnect)|chat-services\.update|channels\.update)$/.test(
          op,
        ),
      ),
    ...cloudSent
      .filter(({ method }) => method !== "GET")
      .map(({ method, url }) => `${method} ${url}`),
  ];
}

async function copied(user: UserEvent): Promise<string> {
  await user.click(screen.getByRole("button", { name: "Copy request" }));
  return navigator.clipboard.readText();
}

describe("a bot's Teams row for somebody who may not change the bot", () => {
  it.each<{
    readonly board: string;
    readonly press: boolean;
    readonly says: string;
    readonly buttons: ReadonlyArray<string>;
    /** How the copied request starts. */
    readonly asks: string;
  }>([
    {
      board: "teammate",
      press: true,
      says: "Priya Shah can connect Teams",
      buttons: ["Copy request", "Dismiss"],
      asks: "Please connect Teams to",
    },
    {
      board: "approved-other",
      press: true,
      says: "Approved · Sam Lee still has to sign in",
      buttons: ["Copy request", "Dismiss"],
      asks: "Can you sign in to Traycer for Teams? You approved it",
    },
    {
      board: "cannot-add",
      press: true,
      says: "Sam Lee can't add apps to Teams.",
      buttons: ["Copy request", "Dismiss"],
      asks: "Can a Global administrator approve Traycer for Teams?",
    },
    {
      board: "custom-apps-off",
      press: true,
      says: "Acme blocks custom apps in Teams.",
      buttons: ["Copy request", "Dismiss"],
      asks: "Can you turn on custom apps in the Teams admin center?",
    },
    {
      board: "each-approved",
      press: false,
      says: "Approved · Teams can take hours to show it",
      buttons: ["Copy request"],
      asks: "Can you add Reviewer to your team in Teams?",
    },
    {
      board: "submitted",
      press: false,
      says: "Waiting for a Teams admin",
      buttons: ["Copy request"],
      asks: "Can you approve Reviewer in Teams?",
    },
  ])(
    "says whom to ask on $board",
    async ({ board, press, says, buttons, asks }) => {
      const user = userEvent.setup();
      const server = teamsServer(teamsApp(board));
      await open(server);

      if (press) await user.click(await addTile(user, "Teams"));

      await line(says);
      expect(pressable()).toEqual(buttons);
      expect((await copied(user)).slice(0, asks.length)).toBe(asks);
      expect(writes(server)).toEqual([]);
    },
  );

  it("puts the tile back on Dismiss, and writes nothing", async () => {
    const user = userEvent.setup();
    const server = teamsServer(teamsApp("teammate"));
    const view = await open(server);
    await user.click(await addTile(user, "Teams"));
    await line("Priya Shah can connect Teams");

    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    await idle(view);
    expect(screen.queryByText("Priya Shah can connect Teams")).toBeNull();
    expect(pressable()).toEqual(["Add to Teams"]);
    expect(writes(server)).toEqual([]);
  });

  it.each<{ readonly where: string; readonly app: TeamsAppState }>([
    {
      where: "the bot has no app, with full access",
      app: {
        state: "none",
        access: "full",
        refusal: null,
        refusalName: null,
        request: null,
      },
    },
    {
      where: "the bot has no app, with less access",
      app: {
        state: "none",
        access: "each",
        refusal: null,
        refusalName: null,
        request: null,
      },
    },
    {
      where: "Teams is approved and nobody else has to sign in",
      app: teamsApp("approved"),
    },
    {
      where: "Teams is not connected and nobody is named",
      app: { state: "not_connected", askName: null },
    },
  ])("has the tile off where $where", async ({ app }) => {
    const user = userEvent.setup();
    const server = teamsServer(app);
    await open(server);

    expect((await addTile(user, "Teams")).disabled).toBe(true);
    expect(pressable()).toEqual([]);
    expect(writes(server)).toEqual([]);
  });

  it("offers the request and Teams itself while a new name waits, and no menu", async () => {
    const server = teamsServer(teamsApp("name-asked"));
    await open(server);

    await line("@Reviewer · new name waits for a Teams admin");
    expect(pressable()).toEqual(["Copy request", "Open in Teams"]);
  });

  it("does not add the bot once the person who pressed may change it", async () => {
    const user = userEvent.setup();
    const server = teamsServer(teamsApp("teammate"));
    const view = await open(server);
    await user.click(await addTile(user, "Teams"));
    await line("Priya Shah can connect Teams");

    server.state.mayChange = true;
    server.state.teamsApp = {
      state: "none",
      access: "each",
      refusal: null,
      refusalName: null,
      request: null,
    };
    await act(() => view.queryClient.invalidateQueries());
    await idle(view);

    expect(opsOf(server, "teams-app.get").length).toBeGreaterThan(1);
    expect(pressable()).toEqual(["Add to Teams"]);
    expect(writes(server)).toEqual([]);
  });
});

describe("a bot's Slack row for somebody who may not change the bot", () => {
  const REQUEST =
    "Can you connect Slack? https://traycer.example/connect/slack";
  const REMOVED = "Removed in Slack · comes back with no channels";

  it("says who can connect Slack on a press, until Dismiss", async () => {
    const user = userEvent.setup();
    const server = slackServer({
      whoCanConnect: "Dana Reed",
      requestText: REQUEST,
    });
    const view = await open(server);

    await user.click(await addTile(user, "Slack"));

    await line("Dana Reed can connect Slack");
    expect(pressable()).toEqual(["Copy request", "Dismiss"]);
    expect(await copied(user)).toBe(REQUEST);

    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    await idle(view);
    expect(screen.queryByText("Dana Reed can connect Slack")).toBeNull();
    expect(pressable()).toEqual(["Add to Slack"]);
    expect(writes(server)).toEqual([]);
  });

  it("has the tile off where there is nobody to ask", async () => {
    const user = userEvent.setup();
    const server = slackServer({ whoCanConnect: null });
    await open(server);

    expect((await addTile(user, "Slack")).disabled).toBe(true);
  });

  it("offers only the request while the bot waits for approval", async () => {
    const server = slackServer({
      waiting: { for: "bot", turnedDown: false },
      requestText: REQUEST,
    });
    await open(server);

    await line("Waiting for approval");
    expect(pressable()).toEqual(["Copy request"]);
  });

  it("says who can connect Slack again for a removed bot, until Dismiss", async () => {
    const user = userEvent.setup();
    const server = slackServer({
      removed: true,
      whoCanConnect: "Dana Reed",
      requestText: REQUEST,
    });
    const view = await open(server);
    await line(REMOVED);

    await user.click(screen.getByRole("button", { name: "Add again" }));

    await line("Dana Reed can connect Slack");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    await line(REMOVED);
    await idle(view);
    expect(pressable()).toEqual(["Add again"]);
    expect(writes(server)).toEqual([]);
  });

  it("has nothing to press for a removed bot where there is nobody to ask", async () => {
    const server = slackServer({ removed: true, whoCanConnect: null });
    await open(server);

    await line(REMOVED);
    expect(pressable()).toEqual([]);
  });
});
