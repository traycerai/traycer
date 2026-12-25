import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  CONNECTED as CONNECTED_SERVICE,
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
  mountSignedInTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import {
  BOT,
  createServer,
  type Server,
  EDITABLE,
  GITLAB_CONNECTION,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "../../__tests__/bot-channels-support";
import { GITLAB_EVENTS } from "./gitlab-test-support";

// The bot's computer says which environment it is in; no computer runs here.
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: "env-a",
    resolved: true,
    failed: false,
    local: false,
    retry: () => {},
  }),
}));

setupBotChannelsHooks();

const OTHER_BOT: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-2",
  botChatId: "chat-2",
};
const NOT_CONNECTED: GitlabBotResponse = { connection: null, bot: null };
const CONNECTED: GitlabBotResponse = {
  connection: GITLAB_CONNECTION,
  bot: null,
};

interface Setup {
  /** What the return capability read says about putting a bot on by itself. */
  readonly startsForBot: boolean;
  readonly role: "editor" | "viewer";
}

/** A bot's settings over a GitLab nobody has connected, under the real returns. */
async function setup({ startsForBot, role }: Setup) {
  const harness = mountSignedInTeamPage(poolSource(role), {
    "environment.list": () => ({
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
    }),
  });
  const bots = createServer({
    channels: [],
    descriptors: [GITLAB_EVENTS],
    gitlab: NOT_CONNECTED,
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
      bots.state.gitlab = CONNECTED;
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
    const view = render(
      <HarnessTree
        queryClient={harness.queryClient}
        server={bots}
        options={{ ...EDITABLE, bot }}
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

  return { harness, bots, wire, runtime, open, approve };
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
  return { ...bot, installKey: GITLAB_CONNECTION.installKey };
}

describe("connecting GitLab from a bot's settings", () => {
  it("starts the approval for this bot when the server can put it on by itself", async () => {
    const { wire, runtime, open } = await setup({
      startsForBot: true,
      role: "editor",
    });
    const user = userEvent.setup();
    open(BOT);

    await pressAdd(user);

    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    expect(wire.starts().map(({ body }) => body.forBot)).toEqual([BOT]);
    expect(await screen.findByText("Waiting for GitLab")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Having trouble?" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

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
    await screen.findByText("Waiting for GitLab");
    approve();

    await waitFor(() =>
      expect(added(bots)).toEqual([addOf(BOT), addOf(OTHER_BOT)]),
    );
    expect(runtime.opened).toHaveLength(1);
  });

  it("offers a disabled tile to somebody who may not change connectors", async () => {
    const { harness, open } = await setup({
      startsForBot: true,
      role: "viewer",
    });
    open(BOT);

    const tile = await screen.findByRole("button", { name: "Add to GitLab" });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(tile).toHaveProperty("disabled", true);
  });
});
