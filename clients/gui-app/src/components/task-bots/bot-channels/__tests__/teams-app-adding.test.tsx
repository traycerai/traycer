// First: it replaces the environment's cloud before anything loads it.
import {
  CONNECTED,
  LINK,
  BOT_ADDRESS,
  OPTIONS,
  NOT_CONNECTED,
  NONE_FULL,
  NONE_EACH,
  ASKED,
  answered,
  openWith,
  cloud,
  environmentId,
  open,
  teamsServer,
  readAgain,
  connectTeams,
  pressTeams,
  choose,
  teamBox,
  writes,
  ENGINEERING,
  MARKETING,
  waitForTeams,
} from "@/components/task-bots/bot-channels/__tests__/teams-app-support";
import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import {
  CONNECTOR_APPS,
  setConnectorApp,
  setupConnectorUser,
} from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import {
  INSTALL_KEY,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import {
  BOT,
  mount,
  opsOf,
  statusLine,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

describe("adding a bot with full access", () => {
  it("announces setup after creation whenever every team is still adding the bot", async () => {
    const note =
      "Teams is still setting up this bot. This can take a few hours.";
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
    const view = openWith(server, { ...OPTIONS, pictureRoutes: true });

    await pressTeams(user);
    await user.click(await teamBox(ENGINEERING.name));
    await user.click(screen.getByRole("button", { name: "Add" }));

    await screen.findByText("Adding @Reviewer");
    // The row says so at once; the teams go out once the picture has.
    await waitForTeams(() =>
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
      ]),
    );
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
  it.each(CONNECTOR_APPS)(
    "starts full approval and ends it with Cancel in %s",
    async (app) => {
      setConnectorApp(app);
      const server = teamsServer(NOT_CONNECTED, {});
      const user = setupConnectorUser();
      open(server);

      await pressTeams(user);
      await screen.findByRole("button", { name: "Having trouble?" });
      expect(
        screen.queryAllByRole("textbox", { name: "Return code" }),
      ).toHaveLength(app === "website" ? 1 : 0);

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
    },
  );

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
