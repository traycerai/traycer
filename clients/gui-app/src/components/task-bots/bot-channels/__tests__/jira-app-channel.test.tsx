import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JiraAppRefusal } from "@traycer/protocol/environment/connector-jira-app";
import type { ConnectorServiceName } from "@traycer/protocol/environment/connector-service-name";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { JIRA_APP_KEY, jiraAppOf } from "@/__tests__/browser/jira-app-world";
import {
  BOT,
  EDITABLE,
  GITLAB_DESCRIPTOR,
  buttonNamed,
  buttonOf,
  connectRequests,
  createServer,
  isChecked,
  mount,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import {
  NAME,
  SHARED_INSTALL,
  jiraTrigger,
  serverFor,
  sharedConnection,
  worldAt,
} from "@/components/task-bots/bot-channels/__tests__/jira-app-fixtures";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import { setMobileApp } from "@/lib/mobile-app";
import { forgetJiraRemoval } from "@/stores/task-bots/jira-removals-dismissed-store";
import { setupBotChannelsHooks } from "./bot-channels-support";

// The harness has no host runtime: the bot's computer is in one environment.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: (
    _client: null,
    _hostId: string,
    enabled: boolean,
  ) => ({ environmentId: enabled ? "env-a" : null }),
}));

setupBotChannelsHooks();
afterEach(() => {
  setMobileApp(false);
  forgetJiraRemoval(BOT);
});

const SITE = "https://acme.atlassian.net";
const SECOND_SITE = "https://acme-labs.atlassian.net";
const CREATING = "Getting Atlassian's page ready";
const INSTALL = "Press Get app and Install on Atlassian's page";
const CONNECTED = `@${NAME}`;
const DISCONNECT = {
  op: "jira-app.disconnect",
  write: { ...BOT, installKey: JIRA_APP_KEY },
} as const;

