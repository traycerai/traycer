/**
 * Linear in a bot's Channels: its row, its tile, and what "Linear settings"
 * opens. Over the fake connector server.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { botConnectorSettingsViaHttp } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { QueryClientProvider } from "@tanstack/react-query";
import { linearChannelRule } from "@/components/task-bots/__tests__/bot-rules-test-support";
import { RemovedItemWords } from "@/components/task-bots/removed-item-words";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { Row } from "@traycer/protocol/environment/connector-linear-app";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  UNCONNECTED_GITHUB,
  connectRequests,
  createServer,
  mountInTask,
  opsOf,
  slackService,
  sectionLoaded,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ADDED,
  ENGINEERING,
  IN_ENGINEERING,
  EVERYWHERE,
  HANDLE,
  ISSUE,
  NOT_INSTALLED,
  linearApp,
  linearAppNone,
  linearNameServer,
  linearServer,
  type Linear,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  closeBotSettings,
  openBotListening,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  chooseOption,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { placesPage } from "./bot-places-fixtures";
import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

const writeText = vi.fn<(text: string) => Promise<void>>();

afterEach(() => {
  closeBotSettings();
  coolAllEpics();
  vi.restoreAllMocks();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});

function mountReviewer(server: Server, options: HarnessOptions) {
  const task = warmTask(BOT.taskId, [
    chatProjection(BOT.botChatId, { title: "Reviewer", chatKind: "bot" }),
    chatProjection("worker-1", {
      title: "Issue triage",
      chatKind: "agent",
      parentId: BOT.botChatId,
    }),
    chatProjection("thread-1", {
      title: "Checkout",
      chatKind: "thread",
      threadOf: BOT.botChatId,
    }),
  ]);
  return mountInTask(server, { ...options, botName: "Reviewer" }, task);
}

async function show(linear: Linear, options: HarnessOptions) {
  const server = linearServer(linear);
  const view = mountReviewer(server, options);
  await sectionLoaded();
  return { server, ...view };
}

async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: "Linear settings" }),
  );
  const panel = await screen.findByRole("dialog", { name: "Linear" });
  await within(panel).findByRole("list", { name: "What it hears" });
  return panel;
}

function openMenu(): void {
  fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
    key: "Enter",
  });
}

function rowsOf(panel: HTMLElement): readonly string[] {
  return within(within(panel).getByRole("list", { name: "What it hears" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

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

describe("Linear's panel", () => {
  it("says, with nothing set, who hears what, then Teams, then who can message", async () => {
    const user = userEvent.setup();
    await show(ADDED, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual(["Mentions and repliesReviewer"]);
    const list = within(panel).getByRole("list", { name: "What it hears" });
    const teams = within(panel).getByRole("button", {
      name: "Teams All teams",
    });
    const people = within(panel).getByRole("heading", {
      name: "Who can message",
    });
    expect(list.compareDocumentPosition(teams)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(teams.compareDocumentPosition(people)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(panel.textContent).not.toContain("In no channels yet");
    expect(panel.textContent).not.toContain("Everywhere");
  });

  it("names a team and an issue, their receivers and levels", async () => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: [ENGINEERING, ISSUE] }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual([
      "EngineeringIssue triage · 12 todayAll comments",
      "ENG-42 Checkout fails on expired cardsIts own threadEvery reply",
      "Everywhere elseReviewer · Mentions and replies",
    ]);
  });

  it.each([{ how: "set" as const }, { how: "asked" as const }])(
    "names nobody under a team or an issue whose level was $how",
    async ({ how }) => {
      const user = userEvent.setup();
      const setBy = { how, name: "Ana" };
      await show(
        {
          ...ADDED,
          rows: [
            { ...ENGINEERING, setBy },
            { ...ISSUE, setBy },
          ],
        },
        EDITABLE,
      );
      const panel = await openPanel(user);

      expect(rowsOf(panel)).toEqual([
        "EngineeringIssue triage · 12 todayAll comments",
        "ENG-42 Checkout fails on expired cardsIts own threadEvery reply",
        "Everywhere elseReviewer · Mentions and replies",
      ]);
    },
  );

  it.each([
    {
      shows: "that there were more posts",
      row: { ...ENGINEERING, posts: { count: 12, more: true } },
      text: "12+ today",
    },
    {
      shows: "an issue without a title",
      row: { ...ISSUE, name: "" },
      text: "An issue",
    },
  ])("says $shows", async ({ row, text }) => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: [row] }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)[0]).toContain(text);
  });

  it.each([
    {
      name: "Engineering",
      choices: ["All comments", "Mentions and replies"],
      picked: "Mentions and replies",
      row: ENGINEERING,
      level: "mentions",
    },
    {
      name: ISSUE.name,
      choices: ["All comments", "Every reply", "Mentions only"],
      picked: "Mentions only",
      row: ISSUE,
      level: "mentions",
    },
  ])(
    "saves the level picked for $name against the row it read",
    async ({ name, choices, picked, row, level }) => {
      const user = userEvent.setup();
      const { server } = await show({ ...ADDED, rows: [row] }, EDITABLE);
      await openPanel(user);

      openCombobox(`What it hears in ${name}`);
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(choices);
      chooseOption(picked);

      await waitFor(() =>
        expect(opsOf(server, "places.update")).toMatchObject([
          {
            write: {
              place: row.place,
              thread: row.thread,
              level,
              updatedAt: row.updatedAt,
            },
          },
        ]),
      );
    },
  );

  it("opens on a server without the list", async () => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: null }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual(["Mentions and repliesReviewer"]);
    expect(
      within(panel).getByRole("button", { name: "Teams All teams" }),
    ).not.toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it.each([
    {
      how: "Escape",
      close: (user: UserEvent) => user.keyboard("{Escape}"),
    },
    {
      how: "a press beside it",
      close: (user: UserEvent) =>
        user.click(screen.getByRole("heading", { name: "Who can message" })),
    },
  ])("stays open when $how closes the team list", async ({ close }) => {
    const user = userEvent.setup();
    await show(ADDED, EDITABLE);
    const panel = await openPanel(user);
    await user.click(
      within(panel).getByRole("button", { name: "Teams All teams" }),
    );
    await screen.findByRole("dialog", { name: "Teams" });

    await close(user);

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Teams" })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "Linear" })).not.toBeNull();
  });

  it("is open when the bot's settings were opened for Linear", async () => {
    openBotListening(BOT.taskId, BOT.botChatId, "linear", document.body);

    await show(ADDED, EDITABLE);

    expect(
      await screen.findByRole("dialog", { name: "Linear" }),
    ).not.toBeNull();
  });
});

function rowWith(
  state: Row["state"],
  name: string | null,
  actions: Row["actions"],
): Row {
  const base = linearApp("Reviewer").linearApp;
  return { ...base, state, name, actions };
}

describe("Linear’s app states", () => {
  const launchUrl = `https://auth.example/connect/launch#${"A".repeat(43)}`;
  const waiting: Row = { ...rowWith("waiting", null, ["cancel"]), number: 1 };
  const naming: Row = { ...waiting, state: "naming", actions: ["disconnect"] };

  it("does not deliver a held Add after another client cancels before delivery", async () => {
    const server = linearServer({
      ...ADDED,
      choice: null,
      app: linearAppNone(),
      onAppAction: (request) => {
        if (request.op === "linear-app.connect")
          return { linearApp: waiting, launchUrl };
        return linearAppNone();
      },
    });
    const first = mountReviewer(server, EDITABLE);
    await sectionLoaded();
    const held = Promise.withResolvers<void>();
    server.state.linearAppGates.push(held.promise);

    fireEvent.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.connect")).toHaveLength(1),
    );

    const second = mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Cancel" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "cancel" },
      ]),
    );

    const reads = opsOf(server, "linear-app.get").length;
    act(() =>
      first.runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(reads),
    );
    await waitFor(() => expect(first.queryClient.isFetching()).toBe(0));
    const beforeDelivery = opsOf(server, "linear-app.get").length;
    held.resolve();
    await waitFor(() => expect(first.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(
      beforeDelivery,
    );

    expect(first.runnerHost.openedExternalLinks).toEqual([]);
    expect(
      screen.getAllByRole("button", { name: "Add to Linear" }),
    ).toHaveLength(2);
    second.unmount();
  });

  it("launches a held Add once when the fresh read still matches it", async () => {
    const server = linearServer({
      ...ADDED,
      choice: null,
      app: linearAppNone(),
      onAppAction: (request) =>
        request.op === "linear-app.connect"
          ? { linearApp: waiting, launchUrl }
          : linearAppNone(),
    });
    const first = mountReviewer(server, EDITABLE);
    await sectionLoaded();
    const held = Promise.withResolvers<void>();
    server.state.linearAppGates.push(held.promise);

    fireEvent.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.connect")).toHaveLength(1),
    );
    mountReviewer(server, EDITABLE);
    await screen.findAllByRole("button", { name: "Cancel" });

    const reads = opsOf(server, "linear-app.get").length;
    act(() =>
      first.runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(reads),
    );
    await waitFor(() => expect(first.queryClient.isFetching()).toBe(0));
    const beforeDelivery = opsOf(server, "linear-app.get").length;
    held.resolve();
    await waitFor(() => expect(first.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(
      beforeDelivery,
    );
    expect(first.runnerHost.openedExternalLinks).toEqual([launchUrl]);
  });

  it.each(["verified", "bearer"] as const)(
    "keeps refused Copy unavailable until the sign-in read succeeds (%s)",
    async (signal) => {
      const server = linearServer({
        ...ADDED,
        app: { linearApp: rowWith("waiting_admin", null, ["copy", "cancel"]) },
      });
      const { queryClient, runnerHost } = mountReviewer(server, EDITABLE);
      await sectionLoaded();
      await screen.findByRole("button", { name: "Copy link again" });
      const signIn = signalSource("user-1");
      const stopReasking = subscribeSignInReadsReask({
        auth: signIn.auth,
        queryClient,
      });
      try {
        const reads = () => opsOf(server, "linear-app.get").length;
        const beforeRefusal = reads();
        server.state.linearAppFailure = { kind: "forbidden" };
        act(() =>
          runnerHost.emitSystemResumed({
            backgroundedForMs: 1000,
            screenLocked: false,
          }),
        );
        await waitFor(() => {
          expect(reads()).toBeGreaterThan(beforeRefusal);
          expect(
            screen.queryByRole("button", { name: "Copy link again" }),
          ).toBeNull();
        });

        const beforeVerification = reads();
        const recovery = Promise.withResolvers<void>();
        server.state.linearAppFailure = null;
        server.state.linearAppGates.push(recovery.promise);
        act(() => signIn.move(signal));
        await waitFor(() => {
          expect(reads()).toBeGreaterThan(beforeVerification);
          expect(queryClient.isFetching()).toBeGreaterThan(0);
        });
        expect(
          screen.queryByRole("button", { name: "Copy link again" }),
        ).toBeNull();

        recovery.resolve();
        await screen.findByRole("button", { name: "Copy link again" });
      } finally {
        stopReasking();
      }
    },
  );

  it("does not copy a same-stamp link after the fresh row withdraws Copy", async () => {
    const url = `https://auth.example/linear/approve#${"F".repeat(43)}`;
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const copied = rowWith("waiting_admin", null, ["copy", "cancel"]);
    const copyFailure = vi.spyOn(toast, "error");
    const server = linearServer({
      ...ADDED,
      app: { linearApp: copied },
      onAppAction: (request) =>
        request.op === "linear-app.change" && request.action === "copy"
          ? {
              linearApp: copied,
              adminLink: { url, expiresAt: "2099-12-26T12:00:00.000Z" },
            }
          : linearAppNone(),
    });
    const { queryClient, runnerHost } = mountReviewer(server, EDITABLE);
    await sectionLoaded();
    await screen.findByRole("button", { name: "Copy link again" });
    const held = Promise.withResolvers<void>();
    server.state.linearAppGates.push(held.promise);

    fireEvent.click(screen.getByRole("button", { name: "Copy link again" }));
    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toHaveLength(1),
    );
    const pending = screen.getByRole("button", { name: "Copy link again" });
    expect(pending.hasAttribute("disabled")).toBe(true);
    expect(pending.querySelector('[aria-hidden="true"]')).not.toBeNull();
    server.state.linearApp = {
      linearApp: { ...copied, actions: ["disconnect"] },
    };
    const beforeRead = opsOf(server, "linear-app.get").length;
    act(() =>
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await waitFor(() => {
      expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(
        beforeRead,
      );
      expect(queryClient.isFetching()).toBe(0);
      expect(
        screen.queryByRole("button", { name: "Copy link again" }),
      ).toBeNull();
    });

    held.resolve();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(writeText).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(copyFailure).toHaveBeenCalledWith(
        "Couldn't copy the link. Try again.",
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Copy link again" }),
    ).toBeNull();
  });

  it("does not copy a held admin link after another client cancels it", async () => {
    const url = `https://auth.example/linear/approve#${"C".repeat(43)}`;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const server = linearServer({
      ...ADDED,
      app: { linearApp: rowWith("needs_admin", null, ["copy"]) },
      onAppAction: (request) =>
        request.op === "linear-app.change" && request.action === "copy"
          ? {
              linearApp: rowWith("waiting_admin", null, ["copy", "cancel"]),
              adminLink: { url, expiresAt: "2099-12-26T12:00:00.000Z" },
            }
          : linearAppNone(),
    });
    const first = mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Copy link for an admin" });
    const held = Promise.withResolvers<void>();
    server.state.linearAppGates.push(held.promise);
    fireEvent.click(
      screen.getByRole("button", { name: "Copy link for an admin" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toHaveLength(1),
    );

    const second = mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Copy link again" });
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "copy" },
        { action: "cancel" },
      ]),
    );

    const reads = opsOf(server, "linear-app.get").length;
    act(() =>
      first.runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(reads),
    );
    await waitFor(() => expect(first.queryClient.isFetching()).toBe(0));
    const beforeDelivery = opsOf(server, "linear-app.get").length;
    held.resolve();
    await waitFor(() => expect(first.queryClient.isMutating()).toBe(0));
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(
      beforeDelivery,
    );

    expect(writeText).not.toHaveBeenCalled();
    expect(first.runnerHost.openedExternalLinks).toEqual([]);
    second.unmount();
  });

  it("offers only Remove while naming an installed app for the first time", async () => {
    const { server } = await show(
      { ...ADDED, app: { linearApp: naming } },
      EDITABLE,
    );
    await screen.findByText("Waiting for Linear · Traycer bot 1");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    openMenu();
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Remove from Linear"]);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );
    await screen.findByRole("button", { name: "Add to Linear" });
    expect(opsOf(server, "linear-app.change")).toMatchObject([
      { action: "disconnect" },
    ]);
  });

  it("offers Cancel without a menu for the same number before installation", async () => {
    const { server } = await show(
      { ...ADDED, app: { linearApp: waiting }, onAppAction: linearAppNone },
      EDITABLE,
    );
    await screen.findByText("Waiting for Linear · Traycer bot 1");
    expect(
      screen.queryByRole("button", { name: "More for Linear" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("button", { name: "Add to Linear" });
    expect(opsOf(server, "linear-app.change")).toMatchObject([
      { action: "cancel" },
    ]);
  });

  it("opens service Connect and keeps Remove when the service is lost", async () => {
    const linearApp = rowWith("service", "Reviewer", ["connect", "disconnect"]);
    const { server } = await show({ ...ADDED, app: { linearApp } }, EDITABLE);
    await screen.findByText("Needs approval again");
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(connectRequests).toEqual(["linear"]);
    expect(opsOf(server, "linear-app.connect")).toEqual([]);
    openMenu();
    expect(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    ).toBeTruthy();
  });

  it("offers Cancel in the menu to the admin link’s requester", async () => {
    const linearApp = rowWith("waiting_admin", null, ["copy", "cancel"]);
    const { server } = await show(
      { ...ADDED, app: { linearApp }, onAppAction: linearAppNone },
      EDITABLE,
    );
    await screen.findByRole("button", { name: "Copy link again" });
    const held = Promise.withResolvers<void>();
    server.state.linearAppGates.push(held.promise);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
    const copy = screen.getByRole("button", { name: "Copy link again" });
    await waitFor(() => expect(copy.hasAttribute("disabled")).toBe(true));
    expect(copy.querySelector('[aria-hidden="true"]')).toBeNull();
    held.resolve();
    await screen.findByRole("button", { name: "Add to Linear" });
    expect(opsOf(server, "linear-app.change")).toMatchObject([
      { action: "cancel" },
    ]);
  });

  it.each(["forbidden", "unavailable"] as const)(
    "refusal stops polling and an outage uses backoff (%s)",
    async (kind) => {
      vi.useFakeTimers();
      const advance = (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      const server = linearServer({
        ...ADDED,
        app: { linearApp: rowWith("waiting_admin", null, ["copy", "cancel"]) },
      });
      const { runnerHost } = mountReviewer(server, EDITABLE);
      const reads = () => opsOf(server, "linear-app.get").length;
      await advance(10);
      expect(
        screen.getByRole("button", { name: "Copy link again" }),
      ).toBeTruthy();
      server.state.linearAppFailure = { kind };
      await advance(5_000);
      expect(
        screen.queryByRole("button", { name: "Copy link again" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "More for Linear" }),
      ).toBeNull();
      const afterFailure = reads();
      if (kind === "forbidden") {
        act(() =>
          runnerHost.emitSystemResumed({
            backgroundedForMs: 1000,
            screenLocked: false,
          }),
        );
        await advance(120_000);
        expect(reads()).toBe(afterFailure);
        expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        return;
      }
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      const expectPollAfter = async (delay: number) => {
        const before = reads();
        await advance(delay - 1_000);
        expect(reads()).toBe(before);
        await advance(1_000);
        expect(reads()).toBeGreaterThan(before);
      };
      for (const delay of [30_000, 60_000, 120_000])
        await expectPollAfter(delay);
      server.state.linearAppFailure = null;
      await expectPollAfter(240_000);
      expect(
        screen.getByRole("button", { name: "Copy link again" }),
      ).toBeTruthy();

      server.state.linearAppFailure = { kind };
      await advance(5_100);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      await expectPollAfter(30_000);
    },
  );

  it("counts only failures after Archive last read the name with Channels closed", async () => {
    vi.useFakeTimers();
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const server = linearServer(ADDED);
    const reads = () => opsOf(server, "linear-app.get").length;
    server.state.linearAppFailure = { kind: "unavailable" };
    const channels = mountReviewer(server, EDITABLE);
    const archive = () =>
      render(
        <QueryClientProvider client={channels.queryClient}>
          <BotConnectorSettingsClientContext value={server.client}>
            <RemovedItemWords
              bot={BOT}
              item={linearChannelRule(BOT.botChatId)}
            />
          </BotConnectorSettingsClientContext>
        </QueryClientProvider>,
      );
    await advance(30_100);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    channels.unmount();

    server.state.linearAppFailure = null;
    const recovered = archive();
    await advance(100);
    expect(screen.getByText("Reviewer")).toBeTruthy();
    recovered.unmount();

    server.state.linearAppFailure = { kind: "unavailable" };
    const unavailable = archive();
    await advance(100);
    const inDialog = reads();
    await advance(31_000);
    expect(reads()).toBe(inDialog);
    unavailable.unmount();

    channels.reopen();
    await advance(100);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const reopened = reads();
    await advance(59_000);
    expect(reads()).toBe(reopened);
    await advance(1_000);
    expect(reads()).toBeGreaterThan(reopened);
  });

  it("reports a denied handle copy", async () => {
    const error = vi.spyOn(toast, "error");
    writeText.mockRejectedValue(new Error("clipboard denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await show(ADDED, EDITABLE);
    await screen.findByRole("button", { name: "More for Linear" });
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy @Reviewer" }));
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("Couldn’t copy. Try again."),
    );
  });

  it("reports when cancelling an admin wait is refused", async () => {
    const error = vi.spyOn(toast, "error");
    const linearApp = rowWith("waiting_admin", null, ["copy", "cancel"]);
    const { server } = await show(
      {
        ...ADDED,
        app: { linearApp },
        onAppAction: () => ({ kind: "unavailable" }),
      },
      EDITABLE,
    );
    await screen.findByRole("button", { name: "Copy link again" });
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("Couldn't cancel"));
    expect(opsOf(server, "linear-app.change")).toMatchObject([
      { action: "cancel" },
    ]);
  });

  it("keeps an inactive handle out of a reinstall wait", async () => {
    const { server, runnerHost } = await show(
      {
        ...ADDED,
        app: { linearApp: rowWith("reinstall", "Reviewer", ["reconnect"]) },
      },
      EDITABLE,
    );
    await screen.findByRole("button", { name: "Reconnect" });
    server.state.linearApp = { linearApp: rowWith("waiting_admin", null, []) };
    act(() =>
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await screen.findByText("Waiting for a Linear admin · Acme");
    expect(
      screen.queryByRole("button", { name: "More for Linear" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Linear" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Linear settings" }),
    ).toBeNull();
  });

  it("hides Copy and Cancel from another editor who sees the wait", async () => {
    const linearApp = rowWith("waiting_admin", null, []);
    await show({ ...ADDED, app: { linearApp } }, EDITABLE);
    await screen.findByText("Waiting for a Linear admin · Acme");
    expect(
      screen.queryByRole("button", { name: "Copy link again" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More for Linear" }),
    ).toBeNull();
  });

  it.each([
    {
      state: "needs_approval",
      line: "@Reviewer · new name needs approval",
      button: "Approve",
      action: "approve",
    },
    {
      state: "reinstall",
      line: "Needs approval again",
      button: "Reconnect",
      action: "reconnect",
    },
  ] as const)(
    "launches $action for $state with the retained ref",
    async ({ state, line, button, action }) => {
      const linearApp = rowWith(state, "Reviewer", [action, "disconnect"]);
      const { server, runnerHost } = await show(
        {
          ...ADDED,
          app: { linearApp },
          onAppAction: () => ({ linearApp: naming, launchUrl }),
        },
        EDITABLE,
      );
      await screen.findByText(line);
      fireEvent.click(screen.getByRole("button", { name: button }));
      await waitFor(() =>
        expect(runnerHost.openedExternalLinks).toEqual([launchUrl]),
      );
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action, write: linearApp.ref },
      ]);
    },
  );

  it("retries Add after capacity is exhausted, and only rereads on phone resume", async () => {
    const linearApp: Row = { ...linearAppNone().linearApp, state: "full" };
    const { server, runnerHost } = await show(
      {
        ...ADDED,
        app: { linearApp },
        onAppAction: () => ({ linearApp: waiting, launchUrl }),
      },
      EDITABLE,
    );
    await screen.findByText(
      "Traycer can’t add another bot here yet. Try again later.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([launchUrl]),
    );
    const reads = opsOf(server, "linear-app.get").length;
    act(() =>
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1000,
        screenLocked: false,
      }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(reads),
    );
    expect(opsOf(server, "linear-app.connect")).toHaveLength(1);
    expect(runnerHost.openedExternalLinks).toEqual([launchUrl]);
  });

  it("recovers a lost launch as a cancellable wait without relaunching", async () => {
    const server = linearServer({ ...ADDED, app: linearAppNone() });
    server.state.onLinearApp = () => {
      server.state.linearApp = { linearApp: waiting, launchUrl };
      throw new Error("lost reply");
    };
    const { runnerHost } = mountReviewer(server, EDITABLE);
    await sectionLoaded();
    fireEvent.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );
    await screen.findByRole("button", { name: "Cancel" });
    expect(opsOf(server, "linear-app.connect")).toHaveLength(1);
    expect(runnerHost.openedExternalLinks).toEqual([]);
  });

  it.each(["confirmed", "denied"] as const)(
    "reports an admin-link copy only after the clipboard answers (%s)",
    async (result) => {
      const error = vi.spyOn(toast, "error");
      const clipboard = Promise.withResolvers<void>();
      writeText.mockImplementation(() => clipboard.promise);
      const linearApp = rowWith("needs_admin", null, ["copy"]);
      const url = `https://auth.example/linear/approve#${"C".repeat(42)}A`;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      const { server } = await show(
        {
          ...ADDED,
          app: { linearApp },
          onAppAction: () => ({
            linearApp: rowWith("waiting_admin", null, ["copy", "cancel"]),
            adminLink: { url, expiresAt: "2099-12-26T12:00:00.000Z" },
          }),
        },
        EDITABLE,
      );
      await screen.findByText("Needs a Linear admin · Acme");
      fireEvent.click(
        screen.getByRole("button", { name: "Copy link for an admin" }),
      );
      await screen.findByRole("button", { name: "Copy link again" });
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "copy" },
      ]);
      expect(writeText).toHaveBeenCalledWith(url);
      expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
      if (result === "confirmed") {
        clipboard.resolve();
        await screen.findByRole("button", { name: "Copied" });
      } else {
        clipboard.reject(new Error("clipboard denied"));
        await waitFor(() =>
          expect(error).toHaveBeenCalledWith(
            "Couldn't copy the link. Try again.",
          ),
        );
        expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
      }
    },
  );

  it.each([
    {
      state: "name_refused",
      name: null,
      line: "Linear didn’t accept this name",
    },
    {
      state: "name_refused",
      name: "Reviewer",
      line: "@Reviewer · new name not accepted",
    },
    { state: "no_teams", name: "Reviewer", line: "@Reviewer · No Linear team" },
  ] as const)(
    "shows $line and opens only an applied name",
    async ({ state, name, line }) => {
      const linearApp = rowWith(state, name, ["disconnect"]);
      await show({ ...ADDED, app: { linearApp } }, EDITABLE);
      await screen.findByText(line);
      expect(
        Boolean(screen.queryByRole("button", { name: "Open in Linear" })),
      ).toBe(name !== null);
      openMenu();
      expect(
        screen.getByRole("menuitem", { name: "Remove from Linear" }),
      ).toBeTruthy();
    },
  );

  it.each([
    { level: "replies", label: "Every reply" },
    { level: "mentions", label: "Mentions only" },
  ] as const)(
    "keeps $label and Engineering’s scope after renaming and refetch",
    async ({ level, label }) => {
      const { server, runnerHost } = await show(
        {
          ...ADDED,
          choice: IN_ENGINEERING,
          services: [
            slackService({ provider: "linear", everything: ["Engineering"] }),
          ],
          rows: [ENGINEERING, { ...ISSUE, level }],
        },
        EDITABLE,
      );
      const panel = await openPanel(userEvent.setup());
      const checkHearing = (posts: number) => {
        expect(
          within(panel).getByRole("button", { name: "Teams Engineering" }),
        ).toBeTruthy();
        expect(rowsOf(panel)).toEqual([
          `EngineeringIssue triage · ${posts} todayAll comments`,
          `${ISSUE.name}Its own thread${label}`,
          "Everywhere elseReviewer · Mentions and replies",
        ]);
      };
      checkHearing(12);
      if (!server.state.places) throw new Error("Expected Linear places");
      server.state.places = {
        ...server.state.places,
        places: [{ ...ENGINEERING, posts: { count: 13, more: false } }],
      };
      server.state.linearApp = linearApp("Code reviewer");
      act(() =>
        runnerHost.emitSystemResumed({
          backgroundedForMs: 1000,
          screenLocked: false,
        }),
      );
      await screen.findByText("@Code reviewer · all comments in Engineering");
      await waitFor(() => checkHearing(13));
      expect(opsOf(server, "places.update")).toEqual([]);
      expect(opsOf(server, "mentions.update")).toEqual([]);
    },
  );
});
