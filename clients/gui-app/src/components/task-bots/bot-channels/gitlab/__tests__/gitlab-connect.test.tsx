import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CONNECTOR_APPS, setConnectorApp } from "@/__tests__/connector-user";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  CONNECTED as CONNECTED_SERVICE,
  GITLAB_CONNECTED,
  gitlabService,
} from "@/components/settings/environment/__tests__/environment-connectors-gitlab-projects-support";
import { CONNECTOR_SERVICES_PATH } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  mountConnectorReturns,
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import {
  BOT,
  connectRequests,
  createServer,
  type HarnessOptions,
  type Server,
  EDITABLE,
  GITLAB_CONNECTION,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setupBotChannelsHooks } from "../../__tests__/bot-channels-support";
import { GITLAB_EVENTS } from "./gitlab-test-support";

/** Whether the bot's computer has said which environment it is in. */
const computer = vi.hoisted(() => ({ placed: true }));
/** Whether the environments can be read. */
const environmentList = { fails: false };

// No computer runs here, so what it says is each test's to choose.
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: computer.placed ? "env-a" : null,
    resolved: computer.placed,
    failed: false,
    local: false,
    retry: () => {},
  }),
}));

setupBotChannelsHooks();

beforeEach(() => {
  computer.placed = true;
  environmentList.fails = false;
});

const OTHER_BOT: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-2",
  botChatId: "chat-2",
};
const NOT_CONNECTED: GitlabBotResponse = { connection: null, bot: null };
const CONNECTED: GitlabBotResponse = {
  connection: GITLAB_CONNECTED,
  bot: null,
};

interface Setup {
  /** What the return capability read says about putting a bot on by itself. */
  readonly startsForBot: boolean;
  readonly role: "editor" | "viewer";
  readonly afterApproval?: GitlabBotResponse;
  readonly onConnect?: HarnessOptions["onConnect"];
}

/** A bot's settings over a GitLab nobody has connected, under the real returns. */
async function setup({ startsForBot, role, onConnect, afterApproval }: Setup) {
  const harness = mountSignedInTeamPage(poolSource(role), {
    "environment.list": () => {
      if (environmentList.fails) throw new Error("down");
      return {
        environments: [
          {
            environmentId: "env-a",
            ownerKind: "organization",
            ownerId: "team-a",
            roomId: "room-a",
            label: "Acme",
            effectiveRole: role,
            kind: "team",
            hostCount: 1,
            providerHandle: "handle-a",
          },
        ],
      };
    },
  });
  const bots = createServer({
    channels: [],
    descriptors: [GITLAB_EVENTS],
    gitlab: NOT_CONNECTED,
    mayChange: role !== "viewer",
  });
  const unconnected = {
    ...gitlabService({ tools: false, events: false, ended: false }),
    tools: null,
  };
  let services = [unconnected];
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    wireJson(200, { connectors: services }),
  );
  const { wire, runtime } = await mountConnectorReturns(harness, {
    capabilities: () =>
      wireJson(200, {
        version: 1,
        providers: ["gitlab"],
        fixedMcpCatalogueIds: [],
        ...(startsForBot ? { startsForBot: true } : {}),
      }),
    attempt: (call, operation) => {
      if (operation !== "redeem") return null;
      const connected = {
        ...gitlabService({ ...CONNECTED_SERVICE, tools: false }),
        tools: null,
      };
      services = [connected];
      bots.state.gitlab = afterApproval ?? CONNECTED;
      return wireEnvelope(
        call,
        {
          kind: "connected",
          actionSnapshot: connected.actionSnapshot,
          githubLink: null,
        },
        WIRE_PHASE_ID,
      );
    },
  });

  /** Opens one bot's settings; answers how to close them. */
  function open(bot: ConnectorBotKey) {
    return openOn(bot, EDITABLE.hostId);
  }

  /** The same for a bot whose computer is `hostId`. */
  function openOn(bot: ConnectorBotKey, hostId: string) {
    const view = render(
      <HarnessTree
        queryClient={harness.queryClient}
        server={bots}
        options={{ ...EDITABLE, bot, hostId, ...(onConnect && { onConnect }) }}
        runnerHost={harness.runnerHost}
      />,
      { wrapper: harness.Wrapper },
    );
    return () => view.unmount();
  }

  /** The browser comes back from the approval it was opened for. */
  function approve(): void {
    const attemptId = wire.prepares()[0]?.attemptId;
    if (typeof attemptId !== "string") throw new Error("no attempt prepared");
    act(() => runtime.receive({ attemptId, receipt: "A".repeat(43) }));
  }

  return { harness, bots, wire, runtime, open, openOn, approve };
}

async function pressAdd(user: UserEvent): Promise<void> {
  const tile = await screen.findByRole("button", { name: "Add to GitLab" });
  await waitFor(() => expect(tile).toHaveProperty("disabled", false));
  await user.click(tile);
}

function added(bots: Server) {
  return opsOf(bots, "gitlab.add").map(({ write }) => write);
}

function addOf(bot: ConnectorBotKey) {
  return { ...bot, installKey: GITLAB_CONNECTED.installKey };
}