it("opens the Jira question from Connectors", async () => {
  await removeFromConnectors("jira", null);
  const server = serverFor(worldAt("connected"));
  const gate = Promise.withResolvers<void>();
  server.state.bindings = [
    jiraTrigger("running", "project:1", ["issue.created"], {}),
  ];
  server.state.optionsByProvider = {
    jira: { root: [{ key: "project:1", label: "Support" }] },
  };
  server.state.optionsGate = gate.promise;
  mount(server, EDITABLE);
  await waitFor(() =>
    expect(opsOf(server, "options.list").length).toBeGreaterThan(0),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(() => {
    gate.resolve();
    return gate.promise;
  });
  const dialog = await screen.findByRole("dialog", {
    name: /^Remove .* from Jira/u,
  });
  expect(dialog.textContent).toContain("new issues in Support stop");
  expect(opsOf(server, "jira-app.disconnect")).toEqual([]);
});

type Answer = NonNullable<Parameters<typeof createServer>[0]["jiraApp"]>;

function windowFocused(): void {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

async function openMenu(user: UserEvent): Promise<HTMLElement> {
  await user.click(buttonNamed("More for Jira"));
  return screen.findByRole("menu");
}

function menuLabels(menu: HTMLElement): (string | null)[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

async function pressConnectJira(): Promise<void> {
  const connect = await screen.findByRole("button", { name: "Add to Jira" });
  act(() => {
    fireEvent.click(connect);
  });
}

async function holdingNotifications(run: () => Promise<void>): Promise<void> {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler(defaultScheduler);
    act(() => {
      for (const callback of held) callback();
    });
  }
}

describe("a server that can't put bots in Jira", () => {
  it("draws no Jira row of its own", async () => {
    const server = createServer({ channels: [] });
    const view = mount(server, EDITABLE);
    await screen.findByText("channels loaded");
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    expect(screen.queryByText("Jira")).toBeNull();
  });

  it("leaves today's connection as it is, with no name of its own on offer", async () => {
    const server = createServer({ channels: [] });
    sharedConnection(server, true);
    const view = mount(server, EDITABLE);
    await screen.findByRole("switch", { name: "Jira" });
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    expect(opsOf(server, "jira-app.get")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Give it its own name" }),
    ).toBeNull();
  });

  it.each([
    {
      caseName: "descriptors have jira without a choice",
      setup: (server: Server) => {
        server.state.descriptors = [
          { ...GITLAB_DESCRIPTOR, provider: "jira", installs: [] },
        ];
      },
    },
    {
      caseName: "shared Jira choice is removed",
      setup: (server: Server) => {
        sharedConnection(server, false);
      },
    },
    {
      caseName: "mentions list has no jira",
      setup: () => undefined,
    },
  ])(
    "shows LoadFailed and retries when the first jira-app.get fails and $caseName",
    async ({ setup }) => {
      const world = worldAt("connected");
      let failGet = true;
      const server = createServer({
        channels: [],
        jiraApp: (request) =>
          failGet && request.op === "jira-app.get"
            ? Promise.resolve({ kind: "unavailable" })
            : world.answer(request),
      });
      setup(server);
      const view = mount(server, EDITABLE);
      const user = userEvent.setup();

      await screen.findByText("Couldn't load Channels.");
      expect(buttonNamed("Retry")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Add to Jira" })).toBeNull();
      expect(screen.queryByRole("switch", { name: "Jira" })).toBeNull();
      expect(connectRequests).toEqual([]);

      const beforeRetry = reads(server);
      failGet = false;
      await user.click(buttonNamed("Retry"));

      await screen.findByText(CONNECTED);
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
      expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
      expect(reads(server)).toBeGreaterThan(beforeRetry);
      expect(connectRequests).toEqual([]);
    },
  );

  it("holds off Add to Jira while the first jira-app.get is pending, then uses jira-app.connect", async () => {
    const world = worldAt("none");
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [],
      descriptors: [{ ...GITLAB_DESCRIPTOR, provider: "jira", installs: [] }],
      jiraApp: (request) => {
        const answer = world.answer(request);
        if (request.op !== "jira-app.get" || answer === null) return answer;
        return gate.promise.then(() => answer);
      },
    });
    mount(server, EDITABLE);

    await screen.findByText("Jira");
    await screen.findByText("Loading");
    await waitFor(() => expect(reads(server)).toBe(1));
    expect(screen.queryByRole("button", { name: "Add to Jira" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Jira" })).toBeNull();
    expect(connectRequests).toEqual([]);

    act(() => gate.resolve());
    await pressConnectJira();

    await screen.findByText(INSTALL);
    expect(screen.queryByText("Loading")).toBeNull();
    expect(opsOf(server, "jira-app.connect")).toEqual([
      { op: "jira-app.connect", bot: BOT },
    ]);
    expect(connectRequests).toEqual([]);
  });
});

describe("a Jira app service name", () => {
  const serviceName: ConnectorServiceName = {
    name: NAME,
    followsDisplayName: true,
    version: "jira-name-v1",
    workspaceLabel: "Acme",
    maxLength: 30,
    username: null,
  };

  it("opens the shared name dialog for the connected managed Jira install and saves a typed name", async () => {
    const world = worldAt("connected");
    let currentName = serviceName;
    const server = createServer({
      channels: [],
      jiraApp: (request) => {
        if (request.op === "service-name.get")
          return Promise.resolve({
            kind: "ok",
            answer: { op: request.op, name: currentName },
          });
        if (request.op === "service-name.update") {
          currentName = {
            ...currentName,
            name: "Incident Triage",
            followsDisplayName: false,
            version: "jira-name-v2",
          };
          for (const bot of world.bots)
            if (bot.title === NAME)
              bot.jiraApp = jiraAppOf("connected", currentName.name);
          return Promise.resolve({
            kind: "ok",
            answer: { op: request.op, name: currentName },
          });
        }
        return world.answer(request);
      },
    });
    const view = mount(server, EDITABLE);
    const user = userEvent.setup();

    await screen.findByText(CONNECTED);
    const menu = await openMenu(user);
    await within(menu).findByRole("menuitem", { name: "Change name" });
    expect(server.requests).toContainEqual({
      op: "service-name.get",
      query: { ...BOT, provider: "jira", installKey: JIRA_APP_KEY },
    });

    await user.click(
      within(menu).getByRole("menuitem", { name: "Change name" }),
    );
    const input = await screen.findByRole("textbox", { name: "Name in Jira" });
    expect(input).toHaveProperty("value", NAME);
    await user.clear(input);
    await user.type(input, "Incident Triage");
    const listReadsBeforeSave = opsOf(server, "jira-apps.list").length;
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(server.requests).toContainEqual({
        op: "service-name.update",
        write: {
          ...BOT,
          provider: "jira",
          installKey: JIRA_APP_KEY,
          version: "jira-name-v1",
          name: "Incident Triage",
        },
      }),
    );
    await waitFor(() =>
      expect(opsOf(server, "jira-apps.list")).toHaveLength(
        listReadsBeforeSave + 1,
      ),
    );
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByText("@Incident Triage");
    expect(menuLabels(await openMenu(user))).toContain("Copy @Incident Triage");
  });

  it("hides the name pencil when the managed Jira name route is unavailable", async () => {
    const world = worldAt("connected");
    const server = createServer({
      channels: [],
      jiraApp: (request) =>
        request.op === "service-name.get"
          ? Promise.resolve({
              kind: "ok",
              answer: { op: request.op, name: null },
            })
          : world.answer(request),
    });
    mount(server, EDITABLE);
    const user = userEvent.setup();

    await screen.findByText(CONNECTED);
    await waitFor(() =>
      expect(server.requests).toContainEqual({
        op: "service-name.get",
        query: { ...BOT, provider: "jira", installKey: JIRA_APP_KEY },
      }),
    );
    expect(menuLabels(await openMenu(user))).toEqual([
      `Copy @${NAME}`,
      "Open Jira",
      "Open Jira's apps",
      "Remove from Jira",
    ]);
  });
});

describe("adding a bot to Jira", () => {
  it("sends one Connect for two presses, and says the page is getting ready", async () => {
    const world = worldAt("none");
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [],
      jiraApp: (request) => {
        const answer = world.answer(request);
        if (request.op !== "jira-app.connect" || answer === null) return answer;
        return gate.promise.then(() => answer);
      },
    });
    const view = mount(server, EDITABLE);
    const connect = await screen.findByRole("button", { name: "Add to Jira" });

    act(() => {
      fireEvent.click(connect);
      fireEvent.click(connect);
    });
    expect(await screen.findByText(CREATING)).not.toBeNull();
    await waitFor(() => {
      expect(opsOf(server, "jira-app.connect").length).toBeGreaterThan(0);
    });
    act(() => gate.resolve());

    await screen.findByText(INSTALL);
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "jira-app.connect")).toEqual([
      { op: "jira-app.connect", bot: BOT },
    ]);
  });

  it("opens Atlassian's page by itself in an installed app", async () => {
    setMobileApp(true);
    const server = serverFor(worldAt("none"));
    const view = mount(server, EDITABLE);

    await pressConnectJira();

    await screen.findByText(INSTALL);
    await waitFor(() => {
      expect(view.runnerHost.openedExternalLinks).toEqual([
        expect.stringContaining("https://developer.atlassian.com/console/"),
      ]);
    });
    expect(buttonNamed("Open again")).not.toBeNull();
  });

  it("waits for a press to open Atlassian's page in a browser tab", async () => {
    const server = serverFor(worldAt("none"));
    const view = mount(server, EDITABLE);
    const user = userEvent.setup();

    await pressConnectJira();
    const open = await screen.findByRole("button", {
      name: "Open Atlassian's page",
    });
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(view.runnerHost.openedExternalLinks).toEqual([]);

    await user.click(open);

    expect(view.runnerHost.openedExternalLinks).toEqual([
      expect.stringContaining("https://developer.atlassian.com/console/"),
    ]);
    expect(buttonNamed("Open again")).not.toBeNull();
  });

  it("offers the link for a Jira admin and Cancel while the page waits", async () => {
    const server = serverFor(worldAt("install"));
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(INSTALL);

    expect(menuLabels(await openMenu(user))).toEqual([
      "Copy link for a Jira admin",
      "Cancel",
    ]);
    await user.click(
      screen.getByRole("menuitem", { name: "Copy link for a Jira admin" }),
    );
    expect(await navigator.clipboard.readText()).toContain(
      "https://developer.atlassian.com/console/install/",
    );

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Cancel" }));

    await screen.findByRole("button", { name: "Add to Jira" });
    expect(opsOf(server, "jira-app.disconnect")).toEqual([DISCONNECT]);
  });

  it("lets Cancel overtake its Connect, whose late answer brings nothing back", async () => {
    const world = worldAt("none");
    const late = Promise.withResolvers<BotConnectorSettingsResult>();
    const answer: Answer = (request) => {
      if (request.op !== "jira-app.connect") return world.answer(request);
      world.move(NAME, "creating");
      return late.promise;
    };
    const server = createServer({ channels: [], jiraApp: answer });
    const view = mount(server, EDITABLE);
    const user = userEvent.setup();
    await pressConnectJira();
    await waitFor(() => {
      expect(opsOf(server, "jira-app.connect")).toHaveLength(1);
    });
    const cancel = buttonOf(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel.disabled).toBe(true);
    windowFocused();
    await waitFor(() => expect(cancel.disabled).toBe(false));

    await user.click(cancel);
    await screen.findByRole("button", { name: "Add to Jira" });
    await act(async () => {
      late.resolve({
        kind: "ok",
        answer: {
          op: "jira-app.connect",
          jiraApp: jiraAppOf("install", NAME),
        },
      });
      await late.promise;
    });

    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "jira-app.disconnect")).toEqual([DISCONNECT]);
    expect(screen.queryByText(INSTALL)).toBeNull();
    expect(buttonNamed("Add to Jira")).not.toBeNull();
  });

  it("does not open Atlassian's page if Edit Bot unmounts while Connect is held", async () => {
    setMobileApp(true);
    const world = worldAt("none");
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [],
      jiraApp: (request) => {
        const answer = world.answer(request);
        if (request.op !== "jira-app.connect" || answer === null) return answer;
        return gate.promise.then(() => answer);
      },
    });
    const view = mount(server, EDITABLE);

    await pressConnectJira();
    await waitFor(() =>
      expect(opsOf(server, "jira-app.connect")).toHaveLength(1),
    );
    view.unmount();
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(view.runnerHost.openedExternalLinks).toEqual([]);
  });

  it("does not open Atlassian's page if the account switches while Connect is held", async () => {
    setMobileApp(true);
    const world = worldAt("none");
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [],
      jiraApp: (request) => {
        const answer = world.answer(request);
        if (request.op !== "jira-app.connect" || answer === null) return answer;
        return gate.promise.then(() => answer);
      },
    });
    const view = mount(server, EDITABLE);

    await pressConnectJira();
    await waitFor(() =>
      expect(opsOf(server, "jira-app.connect")).toHaveLength(1),
    );
    signOut();
    signIn("user-2");
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(view.runnerHost.openedExternalLinks).toEqual([]);
  });

  it("sends no jira-app.connect when edit rights are lost during picture upload", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [],
      pictureStageGate: gate.promise,
      jiraApp: (request) => worldAt("none").answer(request),
    });
    const options = { ...EDITABLE, pictureRoutes: true };
    const view = mount(server, options);

    await pressConnectJira();
    await waitFor(() => expect(opsOf(server, "picture.stage")).toHaveLength(1));
    view.rerender({ ...options, canEdit: false }, server);
    act(() => gate.resolve());

    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "jira-app.connect")).toEqual([]);
    expect(opsOf(server, "picture.update")).toEqual([]);
  });
});

