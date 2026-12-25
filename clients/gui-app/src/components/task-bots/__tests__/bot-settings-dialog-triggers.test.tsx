import {
  host,
  PUSH_SCHEMA,
  deferred,
  type Deferred,
  triggerInput,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  KEY,
  dialogState,
  openDialog,
  openDialogAtTab,
  saveTriggersButton,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import { GITHUB_DESCRIPTOR } from "./bot-settings-dialog-trigger-support";
import { useEffect } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  DISABLED_SLACK,
  NOT_CONNECTED_SLACK,
  UNCONNECTED_GITHUB,
  binding,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  closeBotSettings,
  openBotConfirm,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  installPhoneViewport,
  resizePhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";
import {
  getSystemTabModalApi,
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import { useSystemTabModalController } from "@/stores/tabs/use-system-tab-modal";
import { connectorVisit } from "./connector-settings-visit-mock";
import {
  ALERTS,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

setupDialogChannelsHooks();

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () => import("./connector-settings-visit-mock"),
);

async function editTriggerService(
  user: UserEvent,
  dialog: HTMLElement,
  provider: string,
): Promise<HTMLElement> {
  const service = await within(dialog).findByTestId(
    `bot-trigger-service-${provider}`,
  );
  await user.click(within(service).getByRole("button", { name: "Edit" }));
  return service;
}

const LINEAR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: PUSH_SCHEMA,
  installs: [{ installKey: "L1", accountDisplayName: null }],
};

const LINEAR_ROW: ConnectorBindingWrite = {
  ...binding("lt1", "repo:1", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "linear",
  installKey: "L1",
  ...KEY,
};

const JIRA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: PUSH_SCHEMA,
  installs: [{ installKey: "J1", accountDisplayName: null }],
};

const JIRA_ROW: ConnectorBindingWrite = {
  ...binding("jt1", "repo:9", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "jira",
  installKey: "J1",
  ...KEY,
};

const ASK_AN_ADMIN = "Ask a team admin to change the triggers.";

/** Route the real settings command without mounting the live settings panels. */
function SettingsBridge() {
  const modal = useSystemTabModalController();
  useEffect(() => {
    setSystemTabModalApi(modal);
    return () => setSystemTabModalApi(null);
  }, [modal]);
  return null;
}

it.each([
  { section: "Channels", service: "Slack" },
  { section: "Triggers", service: "Jira" },
])(
  "opens $service Connectors setup from $section with another team selected",
  async ({ section, service }) => {
    const picks = useSettingsEnvironmentPickStore.getState();
    const hosts = useSettingsHostScopeStore.getState();
    const settings = useSettingsSectionStore.getState();
    onTestFinished(() => {
      useSettingsEnvironmentPickStore.setState(picks);
      useSettingsHostScopeStore.setState(hosts);
      useSettingsSectionStore.setState(settings);
      setSystemModalsAvailable(false);
    });
    // The app is up past the readiness gate, where Settings opens as the modal.
    setSystemModalsAvailable(true);
    hosts.selectHost(
      { kind: "team", environmentId: "team-a" },
      { hostId: HOST_ID, name: "Bot computer" },
    );
    const previousTeam = { kind: "team", environmentId: "team-b" } as const;
    picks.setPick(previousTeam);
    settings.setSection("general");
    const router = createRouter({
      routeTree: createRootRoute({
        validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
        component: SettingsBridge,
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(getSystemTabModalApi()).not.toBeNull());

    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [JIRA_DESCRIPTOR],
      optionsClosed: ["J1"],
    });
    const user = userEvent.setup();
    connectorVisit.calls.length = 0;
    openDialogAtTab(
      server,
      OWNER_ID,
      false,
      section === "Triggers" ? "triggers" : "channels",
    );
    const region = within(await screen.findByRole("region", { name: section }));
    if (section === "Triggers") {
      await user.click(region.getByRole("button", { name: "Add by hand" }));
    }
    // A service on Channels is a tile to add; a trigger's is a Connect button.
    const setup = await region.findByRole("button", {
      name: section === "Channels" ? `Add to ${service}` : `Connect ${service}`,
    });
    await user.click(setup);
    const visit = await screen.findByTestId("connector-settings-visit");
    expect(visit).toBeTruthy();
    expect(connectorVisit.calls.at(-1)?.intent.catalogueId).toBe(
      service === "Jira" ? "atlassian" : "slack",
    );
    await user.click(
      within(visit).getByRole("button", { name: "Finish connection" }),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      previousTeam,
    );
  },
);

describe("the bot settings dialog's Triggers section", () => {
  it("keeps a Linear Add by hand draft available after Connect returns across the phone breakpoint", async () => {
    connectorVisit.calls.length = 0;
    installPhoneViewport(1024);
    onTestFinished(restorePhoneViewport);
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptors: [{ ...LINEAR_DESCRIPTOR, installs: [] }],
      bindings: [],
      options: [{ key: "repo:1", label: "Release repo" }],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Add by hand" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Connect Linear" }),
    );

    await screen.findByTestId("connector-settings-visit");
    const opened = connectorVisit.calls.at(-1);
    if (opened === undefined)
      throw new Error("Linear Connect did not open Settings");
    expect(opened.intent.catalogueId).toBe("linear");
    const originalOnReturn = opened.onReturn;
    resizePhoneViewport(390);
    server.state.descriptors = [LINEAR_DESCRIPTOR];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "descriptors"],
      });
    });
    act(() => originalOnReturn(true));

    await waitFor(() => {
      expect(screen.queryByTestId("connector-settings-visit")).toBeNull();
    });
    const returnedDialog = await screen.findByRole("dialog");
    expect(
      within(returnedDialog)
        .getByRole("tab", { name: "Triggers" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const trigger = await within(returnedDialog).findByRole("group", {
      name: "New Linear trigger",
    });
    expect(
      await within(trigger).findByRole("combobox", { name: "Scope" }),
    ).toBeTruthy();
    expect(
      within(returnedDialog).queryByRole("button", { name: "Connect Linear" }),
    ).toBeNull();
    expect(opsOf(server, "bindings.create")).toEqual([]);
    expect(opsOf(server, "bindings.update")).toEqual([]);
  });

  it("returns from a card's Connect with that service open", async () => {
    connectorVisit.calls.length = 0;
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptors: [JIRA_DESCRIPTOR],
      bindings: [],
      optionsClosed: ["J1"],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "Connect Jira" }),
    );
    await screen.findByTestId("connector-settings-visit");
    const opened = connectorVisit.calls.at(-1);
    if (opened === undefined)
      throw new Error("Jira Connect did not open Settings");
    expect(
      screen.queryByRole("group", { name: "New Jira trigger" }),
    ).toBeNull();

    server.state.optionsClosed = [];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });
    act(() => opened.onReturn(true));

    expect(
      await screen.findByRole("group", { name: "New Jira trigger" }),
    ).toBeTruthy();
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });

  it("lists the accounts when Connect brings several of one service", async () => {
    connectorVisit.calls.length = 0;
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptors: [{ ...GITHUB_DESCRIPTOR, installs: [] }],
      bindings: [],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "Add by hand" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Connect GitHub" }),
    );
    await screen.findByTestId("connector-settings-visit");
    const opened = connectorVisit.calls.at(-1);
    if (opened === undefined)
      throw new Error("GitHub Connect did not open Settings");
    server.state.descriptors = [GITHUB_DESCRIPTOR];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "descriptors"],
      });
    });
    act(() => opened.onReturn(true));

    const list = await screen.findByRole("list", { name: "Services" });
    await user.click(
      within(list).getByRole("button", { name: "GitHub (octo-org)" }),
    );
    expect(
      screen
        .getAllByRole("group", { name: /^New / })
        .map((group) => group.getAttribute("aria-label")),
    ).toEqual(["New GitHub (octo-org) trigger"]);
  });

  it.each([
    ["serves no descriptors route", { kind: "not_found" }],
    ["refuses the descriptors read", { kind: "forbidden" }],
  ] as const)(
    "offers no provider fields and no Save when the server %s, and writes nothing",
    async (_name, failure) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: [LINEAR_ROW],
        descriptors: [LINEAR_DESCRIPTOR],
        descriptorsFailure: failure,
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "triggers");

      const dialog = await screen.findByRole("dialog");
      await waitFor(() => {
        expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
      });
      expect(
        within(dialog).queryByTestId("bot-trigger-service-linear"),
      ).toBeNull();
      expect(within(dialog).queryByText("Couldn't load Triggers.")).toBeNull();
      expect(
        within(dialog).queryByRole("textbox", { name: "Branch" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      // Nothing is held: the window closes without asking.
      await user.keyboard("{Escape}");

      expect(useBotSettingsDialogStore.getState().target).toBeNull();
      expect(opsOf(server, "bindings.update")).toHaveLength(0);
      expect(opsOf(server, "bindings.create")).toHaveLength(0);
      expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    },
  );

  it("sends a trigger edit on the section's Save, which then goes, with the window open", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [LINEAR_DESCRIPTOR],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await editTriggerService(user, dialog, "linear");
    const branch = await within(dialog).findByRole("textbox", {
      name: "Branch",
    });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.change(branch, { target: { value: "release" } });
    await waitFor(() => {
      expect(saveTriggersButton().disabled).toBe(false);
    });
    await user.click(saveTriggersButton());

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...LINEAR_ROW,
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("draws a stored row when the provider is listed with no installs, and draws GitHub beside it", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [
        {
          provider: "github",
          bindingSchema: PUSH_SCHEMA,
          installs: [{ installKey: "G1", accountDisplayName: "octocat" }],
        },
        { ...LINEAR_DESCRIPTOR, installs: [] },
      ],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Add by hand" }),
    );
    const linear = await within(dialog).findByTestId(
      "bot-trigger-service-linear",
    );
    expect(within(linear).getByText("Push")).toBeTruthy();
    expect(
      within(linear)
        .getByRole("button", { name: "Edit" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(linear).queryByRole("textbox", { name: "Branch" }),
    ).toBeNull();
    expect(
      within(dialog).getByTestId("bot-trigger-connectors-linear"),
    ).toBeTruthy();
    expect(within(dialog).getByText("GitHub")).toBeTruthy();
    expect(within(dialog).getByText("octocat")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    // Nothing is held: the window closes without asking.
    await user.keyboard("{Escape}");

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("does not draw a provider row the descriptor omits or delete its stored row", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
    });
    expect(
      within(dialog).queryByTestId("bot-trigger-service-linear"),
    ).toBeNull();
    expect(within(dialog).queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    // Nothing is held: the window closes without asking.
    await user.keyboard("{Escape}");

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("shows the load failure when the descriptor read is unavailable, and writes nothing", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptorsFailure: { kind: "unavailable" },
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("Couldn't load Triggers."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("textbox", { name: "Branch" }),
    ).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps a closed provider's edit when another provider's save lands", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW, JIRA_ROW],
      descriptors: [LINEAR_DESCRIPTOR, JIRA_DESCRIPTOR],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await editTriggerService(user, dialog, "linear");
    await editTriggerService(user, dialog, "jira");
    const linear = await within(dialog).findByTestId(
      "bot-trigger-param-lt1-push-branch",
    );
    const jira = await within(dialog).findByTestId(
      "bot-trigger-param-jt1-push-branch",
    );
    fireEvent.change(linear, { target: { value: "release" } });
    fireEvent.change(jira, { target: { value: "held" } });
    server.state.optionsClosed = ["J1"];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });

    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-jt1-push-branch").disabled).toBe(
        true,
      );
    });
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
      "release",
    );
    await user.click(saveTriggersButton());

    expect(
      await screen.findByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...LINEAR_ROW,
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);

    server.state.optionsClosed = [];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });
    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-jt1-push-branch").disabled).toBe(
        false,
      );
      expect(saveTriggersButton().disabled).toBe(false);
    });
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    await user.click(saveTriggersButton());

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(2);
    });
    await writesSettled();
    expect(opsOf(server, "bindings.update")).toHaveLength(2);
    expect(opsOf(server, "bindings.update")[0]).toMatchObject({
      op: "bindings.update",
      binding: { id: "lt1", installKey: "L1" },
    });
    expect(opsOf(server, "bindings.update")[1]).toMatchObject({
      op: "bindings.update",
      binding: {
        id: "jt1",
        installKey: "J1",
        triggers: [{ kind: "push", parameters: { branch: "held" } }],
      },
    });
  });

  it("does not close a reopened dialog when an older save answers", async () => {
    const { server, held } = await saveWithHeldAnswer(null);

    act(() => {
      closeBotSettings();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });
    const reopened = await screen.findByRole("dialog");
    const user = userEvent.setup();
    await user.click(within(reopened).getByRole("tab", { name: "Triggers" }));
    await within(reopened).findByRole("region", { name: "Triggers" });
    await editTriggerService(user, reopened, "linear");
    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
        "old",
      );
    });
    fireEvent.change(
      within(reopened).getByTestId("bot-trigger-param-lt1-push-branch"),
      { target: { value: "fresh" } },
    );

    server.state.bindingUpdateGate = null;
    held.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
      "fresh",
    );
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("gives a dialog opened again over a pending save its own form, which the old save's failure does not reach", async () => {
    const { server, held } = await saveWithHeldAnswer({ kind: "unavailable" });
    const pressedOn = useBotSettingsDialogStore.getState().target;

    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });
    const opening = useBotSettingsDialogStore.getState().target;
    expect(opening?.opening).not.toBe(pressedOn?.opening);
    const dialog = screen.getByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    expect(name).toHaveProperty("disabled", false);

    server.state.bindingUpdateGate = null;
    held.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).toBe(opening);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.queryByText(/^Couldn't save/)).toBeNull();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("drops an Archive confirm when the same bot is opened again, so it cannot archive", async () => {
    dialogState.secondBot = true;
    host.methods.add("epic.setChatArchived");
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    await openArchiveConfirm();
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });

    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(host.archived).toEqual([]);
  });

  it("keeps a dialog opened again open when an Archive confirmed on the earlier opening finishes", async () => {
    dialogState.secondBot = true;
    host.methods.add("epic.setChatArchived");
    const gate = deferred();
    host.archiveGate = gate.promise;
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    await user.click(await openArchiveConfirm());
    await waitFor(() => {
      expect(host.archived).toEqual([BOT_ID]);
    });
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });
    const opening = useBotSettingsDialogStore.getState().target;

    gate.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).toBe(opening);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("lists stored triggers read only for a person who may not change the bot's connectors", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW, { ...JIRA_ROW, scopeKey: "all" }],
      descriptors: [UNCONNECTED_GITHUB, LINEAR_DESCRIPTOR, JIRA_DESCRIPTOR],
      optionsClosed: ["J1"],
      canEditMentions: false,
      webhooks: webhookServer([ALERTS]),
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const region = within(
      await screen.findByRole("region", { name: "Triggers" }),
    );

    await waitFor(() => {
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    for (const [provider, row] of [
      ["linear", "1 repository"],
      ["jira", "All repositories"],
    ]) {
      const card = await region.findByTestId(`bot-trigger-service-${provider}`);
      expect(within(card).getByText(row)).toBeTruthy();
    }
    const webhook = await region.findByRole("region", { name: "Alerts" });
    expect(within(webhook).queryAllByRole("button")).toEqual([]);
    expect(region.queryByRole("button", { name: "Add by hand" })).toBeNull();
    expect(region.queryByRole("button", { name: "Ask in chat" })).toBeNull();
    expect(region.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(region.queryByRole("button", { name: "Connect Jira" })).toBeNull();
    expect(region.queryByRole("switch")).toBeNull();
    expect(region.queryByText(ASK_AN_ADMIN)).toBeNull();
    // Channels reads Slack's own list; Triggers reads none.
    expect(
      opsOf(server, "options.list").filter(
        (request) => request.query.provider !== "slack",
      ),
    ).toEqual([]);
  });

  // The answers a team bot's viewer gets: no service takes a mention.
  it("offers no control where no service takes mentions", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [LINEAR_DESCRIPTOR],
      canEditMentions: false,
      webhooks: webhookServer([ALERTS]),
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const region = within(
      await screen.findByRole("region", { name: "Triggers" }),
    );

    await region.findByRole("region", { name: "Alerts" });
    // The viewer's row takes the owner's place once the right is read.
    await waitFor(() => {
      const webhook = region.getByRole("region", { name: "Alerts" });
      expect(within(webhook).queryAllByRole("button")).toEqual([]);
    });
    expect(region.queryByRole("button", { name: "Add by hand" })).toBeNull();
    expect(region.queryByRole("button", { name: "Ask in chat" })).toBeNull();
  });

  it.each([
    { canEditMentions: false, lines: 1 },
    { canEditMentions: true, lines: 0 },
  ])(
    "with no trigger to list and canEdit $canEditMentions, draws $lines admin lines",
    async ({ canEditMentions, lines }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: [],
        descriptors: [UNCONNECTED_GITHUB, LINEAR_DESCRIPTOR],
        canEditMentions,
      });
      openDialogAtTab(server, OWNER_ID, false, "triggers");
      const region = within(
        await screen.findByRole("region", { name: "Triggers" }),
      );

      await waitFor(() => {
        expect(opsOf(server, "bindings.list").length).toBeGreaterThan(0);
        expect(opsOf(server, "places.list").length).toBeGreaterThan(0);
        expect(opsOf(server, "mentions.list").length).toBeGreaterThan(0);
        expect(dialogState.queryClient.isFetching()).toBe(0);
        expect(region.queryByTestId("bot-triggers-loading")).toBeNull();
      });
      expect(region.queryAllByText(ASK_AN_ADMIN)).toHaveLength(lines);
    },
  );

  it("draws no admin line beside a place the bot listens in", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [UNCONNECTED_GITHUB, LINEAR_DESCRIPTOR],
      places: placesPage({
        places: [placeRow({ place: "C1", name: "eng", level: "everything" })],
      }),
      canEditMentions: false,
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const region = within(
      await screen.findByRole("region", { name: "Triggers" }),
    );

    expect(await region.findByText(/eng/)).toBeTruthy();
    await waitFor(() => {
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(region.queryByText(ASK_AN_ADMIN)).toBeNull();
  });
});