describe("connecting GitLab from a bot's settings", () => {
  it.each(CONNECTOR_APPS)(
    "starts approval for this bot when the server can add it in %s",
    async (app) => {
      setConnectorApp(app);
      const { wire, runtime, open } = await setup({
        startsForBot: true,
        role: "editor",
      });
      const user = userEvent.setup();
      open(BOT);

      await pressAdd(user);

      await waitFor(() => expect(runtime.opened).toHaveLength(1));
      expect(wire.starts().map(({ body }) => body.forBot)).toEqual([BOT]);
      expect(
        await screen.findByText("Finish connecting in your browser"),
      ).toBeTruthy();
      expect(
        screen.queryAllByRole("textbox", { name: "Return code" }),
      ).toHaveLength(app === "website" ? 1 : 0);
      expect(
        screen.getByRole("button", { name: "Having trouble?" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    },
  );

  it("names no bot to a server that doesn't say it can", async () => {
    const { wire, runtime, open } = await setup({
      startsForBot: false,
      role: "editor",
    });
    const user = userEvent.setup();
    open(BOT);

    await pressAdd(user);

    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    expect(wire.starts()).toHaveLength(1);
    expect(wire.starts()[0]?.body).not.toHaveProperty("forBot");
  });

  it("adds the bot when the approval ends, though its settings were closed", async () => {
    const { bots, runtime, open, approve } = await setup({
      startsForBot: false,
      role: "editor",
    });
    const user = userEvent.setup();
    const close = open(BOT);
    await pressAdd(user);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    close();
    expect(added(bots)).toEqual([]);

    approve();

    await waitFor(() => expect(added(bots)).toEqual([addOf(BOT)]));
  });

  it("only refreshes when a teammate connects before the Settings visit returns", async () => {
    computer.placed = false;
    let settingsConnected: (() => void) | undefined;
    const { bots, open } = await setup({
      startsForBot: false,
      role: "editor",
      onConnect: (_provider, connected) => {
        settingsConnected = connected;
      },
    });
    open(BOT);
    await pressAdd(userEvent.setup());
    expect(connectRequests).toEqual(["gitlab"]);

    const reads = opsOf(bots, "gitlab.get").length;
    bots.state.gitlab = CONNECTED;
    if (!settingsConnected) throw new Error("missing Settings visit");
    act(settingsConnected);

    await waitFor(() =>
      expect(opsOf(bots, "gitlab.get").length).toBeGreaterThan(reads),
    );
    expect(added(bots)).toEqual([]);
  });

  it("refuses to add the bot if the account changes after the approval was verified", async () => {
    const { bots, runtime, open, approve } = await setup({
      startsForBot: false,
      role: "editor",
      afterApproval: {
        connection: {
          ...GITLAB_CONNECTION,
          account: "teammate",
        },
        bot: null,
      },
    });
    open(BOT);
    await pressAdd(userEvent.setup());
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    approve();

    await screen.findByText("Couldn't add to GitLab");
    expect(added(bots)).toEqual([]);
  });

  it("adds nothing when the approval is cancelled", async () => {
    const { bots, wire, runtime, open } = await setup({
      startsForBot: false,
      role: "editor",
    });
    const user = userEvent.setup();
    open(BOT);
    await pressAdd(user);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    await user.click(await screen.findByRole("button", { name: "Cancel" }));

    await screen.findByRole("button", { name: "Add to GitLab" });
    expect(wire.attemptCalls().map(({ operation }) => operation)).toContain(
      "cancel",
    );
    expect(added(bots)).toEqual([]);
  });

  it("joins the open approval from a second bot, and adds both", async () => {
    const { bots, runtime, open, approve } = await setup({
      startsForBot: false,
      role: "editor",
    });
    const user = userEvent.setup();
    const close = open(BOT);
    await pressAdd(user);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    close();
    open(OTHER_BOT);

    await pressAdd(user);
    await screen.findByText("Finish connecting in your browser");
    approve();

    await waitFor(() =>
      expect(added(bots)).toEqual([addOf(BOT), addOf(OTHER_BOT)]),
    );
    expect(runtime.opened).toHaveLength(1);
  });

  it("opens Connectors for somebody who may not change connectors", async () => {
    const { wire, runtime, open } = await setup({
      startsForBot: true,
      role: "viewer",
    });
    const user = userEvent.setup();
    open(BOT);

    await pressAdd(user);

    expect(connectRequests).toEqual(["gitlab"]);
    expect(wire.prepares()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it("opens GitLab's page when shown again soon after the environments couldn't be read", async () => {
    const { harness, runtime, open } = await setup({
      startsForBot: true,
      role: "editor",
    });
    const user = userEvent.setup();
    const { queryClient } = harness;
    await queryClient.cancelQueries();
    queryClient.clear();
    environmentList.fails = true;
    const close = open(BOT);
    const key = settingsEnvironmentListKey(
      TEAM_TEST_VIEWER,
      useAuthStore.getState().shareableTeams,
    );
    await waitFor(() =>
      expect(queryClient.getQueryState(key)?.status).toBe("error"),
    );
    close();

    environmentList.fails = false;
    open(BOT);
    await pressAdd(user);

    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    expect(connectRequests).toEqual([]);
  });

  // The harness's directory does not list the computer of `EDITABLE`.
  it("opens Connectors for a bot whose computer can't be reached", async () => {
    computer.placed = false;
    const { wire, runtime, open } = await setup({
      startsForBot: true,
      role: "editor",
    });
    const user = userEvent.setup();
    open(BOT);

    await pressAdd(user);

    expect(connectRequests).toEqual(["gitlab"]);
    expect(wire.prepares()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it("holds the tile while a computer that can be reached says where it is", async () => {
    computer.placed = false;
    const { harness, openOn } = await setup({
      startsForBot: true,
      role: "editor",
    });
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "environment.status",
    ]);
    onTestFinished(resetNegotiatedManifests);
    openOn(BOT, mockLocalHostEntry.hostId);

    const tile = await screen.findByRole("button", { name: "Add to GitLab" });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(tile).toHaveProperty("disabled", true);
  });
});