describe("saying which Jira is theirs", () => {
  it("connects the one site it was installed in", async () => {
    const server = serverFor(worldAt("confirm"));
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(
      "Installed in acme.atlassian.net. Is this your Jira?",
    );

    await user.click(buttonNamed("Yes, connect"));

    await screen.findByText(CONNECTED);
    expect(opsOf(server, "jira-app.confirm")).toEqual([
      {
        op: "jira-app.confirm",
        write: { ...BOT, installKey: JIRA_APP_KEY, siteUrl: SITE },
      },
    ]);
  });

  it("lists several sites and connects the one pressed", async () => {
    const server = serverFor(worldAt("confirm-several"));
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText("Installed in several Jiras. Which is yours?");
    expect(screen.queryByRole("button", { name: "Yes, connect" })).toBeNull();
    expect(buttonNamed("Connect acme.atlassian.net")).not.toBeNull();

    await user.click(buttonNamed("Connect acme-labs.atlassian.net"));

    await screen.findByText(CONNECTED);
    expect(
      opsOf(server, "jira-app.confirm").map(({ write }) => write.siteUrl),
    ).toEqual([SECOND_SITE]);
  });

  it("offers the sites to choose from after a failed confirm", async () => {
    const world = worldAt("confirm");
    const server = createServer({
      channels: [],
      jiraApp: (request) =>
        request.op === "jira-app.confirm"
          ? Promise.resolve({ kind: "unavailable" })
          : world.answer(request),
    });
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Yes, connect" }),
    );

    await screen.findByText("Couldn't connect. Try again.");
    expect(buttonNamed("Connect acme.atlassian.net")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Yes, connect" })).toBeNull();
  });

  it("clears a failed Cancel once the bot moves from install to confirm", async () => {
    const world = worldAt("install");
    const server = createServer({
      channels: [],
      jiraApp: (request) =>
        request.op === "jira-app.disconnect"
          ? Promise.resolve({ kind: "unavailable" })
          : world.answer(request),
    });
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(INSTALL);

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Cancel" }));
    await screen.findByText("Couldn't disconnect. Try again.");

    world.move(NAME, "confirm");
    windowFocused();

    await screen.findByText(
      "Installed in acme.atlassian.net. Is this your Jira?",
    );
    expect(buttonNamed("Yes, connect")).not.toBeNull();
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });

  it("keeps the site address visible alongside Couldn't disconnect when Cancel fails on confirm", async () => {
    const world = worldAt("confirm");
    const server = createServer({
      channels: [],
      jiraApp: (request) =>
        request.op === "jira-app.disconnect"
          ? Promise.resolve({ kind: "unavailable" })
          : world.answer(request),
    });
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(
      "Installed in acme.atlassian.net. Is this your Jira?",
    );

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Cancel" }));

    await screen.findByText("Couldn't disconnect. Try again.");
    expect(screen.getByText("acme.atlassian.net")).not.toBeNull();
    expect(buttonNamed("Connect acme.atlassian.net")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Yes, connect" })).toBeNull();
  });
});

describe("a bot in Jira", () => {
  it("shows its name, and four things to do", async () => {
    const server = serverFor(worldAt("connected"));
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(CONNECTED);

    expect(menuLabels(await openMenu(user))).toEqual([
      `Copy @${NAME}`,
      "Open Jira",
      "Open Jira's apps",
      "Remove from Jira",
    ]);
  });

  it("adds the site where the environment has bots in two Jiras", async () => {
    const world = worldAt("connected");
    world.move("Reviewer", "connected");
    const other = world.bots.find(({ title }) => title === "Reviewer");
    if (other?.jiraApp.state !== "connected") throw new Error("no other bot");
    other.jiraApp = { ...other.jiraApp, siteUrl: SECOND_SITE };
    mount(serverFor(world), EDITABLE);

    await screen.findByText(`@${NAME} · acme.atlassian.net`);
  });

  it.each([
    {
      says: ", and new issues in Support stop",
      rows: [
        jiraTrigger("running", "project:1", ["issue.created", "mention"], {}),
        jiraTrigger("paused", "project:2", ["issue.assigned"], {
          paused: true,
        }),
        jiraTrigger("elsewhere", "project:2", ["issue.transitioned"], {
          installKey: SHARED_INSTALL,
        }),
      ],
    },
    {
      says: ", and assigned issues in all projects stop",
      rows: [jiraTrigger("all", ALL_SCOPE, ["issue.assigned"], {})],
    },
    {
      says: ", and 1 trigger stops",
      rows: [jiraTrigger("unread", "project:9", ["issue.created"], {})],
    },
    {
      says: ", and new issues and status changes in Support stop",
      rows: [
        jiraTrigger(
          "both",
          "project:1",
          ["issue.created", "issue.transitioned"],
          {},
        ),
      ],
    },
  ])("says on Remove what stops: '$says'", async ({ says, rows }) => {
    const server = serverFor(worldAt("connected"));
    server.state.bindings = rows;
    server.state.optionsByProvider = {
      jira: { root: [{ key: "project:1", label: "Support" }] },
    };
    const view = mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(CONNECTED);
    await openMenu(user);
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from Jira" }),
    );
    const asked = await screen.findByRole("dialog");
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    await waitFor(() => {
      expect(asked.textContent).toContain(`Jira now${says}. Its name`);
    });
  });

  it("is removed only after it is asked", async () => {
    const server = serverFor(worldAt("connected"));
    mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(CONNECTED);
    await openMenu(user);

    await user.click(
      screen.getByRole("menuitem", { name: "Remove from Jira" }),
    );
    const asked = await screen.findByRole("dialog", {
      name: `Remove ${NAME} from Jira?`,
    });
    expect(opsOf(server, "jira-app.disconnect")).toEqual([]);
    await user.click(within(asked).getByRole("button", { name: "Remove" }));

    await screen.findByRole("button", { name: "Add to Jira" });
    expect(opsOf(server, "jira-app.disconnect")).toEqual([DISCONNECT]);
  });

  it("sends one disconnect and keeps RemoveJiraAppDialog open until it resolves", async () => {
    const world = worldAt("connected");
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [],
      jiraApp: (request) => {
        const answer = world.answer(request);
        if (request.op !== "jira-app.disconnect" || answer === null)
          return answer;
        return gate.promise.then(() => answer);
      },
    });
    const view = mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(CONNECTED);
    await openMenu(user);
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from Jira" }),
    );
    const asked = await screen.findByRole("dialog", {
      name: `Remove ${NAME} from Jira?`,
    });
    const remove = within(asked).getByRole("button", { name: "Remove" });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(remove);
        fireEvent.click(remove);
        await Promise.resolve();
      });
    });

    await waitFor(() =>
      expect(opsOf(server, "jira-app.disconnect")).toHaveLength(1),
    );
    expect(
      screen.getByRole("dialog", { name: `Remove ${NAME} from Jira?` }),
    ).not.toBeNull();

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("button", { name: "Add to Jira" });
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "jira-app.disconnect")).toEqual([DISCONNECT]);
  });

  async function failRemoveOnConnected() {
    const world = worldAt("connected");
    const server = createServer({
      channels: [],
      jiraApp: (request) =>
        request.op === "jira-app.disconnect"
          ? Promise.resolve({ kind: "unavailable" })
          : world.answer(request),
    });
    const view = mount(server, EDITABLE);
    const user = userEvent.setup();
    await screen.findByText(CONNECTED);
    await openMenu(user);
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from Jira" }),
    );
    const asked = await screen.findByRole("dialog", {
      name: `Remove ${NAME} from Jira?`,
    });
    await user.click(within(asked).getByRole("button", { name: "Remove" }));
    const retry = within(asked).getByRole("button", { name: "Remove" });
    await within(asked).findByText("Couldn't remove it. Try again.");
    expect(document.activeElement).toBe(retry);
    await user.click(retry);
    await waitFor(() =>
      expect(opsOf(server, "jira-app.disconnect")).toHaveLength(2),
    );
    await within(asked).findByText("Couldn't remove it. Try again.");
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await screen.findByText("Couldn't disconnect. Try again.");
    return { world, server, view, user };
  }

  it("shows Dismiss after Remove fails on connected, and restores @Triage on press", async () => {
    const { user } = await failRemoveOnConnected();
    expect(screen.queryByText(CONNECTED)).toBeNull();

    await user.click(buttonNamed("Dismiss"));

    await screen.findByText(CONNECTED);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });

  it("clears a failed Remove when Edit Bot remounts on the same QueryClient", async () => {
    const { server, view } = await failRemoveOnConnected();
    view.unmount();

    render(
      <HarnessTree
        queryClient={view.queryClient}
        server={server}
        options={EDITABLE}
        runnerHost={view.runnerHost}
      />,
    );

    await screen.findByText(CONNECTED);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });

  it("clears a failed Remove when the bot moves to a new installKey", async () => {
    const { world, view } = await failRemoveOnConnected();
    const bot = world.bots.find(({ title }) => title === NAME);
    if (bot?.jiraApp.state !== "connected") throw new Error("not connected");
    bot.jiraApp = {
      ...bot.jiraApp,
      installKey: "88888888-8888-4888-8888-888888888888",
    };

    await act(() => view.queryClient.invalidateQueries());

    await screen.findByText(CONNECTED);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });
});

