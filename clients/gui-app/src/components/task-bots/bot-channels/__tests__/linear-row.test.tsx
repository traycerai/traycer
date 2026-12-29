/**
 * Linear in a bot's Channels: its row and its tile. Over the fake connector
 * server.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { botConnectorSettingsViaHttp } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  connectRequests,
  createServer,
  mountInTask,
  opsOf,
  slackService,
  sectionLoaded,
  UNCONNECTED_GITHUB,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ADDED,
  ENGINEERING,
  EVERYWHERE,
  HANDLE,
  NOT_INSTALLED,
  linearApp,
  linearAppNone,
  linearNameServer,
  linearServer,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import { placesPage } from "./bot-places-fixtures";
import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import {
  writeText,
  mountReviewer,
  show,
  openPanel,
  openMenu,
  rowWith,
} from "./linear-row-support";

describe("Linear's row", () => {
  it("keeps the approval request on a paused bot and offers Resume in its menu", async () => {
    const server = linearServer({
      ...ADDED,
      app: {
        linearApp: rowWith("needs_approval", "Reviewer", [
          "approve",
          "disconnect",
        ]),
      },
    });
    server.state.places = placesPage({
      paused: { at: "2026-12-20T10:00:00.000Z", byName: "Ana" },
      canEdit: true,
    });
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Linear settings" });
    expect(
      screen.getByText("@Reviewer · new name needs approval"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Resume in Linear" }));
    await waitFor(() =>
      expect(opsOf(server, "places.pause")[0]?.write).toMatchObject({
        provider: "linear",
        paused: false,
      }),
    );
  });

  it("offers Change name between Copy and Remove for a connected workspace", async () => {
    const user = userEvent.setup();
    const server = linearNameServer(ADDED, "Reviewer");
    mountReviewer(server, EDITABLE);
    await screen.findByText(HANDLE);
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );

    openMenu();
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent.trim()),
    ).toEqual(["Copy @Reviewer", "Change name", "Remove from Linear"]);

    await user.click(
      within(menu).getByRole("menuitem", { name: "Change name" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Name in Linear",
    });
    const input = within(dialog).getByRole("textbox", {
      name: "Name in Linear",
    });
    await user.clear(input);
    await user.type(input, "Triage Assistant");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "service-name.update")).toMatchObject([
        {
          write: {
            ...BOT,
            provider: "linear",
            installKey: server.state.linearApp.linearApp.ref?.installKey,
            version: "linear-name-v1",
            name: "Triage Assistant",
          },
        },
      ]),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Name in Linear" }),
      ).toBeNull(),
    );
  });

  it("resets the Linear name to follow the bot title", async () => {
    const server = linearNameServer(ADDED, "Triage Assistant");
    mountReviewer(server, EDITABLE);
    await screen.findByText(HANDLE);
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );
    openMenu();
    await userEvent
      .setup()
      .click(await screen.findByRole("menuitem", { name: "Change name" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Name in Linear",
    });
    await userEvent
      .setup()
      .click(
        within(dialog).getByRole("button", { name: "Use the bot’s name" }),
      );
    await waitFor(() =>
      expect(opsOf(server, "service-name.update")).toMatchObject([
        {
          write: { provider: "linear", version: "linear-name-v1", name: null },
        },
      ]),
    );
  });

  it("keeps the full Linear draft on a UTF-16 length refusal", async () => {
    const user = userEvent.setup();
    const server = linearNameServer(ADDED, "Reviewer");
    server.state.serviceNameUpdateFailure = {
      kind: "service_name_refused",
      code: "SERVICE_NAME_INVALID",
    };
    mountReviewer(server, EDITABLE);
    await screen.findByText(HANDLE);
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );
    openMenu();
    await user.click(
      await screen.findByRole("menuitem", { name: "Change name" }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "Name in Linear" }),
    );
    const input = dialog.getByRole("textbox", { name: "Name in Linear" });
    const draft = "a".repeat(47) + "😀";
    fireEvent.change(input, { target: { value: draft } });
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      await dialog.findByText("Linear allows 48 characters."),
    ).toBeTruthy();
    expect(dialog.getByDisplayValue(draft)).toBe(input);
    expect(opsOf(server, "service-name.update")).toMatchObject([
      { write: { name: draft } },
    ]);
  });

  it("refreshes Linear after closing a failed rename so Approve appears", async () => {
    const user = userEvent.setup();
    const server = linearNameServer(ADDED, "Reviewer");
    server.state.serviceNameUpdateFailure = { kind: "unavailable" };
    server.state.onServiceNameUpdateFailure = () => {
      server.state.linearApp = {
        linearApp: rowWith("needs_approval", "Reviewer", [
          "approve",
          "disconnect",
        ]),
      };
    };
    const { runnerHost } = mountReviewer(server, EDITABLE);
    await screen.findByText(HANDLE);
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );

    openMenu();
    await user.click(
      await screen.findByRole("menuitem", { name: "Change name" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Name in Linear",
    });
    const input = within(dialog).getByRole("textbox", {
      name: "Name in Linear",
    });
    await user.clear(input);
    await user.type(input, "Triage Assistant");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).not.toBeNull();

    act(() =>
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await screen.findByText("Approve");
    expect(screen.getByDisplayValue("Triage Assistant")).toBe(input);
    expect(screen.getByRole("alert")).toBeTruthy();
    for (const name of ["Save", "Use the bot’s name"]) {
      expect(
        within(dialog).getByRole("button", { name }).matches(":disabled"),
      ).toBe(true);
    }
    const readsBeforeClose = opsOf(server, "linear-app.get").length;
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Name in Linear" }),
      ).toBeNull(),
    );
    await screen.findByRole("button", { name: "Approve" });
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(
      readsBeforeClose,
    );
  });

  it("drops a cached Linear name action after a 400 read and keeps Copy and Remove", async () => {
    const server = linearNameServer(ADDED, "Reviewer");
    const { queryClient } = mountReviewer(server, EDITABLE);
    await screen.findByText(HANDLE);
    openMenu();
    await screen.findByRole("menuitem", { name: "Change name" });
    await userEvent.setup().keyboard("{Escape}");
    const send = server.client.send.bind(server.client);
    const older = vi.fn(() => Promise.resolve({ status: 400, text: "{}" }));
    vi.spyOn(server.client, "send").mockImplementation((request, origin) =>
      request.op === "service-name.get"
        ? botConnectorSettingsViaHttp(
            "https://example.test",
            "test",
            null,
            older,
            request,
          )
        : send(request, origin),
    );
    await act(async () => {
      await queryClient.refetchQueries({ type: "active" });
    });
    expect(older).toHaveBeenCalled();
    openMenu();
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Copy @Reviewer" })).toBeTruthy();
    expect(
      menu.getByRole("menuitem", { name: "Remove from Linear" }),
    ).toBeTruthy();
    expect(menu.queryByRole("menuitem", { name: "Change name" })).toBeNull();
  });

  it("keeps the existing menu when the service name route answers with 404", async () => {
    const server = linearNameServer(ADDED, null);
    mountReviewer(server, EDITABLE);
    await screen.findByText(HANDLE);
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );
    openMenu();
    const menu = await screen.findByRole("menu");
    expect(
      within(menu).queryByRole("menuitem", { name: "Change name" }),
    ).toBeNull();
    expect(
      within(menu).getByRole("menuitem", { name: "Remove from Linear" }),
    ).not.toBeNull();
  });

  it("removes the name action when a connected workspace needs approval", async () => {
    const server = linearNameServer(ADDED, "Reviewer");
    const { runnerHost } = mountReviewer(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );
    server.state.linearApp = {
      linearApp: rowWith("needs_approval", "Reviewer", [
        "approve",
        "disconnect",
      ]),
    };
    act(() =>
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await screen.findByRole("button", { name: "Approve" });
    openMenu();
    expect(await screen.findByRole("menu")).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Change name" })).toBeNull();
    await userEvent.setup().keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Approve" })).not.toBeNull();
  });

  it("reads the bot’s Linear app again when Retry is pressed", async () => {
    const server = linearServer({
      ...ADDED,
      appFailure: { kind: "unavailable" },
    });
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Retry" });
    const before = opsOf(server, "linear-app.get").length;
    server.state.linearAppFailure = null;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Open in Linear" });
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(before);
  });

  it("offers its settings, its page and its menu, and no switch", async () => {
    await show(ADDED, EDITABLE);

    expect(await screen.findByText(HANDLE)).not.toBeNull();
    expect(
      await screen.findByRole("button", { name: "Linear settings" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Open in Linear" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "More for Linear" }),
    ).not.toBeNull();
    expect(screen.queryByRole("switch", { name: "Linear" })).toBeNull();
  });

  it.each([
    {
      heard: "one team",
      services: [
        slackService({ provider: "linear", everything: ["Engineering"] }),
      ],
      line: `${HANDLE} · all comments in Engineering`,
    },
    {
      heard: "two teams",
      services: [
        slackService({
          provider: "linear",
          everything: ["Engineering", "Design"],
        }),
      ],
      line: `${HANDLE} · all comments in 2 teams`,
    },
    {
      heard: "a team with no name",
      services: [slackService({ provider: "linear", everything: [""] })],
      line: `${HANDLE} · all comments in a team`,
    },
    {
      heard: "no team",
      services: [slackService({ provider: "linear", everything: [] })],
      line: HANDLE,
    },
    { heard: "no such read", services: null, line: HANDLE },
  ])("says one line with $heard", async ({ services, line }) => {
    const { server } = await show({ ...ADDED, services }, EDITABLE);

    await waitFor(() =>
      expect(opsOf(server, "chat-services.list")).not.toHaveLength(0),
    );
    expect(await screen.findByText(line)).not.toBeNull();
  });

  it("opens the workspace returned by the Linear app read", async () => {
    const app = linearApp("Reviewer");
    const { runnerHost, server } = await show(
      {
        ...ADDED,
        app: {
          linearApp: {
            ...app.linearApp,
            workspaceUrl: "https://linear.app/custom-workspace",
          },
        },
      },
      EDITABLE,
    );
    await screen.findByText(HANDLE);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Open in Linear" }));

    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([
        "https://linear.app/custom-workspace",
      ]),
    );
    expect(opsOf(server, "linear-app.get")).not.toHaveLength(0);
  });

  it("copies the bot's name there", async () => {
    await show(ADDED, EDITABLE);
    await screen.findByText(HANDLE);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeText.mockResolvedValue(undefined) },
    });
    openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: `Copy ${HANDLE}` }));

    await waitFor(() => expect(writeText.mock.calls).toEqual([[HANDLE]]));
  });

  it("can only be looked at by someone who may not change it", async () => {
    const user = userEvent.setup();
    const server = linearServer({ ...ADDED, rows: [ENGINEERING] });
    server.state.canEditMentions = false;
    const { runnerHost } = mountReviewer(server, {
      ...EDITABLE,
      canEdit: false,
    });
    await screen.findByRole("button", { name: "Linear settings" });

    await user.click(screen.getByRole("button", { name: "Open in Linear" }));
    await waitFor(() => expect(runnerHost.openedExternalLinks).toHaveLength(1));
    openMenu();
    expect(
      screen.queryByRole("menuitem", { name: "Remove from Linear" }),
    ).toBeNull();
    expect(
      screen
        .getByRole("menuitem", { name: `Copy ${HANDLE}` })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const panel = await openPanel(user);

    expect(
      within(panel)
        .getByRole("combobox", { name: "What it hears in Engineering" })
        .matches(":disabled"),
    ).toBe(true);
  });

  it.each([
    { role: "menuitem", last: "chat-services.list" },
    { role: "button", last: "chat-services.list" },
    { role: "menuitem", last: "linear-app.get" },
  ])(
    "opens Linear's menu from Connectors and focuses the Remove $role after $last",
    async ({ role, last }) => {
      await removeFromConnectors("linear", null);
      if (role === "button") vi.stubGlobal("innerWidth", 390);
      const server = linearServer(ADDED);
      const gate = Promise.withResolvers<void>();
      if (last === "linear-app.get") {
        // Slack can finish the shared read before Linear has a row.
        server.state.channels = [DISABLED_SLACK];
        server.state.slackApp = { state: "none", refusal: null };
        server.state.linearAppGates.push(gate.promise);
      } else server.state.chatServicesGate = gate.promise;
      const { queryClient } = mountReviewer(server, EDITABLE);
      await waitFor(() => {
        expect(opsOf(server, "linear-app.get")).toHaveLength(1);
        expect(opsOf(server, "chat-services.list")).toHaveLength(1);
      });
      await waitFor(() => expect(queryClient.isFetching()).toBe(1));
      expect(screen.queryByRole("menu")).toBeNull();
      await act(() => {
        gate.resolve();
        return gate.promise;
      });
      const remove = await screen.findByRole(role, {
        name: "Remove from Linear",
      });
      await waitFor(() => expect(document.activeElement).toBe(remove));
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(remove.isConnected).toBe(false));
      expect(opsOf(server, "linear-app.change")).toEqual([]);
      expect(opsOf(server, "mentions.update")).toEqual([]);
    },
  );

  it("removes the app with its current ref without changing team mentions", async () => {
    const server = linearServer(ADDED);
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["linear"];
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Retry" });
    await screen.findByRole("button", { name: "Open in Linear" });
    openMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        {
          action: "disconnect",
          write: {
            installKey: "11111111-1111-4111-8111-111111111111",
            ownershipGeneration: "22222222-2222-4222-8222-222222222222",
            stamp: "33333333-3333-4333-8333-333333333333",
          },
        },
      ]),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
    expect(
      await screen.findByRole("button", { name: "Add to Linear" }),
    ).toBeTruthy();
  });

  it("removes the app after the bot's sandbox is gone", async () => {
    const { server } = await show(ADDED, { ...EDITABLE, sandboxRemoved: true });
    await screen.findByRole("button", { name: "More for Linear" });
    openMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "disconnect" },
      ]),
    );
  });
});

describe("Linear app polling after a pinned service name", () => {
  const renamedOptions = { ...EDITABLE, botName: "Release Bot" };
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  beforeEach(() => {
    useBotRenameStore.setState({ renames: new Map() });
    vi.useFakeTimers();
  });

  afterEach(() => {
    useBotRenameStore.setState({ renames: new Map() });
    vi.useRealTimers();
  });

  it("holds the Linear draft and disables Save while a row read retries", async () => {
    const server = linearNameServer(ADDED, "Reviewer");
    const { queryClient } = mountReviewer(server, EDITABLE);
    // The shared harness normally retries immediately. Hold one retry open.
    queryClient.setDefaultOptions({
      queries: {
        ...queryClient.getDefaultOptions().queries,
        retryDelay: 1_000,
      },
    });
    await advance(100);
    openMenu();
    await advance(50);
    fireEvent.click(screen.getByRole("menuitem", { name: "Change name" }));
    await advance(50);
    const input = screen.getByRole("textbox", { name: "Name in Linear" });
    fireEvent.change(input, { target: { value: "Still typing" } });
    const save = () => screen.getByRole("button", { name: "Save" });
    expect(save().hasAttribute("disabled")).toBe(false);
    server.state.linearAppFailure = { kind: "unavailable" };
    await advance(30_000);
    expect(screen.getByDisplayValue("Still typing")).toBe(input);
    expect(save().hasAttribute("disabled")).toBe(true);
    server.state.linearAppFailure = null;
    await advance(1_100);
    expect(screen.getByDisplayValue("Still typing")).toBe(input);
    expect(save().hasAttribute("disabled")).toBe(false);
  });

  it("stops title polling when a known pinned service name differs", async () => {
    const server = linearNameServer(ADDED, "Reviewer");
    mountReviewer(server, renamedOptions);
    await advance(100);
    expect(screen.getByText(HANDLE)).not.toBeNull();
    expect(opsOf(server, "service-name.get")).toHaveLength(1);

    const before = opsOf(server, "linear-app.get").length;
    act(() => {
      useBotRenameStore
        .getState()
        .note(BOT.taskId, BOT.botChatId, renamedOptions.botName);
    });
    await advance(5_000);

    expect(opsOf(server, "linear-app.get")).toHaveLength(before);
  });
});

describe("Linear's tile", () => {
  it("uses the Linear app Add action without changing mention settings", async () => {
    const server = linearServer({
      choice: null,
      services: [],
      rows: [],
      app: linearAppNone(),
    });
    const user = userEvent.setup();
    mountReviewer(server, EDITABLE);
    await sectionLoaded();

    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );

    await waitFor(() =>
      expect(opsOf(server, "linear-app.connect")).toMatchObject([
        { op: "linear-app.connect" },
      ]),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });

  it("asks to connect Linear where it isn't, and sends nothing", async () => {
    const user = userEvent.setup();
    const { server } = await show(
      { choice: null, services: [], rows: null },
      EDITABLE,
    );

    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );

    expect(connectRequests).toEqual(["linear"]);
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });

  it("waits behind Add once the bot is in a chat service", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: {
        state: "connected",
        installKey: "22222222-2222-4222-8222-222222222222",
        name: "Triage Bot",
        openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
      } satisfies SlackAppState,
      descriptors: [NOT_INSTALLED],
      linearApp: {
        linearApp: {
          state: "service",
          ref: null,
          workspaceName: null,
          workspaceUrl: null,
          name: null,
          number: null,
          expiresAt: null,
          actions: ["connect"],
        },
      },
    });
    const user = userEvent.setup();
    mountInTask(server, EDITABLE, warmTask(BOT.taskId, []));
    await sectionLoaded();
    const add = await screen.findByRole("button", { name: "Add" });
    expect(screen.queryByRole("button", { name: "Add to Linear" })).toBeNull();

    await user.click(add);

    expect(
      screen.getByRole("button", { name: "Add to Linear" }),
    ).not.toBeNull();
  });

  it("shows below the list without Add when only GitHub is connected", async () => {
    const server = createServer({
      channels: [],
      linearApp: linearAppNone(),
      descriptors: [
        {
          ...UNCONNECTED_GITHUB,
          installs: [{ installKey: "github-1", accountDisplayName: "Acme" }],
        },
        NOT_INSTALLED,
      ],
      mentions: [{ provider: "github", state: "everywhere", scopes: [] }],
    });
    mountInTask(server, EDITABLE, warmTask(BOT.taskId, []));
    await sectionLoaded();

    expect(
      await screen.findByRole("button", { name: "Add to Linear" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("shows Linear needs approval again and reconnects through the app action", async () => {
    const base = linearApp("Reviewer").linearApp;
    const server = linearServer({
      ...ADDED,
      app: {
        linearApp: {
          ...base,
          state: "needs_approval",
          name: null,
          actions: ["reconnect", "disconnect"],
        },
      },
    });
    mountReviewer(server, EDITABLE);
    await sectionLoaded();

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Reconnect" }));

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "reconnect", write: { installKey: base.ref?.installKey } },
      ]),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });

  it("repeats the admin link only for a waiting app", async () => {
    const base = linearApp("Reviewer").linearApp;
    const server = linearServer({
      choice: EVERYWHERE,
      services: [],
      rows: [],
      app: {
        linearApp: {
          ...base,
          state: "waiting_admin",
          expiresAt: "2099-12-26T12:00:00.000Z",
          actions: ["copy", "cancel", "disconnect"],
        },
      },
    });
    const { runnerHost } = mountReviewer(server, EDITABLE);
    const adminUrl = `${new URL(runnerHost.signInUrl).origin}/linear/approve#${"A".repeat(43)}`;
    server.state.onLinearApp = (request) => {
      if (request.op === "linear-app.change" && request.action === "copy")
        return {
          linearApp: {
            ...base,
            state: "waiting_admin",
            actions: ["copy", "cancel", "disconnect"],
          },
          adminLink: {
            url: adminUrl,
            expiresAt: "2099-12-26T12:00:00.000Z",
          },
        };
      return { kind: "not_found" };
    };
    await sectionLoaded();

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Copy link again" }));

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        {
          action: "copy",
          write: {
            installKey: "11111111-1111-4111-8111-111111111111",
            ownershipGeneration: "22222222-2222-4222-8222-222222222222",
            stamp: "33333333-3333-4333-8333-333333333333",
          },
        },
      ]),
    );
  });
});