/**
 * Opens the dialog, edits the Linear branch, and presses Save; the server
 * answers the update with `failure` (null: stores it) and holds that answer.
 */
async function saveWithHeldAnswer(
  failure: Server["state"]["bindingUpdateFailure"],
): Promise<{
  readonly server: Server;
  readonly held: Deferred;
}> {
  const held = deferred();
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [LINEAR_ROW],
    descriptors: [LINEAR_DESCRIPTOR],
    bindingUpdateFailure: failure,
    bindingUpdateGate: held.promise,
  });
  const user = userEvent.setup();
  openDialogAtTab(server, OWNER_ID, false, "triggers");

  const dialog = await screen.findByRole("dialog");
  await editTriggerService(user, dialog, "linear");
  const branch = await within(dialog).findByRole("textbox", {
    name: "Branch",
  });
  fireEvent.change(branch, { target: { value: "old" } });
  await waitFor(() => {
    expect(saveTriggersButton().disabled).toBe(false);
  });
  await user.click(saveTriggersButton());
  await waitFor(() => {
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });
  return { server, held };
}

/** Opens Archive bot's confirm; answers the confirm's action button. */
async function openArchiveConfirm(): Promise<HTMLElement> {
  act(() => {
    openBotConfirm({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
      view: "archive",
      opener: null,
      releaseAnchor: null,
    });
  });
  const archive = await screen.findByRole("button", { name: "Archive" });
  await waitFor(() => {
    expect(archive).toHaveProperty("disabled", false);
  });
  return archive;
}