describe("a bot Jira would not take", () => {
  it.each<[JiraAppRefusal, string, string | null]>([
    ["app_limit", "Traycer can't add another bot to Jira right now", null],
    ["name_unusable", "This name can't be shown in Jira", null],
    ["not_added", "Couldn't add it to Jira", "Try again"],
    ["removed_in_jira", "Removed in Jira", "Add again"],
  ])("says why after %s until dismissed", async (refusal, line, again) => {
    const server = serverFor(worldAt(refusal));
    mount(server, EDITABLE);
    const user = userEvent.setup();

    await screen.findByText(line);
    const offered = ["Try again", "Add again"].filter(
      (name) => screen.queryByRole("button", { name }) !== null,
    );
    expect(offered).toEqual(again === null ? [] : [again]);
    await user.click(buttonNamed("Dismiss"));

    await screen.findByRole("button", { name: "Add to Jira" });
    expect(screen.queryByText(line)).toBeNull();
  });

  it("keeps a removal dismissed until the bot has been in Jira again", async () => {
    const world = worldAt("removed_in_jira");
    const view = mount(serverFor(world), EDITABLE);
    const user = userEvent.setup();
    await screen.findByText("Removed in Jira");
    await user.click(buttonNamed("Dismiss"));
    await screen.findByRole("button", { name: "Add to Jira" });

    // The server still says it was removed.
    await act(() => view.queryClient.invalidateQueries());
    expect(screen.queryByText("Removed in Jira")).toBeNull();

    world.move(NAME, "connected");
    await act(() => view.queryClient.invalidateQueries());
    await screen.findByText(CONNECTED);

    world.move(NAME, "removed_in_jira");
    await act(() => view.queryClient.invalidateQueries());
    await screen.findByText("Removed in Jira");
  });
});

describe("someone who can't edit the bot", () => {
  it.each([
    { state: "install", line: "Waiting for a Jira admin" },
    { state: "connected", line: CONNECTED },
  ])("sees where it stands at $state, and can end nothing", async (row) => {
    const server = serverFor(worldAt(row.state));
    mount(server, { ...EDITABLE, canEdit: false });
    const user = userEvent.setup();
    await screen.findByText(row.line);

    for (const name of [
      "Open Atlassian's page",
      "Open again",
      "Cancel",
      "Remove",
    ])
      expect(screen.queryByRole("button", { name })).toBeNull();
    if (row.state === "install") {
      expect(
        screen.queryByRole("button", { name: "More for Jira" }),
      ).toBeNull();
      return;
    }
    expect(menuLabels(await openMenu(user))).not.toContain("Remove from Jira");
  });

  it.each(["install", "confirm"] as const)(
    "shows Waiting for a Jira admin and keeps only Cancel on a removed sandbox at %s",
    async (state) => {
      const server = serverFor(worldAt(state));
      mount(server, { ...EDITABLE, sandboxRemoved: true });
      const user = userEvent.setup();

      await screen.findByText("Waiting for a Jira admin");
      expect(screen.queryByText(INSTALL)).toBeNull();
      expect(
        screen.queryByText(
          "Installed in acme.atlassian.net. Is this your Jira?",
        ),
      ).toBeNull();
      for (const name of ["Open Atlassian's page", "Yes, connect"])
        expect(screen.queryByRole("button", { name })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Connect acme.atlassian.net" }),
      ).toBeNull();
      expect(menuLabels(await openMenu(user))).toEqual(["Cancel"]);
    },
  );
});

describe("a bot on today's Jira connection", () => {
  it("retries the shared Jira mention while installing the own app", async () => {
    const server = serverFor(worldAt("none"));
    sharedConnection(server, true);
    const { queryClient } = mount(server, EDITABLE);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Give it its own name" }),
    );
    await screen.findByText(INSTALL);
    await screen.findByRole("switch", { name: "Jira" });
    server.state.mentions = [];
    server.state.mentionsFailed = ["jira"];
    await act(() => queryClient.invalidateQueries());
    await waitFor(() =>
      expect(screen.queryByRole("switch", { name: "Jira" })).toBeNull(),
    );
    expect(screen.getByText(INSTALL)).toBeTruthy();
    expect(screen.getByText("Couldn't load Jira.")).toBeTruthy();
    const own = opsOf(server, "jira-app.get").length;
    sharedConnection(server, true);
    server.state.mentionsFailed = [];
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("switch", { name: "Jira" });
    expect(opsOf(server, "jira-app.get")).toHaveLength(own);
    expect(screen.getByText(INSTALL)).toBeTruthy();
  });

  it("keeps that row until its own name is connected", async () => {
    const world = worldAt("none");
    const server = serverFor(world);
    sharedConnection(server, true);
    mount(server, EDITABLE);
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Give it its own name" }),
    );
    await screen.findByText(INSTALL);
    expect(opsOf(server, "jira-app.connect")).toEqual([
      { op: "jira-app.connect", bot: BOT },
    ]);
    expect(isChecked(screen.getByRole("switch", { name: "Jira" }))).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Give it its own name" }),
    ).toBeNull();

    world.move(NAME, "connected");
    sharedConnection(server, false);
    windowFocused();

    await screen.findByText(CONNECTED);
    await waitFor(() => {
      expect(screen.queryByRole("switch", { name: "Jira" })).toBeNull();
    });
  });
});

/** Moves the fake clock, with the reads it lets through. */
async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

function reads(server: Server): number {
  return opsOf(server, "jira-app.get").length;
}

describe("watching a row that waits", () => {
  it("looks every 3 seconds, for 15 minutes, and again on focus", async () => {
    vi.useFakeTimers();
    const server = serverFor(worldAt("install"));
    mount(server, EDITABLE);
    await advance(0);
    expect(screen.getByText(INSTALL)).not.toBeNull();
    const first = reads(server);

    await advance(2_999);
    expect(reads(server)).toBe(first);
    await advance(1);
    expect(reads(server)).toBe(first + 1);

    vi.setSystemTime(Date.now() + 15 * 60_000);
    // The read already due still goes; it is the last.
    await advance(3_000);
    const last = reads(server);
    await advance(60_000);
    expect(reads(server)).toBe(last);

    windowFocused();
    await advance(0);
    expect(reads(server)).toBe(last + 1);
  });

  it("stops once the bot is connected", async () => {
    vi.useFakeTimers();
    const world = worldAt("install");
    const server = serverFor(world);
    mount(server, EDITABLE);
    await advance(0);
    expect(screen.getByText(INSTALL)).not.toBeNull();

    world.move(NAME, "connected");
    await advance(3_000);
    await advance(1);
    expect(screen.getByText(CONNECTED)).not.toBeNull();
    const after = reads(server);
    await advance(30_000);
    windowFocused();
    await advance(0);

    expect(reads(server)).toBe(after);
  });
});
