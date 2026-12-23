import {
  deferred,
  triggerInput,
  OWNER_ID,
  KEY,
  STORED,
  dialogState,
  openDialogAtTab,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  GITHUB_DESCRIPTOR,
  SENTRY_DESCRIPTOR,
  G1_ROW,
  G2_ROW,
} from "./bot-settings-dialog-trigger-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { openService } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  buttonOf,
  createServer,
  DISABLED_SLACK,
  ENABLED_SLACK,
  binding,
  nth,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { navigateToSettingsSection } from "@/lib/settings-navigation";

vi.mock("@/lib/settings-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings-navigation")>()),
  navigateToSettingsSection: vi.fn(),
}));

setupDialogChannelsHooks();

async function fillNewGithubTrigger(
  user: UserEvent,
  card: HTMLElement,
): Promise<void> {
  await openService("GitHub (acme-org)");
  const g1 = within(card);
  const scope = await g1.findByRole("combobox", { name: "Scope" });
  await waitFor(() => expect(scope.textContent).toBe("Repo One"));
  await user.click(g1.getByTestId("bot-trigger-kind-new-github-push"));
  fireEvent.change(g1.getByTestId("bot-trigger-param-new-github-push-branch"), {
    target: { value: "g1-followup" },
  });
}

async function refreshBindings(): Promise<void> {
  await act(async () => {
    await dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "bindings"],
    });
  });
}

async function openStoredTriggerRows(dialog: HTMLElement, user: UserEvent) {
  const triggers = within(dialog).getByRole("region", { name: "Triggers" });
  const edits = within(triggers).queryAllByRole("button", { name: "Edit" });
  for (const edit of edits) await user.click(edit);
  return triggers;
}

async function editGithubInstall(
  dialog: HTMLElement,
  user: UserEvent,
  account: string,
): Promise<void> {
  const group = await within(dialog).findByRole("group", {
    name: `GitHub (${account})`,
  });
  const edit = await within(group).findByRole("button", { name: "Edit" });
  await waitFor(() => expect(buttonOf(edit).disabled).toBe(false));
  await user.click(edit);
}

async function openTab(dialog: HTMLElement, user: UserEvent, name: string) {
  await user.click(within(dialog).getByRole("tab", { name }));
  return within(dialog).findByRole("region", { name });
}

describe("bot settings dialog stored trigger edits and removals", () => {
  it("sends a bot with no trigger service to Connectors", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [],
      options: [],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("No services yet")).not.toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Open Connectors" }),
    );

    expect(navigateToSettingsSection).toHaveBeenCalledWith("mcp-servers");
  });

  it("requires explicit removal when the last stored event is unchecked", async () => {
    const existing: ConnectorBindingWrite = {
      ...binding("sentry-binding", "all", [
        { kind: "issue.resolved", parameters: {} },
      ]),
      ...KEY,
      provider: "sentry",
      installKey: "S1",
    };
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [existing],
      descriptors: [SENTRY_DESCRIPTOR],
      options: [
        { key: "all", label: "All projects" },
        { key: "project:123", label: "Inbox" },
      ],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await openStoredTriggerRows(dialog, user);
    const event = await within(dialog).findByTestId(
      "bot-trigger-kind-sentry-binding-issue.resolved",
    );
    await user.click(event);
    expect(
      within(dialog).getByText(
        "Select at least one event or remove this trigger.",
      ),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    await user.click(
      within(dialog).getByTestId("bot-trigger-remove-sentry-binding"),
    );
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("discards an unavailable G1 removal while preserving G2's edit", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [G1_ROW, G2_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await openStoredTriggerRows(dialog, user);
    await user.click(
      await within(dialog).findByTestId("bot-trigger-remove-g1"),
    );
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Release Bot" } });
    await openTab(dialog, user, "Triggers");

    server.state.bindings = [G2_ROW];
    await refreshBindings();
    const discard = await within(dialog).findByRole("button", {
      name: "Discard unavailable edits",
    });
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(triggerInput("bot-trigger-param-g2-push-branch"), {
      target: { value: "g2-release" },
    });
    await user.click(discard);
    expect(name).toHaveProperty("value", "Release Bot");
    expect(triggerInput("bot-trigger-param-g2-push-branch").value).toBe(
      "g2-release",
    );
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toEqual([]);
    expect(opsOf(server, "bindings.update")).toMatchObject([
      {
        binding: {
          id: "g2",
          installKey: "G2",
          triggers: [{ kind: "push", parameters: { branch: "g2-release" } }],
        },
      },
    ]);
  });

  it("holds G2 removal until its row returns after G1 removal settles", async () => {
    const held = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [G1_ROW, G2_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await openStoredTriggerRows(dialog, user);
    await user.click(
      await within(dialog).findByTestId("bot-trigger-remove-g1"),
    );
    await user.click(within(dialog).getByTestId("bot-trigger-remove-g2"));
    server.state.removeGate = held.promise;
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toMatchObject([
        { query: { bindingId: "g1" } },
      ]);
    });

    server.state.listedInstall = "G1";
    await refreshBindings();
    held.resolve();
    server.state.removeGate = null;
    await within(dialog).findByText(
      "Couldn't save triggers. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "bindings.remove")).toMatchObject([
      { query: { bindingId: "g1" } },
    ]);
    expect(server.state.bindings).toEqual([G2_ROW]);

    server.state.listedInstall = null;
    await refreshBindings();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toMatchObject([
      { query: { bindingId: "g1" } },
      { query: { bindingId: "g2" } },
    ]);
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });

  const g1Update = {
    binding: {
      id: "g1",
      installKey: "G1",
      triggers: [{ kind: "push", parameters: { branch: "g1-release" } }],
    },
  };
  const g2Update = {
    binding: {
      id: "g2",
      installKey: "G2",
      triggers: [{ kind: "push", parameters: { branch: "g2-release" } }],
    },
  };
  const g1Create = {
    binding: {
      installKey: "G1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "g1-followup" } }],
    },
  };

  it.each(["removal", "update"] as const)(
    "holds missing G2 edits and continues G1 writes after a refresh during a G1 %s",
    async (first) => {
      const held = deferred();
      // With removals, the missing update comes before the valid one. With
      // updates alone, the missing row is the only reason for a partial save.
      const removing = first === "removal";
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: removing
          ? [
              { ...G1_ROW, id: "old-g1", scopeKey: "repo:old" },
              { ...G2_ROW, id: "old-g2", scopeKey: "repo:old" },
              G2_ROW,
              G1_ROW,
            ]
          : [G1_ROW, G2_ROW],
        descriptors: [GITHUB_DESCRIPTOR],
        options: [{ key: "repo:1", label: "Repo One" }],
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "triggers");
      const dialog = await screen.findByRole("dialog");
      await openStoredTriggerRows(dialog, user);
      const g1 = nth(
        await within(dialog).findAllByTestId("bot-trigger-service-github"),
        0,
      );
      fireEvent.change(triggerInput("bot-trigger-param-g2-push-branch"), {
        target: { value: "g2-release" },
      });
      fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
        target: { value: "g1-release" },
      });
      if (removing) {
        await user.click(screen.getByTestId("bot-trigger-remove-old-g1"));
        await user.click(screen.getByTestId("bot-trigger-remove-old-g2"));
        server.state.removeGate = held.promise;
      } else {
        server.state.bindingUpdateGate = held.promise;
      }
      await fillNewGithubTrigger(user, g1);
      await user.click(saveButton());
      const firstOp = removing ? "bindings.remove" : "bindings.update";
      await waitFor(() => expect(opsOf(server, firstOp)).toHaveLength(1));

      server.state.listedInstall = "G1";
      await refreshBindings();
      await waitFor(() =>
        expect(
          screen.queryByTestId("bot-trigger-param-g2-push-branch"),
        ).toBeNull(),
      );
      held.resolve();

      await within(dialog).findByText(
        "Couldn't save triggers. Save again to retry.",
      );
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      expect(saveButton().disabled).toBe(true);
      const g1Removal = { query: { bindingId: "old-g1" } };
      expect(opsOf(server, "bindings.remove")).toMatchObject(
        removing ? [g1Removal] : [],
      );
      expect(opsOf(server, "bindings.update")).toMatchObject([g1Update]);
      expect(opsOf(server, "bindings.create")).toMatchObject([g1Create]);

      server.state.listedInstall = null;
      await refreshBindings();
      await editGithubInstall(dialog, user, "octo-org");
      expect(triggerInput("bot-trigger-param-g2-push-branch").value).toBe(
        "g2-release",
      );
      await user.click(saveButton());
      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      expect(opsOf(server, "bindings.remove")).toMatchObject(
        removing ? [g1Removal, { query: { bindingId: "old-g2" } }] : [],
      );
      expect(opsOf(server, "bindings.update")).toMatchObject([
        g1Update,
        g2Update,
      ]);
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    },
  );

  it.each(["update", "removal"] as const)(
    "keeps the G2 update and new G1 trigger pending when the list fails during a G1 %s",
    async (first) => {
      const held = deferred();
      const updating = first === "update";
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: [G1_ROW, G2_ROW],
        descriptors: [GITHUB_DESCRIPTOR],
        options: [{ key: "repo:1", label: "Repo One" }],
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "triggers");
      const dialog = await screen.findByRole("dialog");
      await openStoredTriggerRows(dialog, user);
      const g1 = nth(
        await within(dialog).findAllByTestId("bot-trigger-service-github"),
        0,
      );
      fireEvent.change(triggerInput("bot-trigger-param-g2-push-branch"), {
        target: { value: "g2-release" },
      });
      if (updating) {
        fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
          target: { value: "g1-release" },
        });
        server.state.bindingUpdateGate = held.promise;
      } else {
        await user.click(within(g1).getByTestId("bot-trigger-remove-g1"));
        server.state.removeGate = held.promise;
      }
      await fillNewGithubTrigger(user, g1);
      await user.click(saveButton());
      const firstOp = updating ? "bindings.update" : "bindings.remove";
      await waitFor(() => expect(opsOf(server, firstOp)).toHaveLength(1));

      server.state.bindingsFailure = { kind: "unavailable" };
      await refreshBindings();
      const triggers = within(dialog).getByRole("region", { name: "Triggers" });
      await within(triggers).findByText("Couldn't load triggers.");
      expect(triggers.getAttribute("aria-busy")).toBe("true");
      const reads = opsOf(server, "bindings.list").length;
      held.resolve();
      await waitFor(() => {
        expect(opsOf(server, "bindings.list").length).toBeGreaterThan(reads);
        expect(
          screen.queryByRole("region", { name: "Triggers", busy: true }),
        ).toBeNull();
      });
      const g1Updates = updating ? [g1Update] : [];
      const g1Removals = updating ? [] : [{ query: { bindingId: "g1" } }];
      expect(opsOf(server, "bindings.update")).toMatchObject(g1Updates);
      expect(opsOf(server, "bindings.remove")).toMatchObject(g1Removals);
      expect(opsOf(server, "bindings.create")).toEqual([]);
      expect(saveButton().disabled).toBe(true);

      if (updating) {
        // A later change would expose a replay of the acknowledged G1 edit.
        server.state.bindings = [
          {
            ...G1_ROW,
            updatedAt: "2026-12-12T11:00:00.000Z",
            triggers: [{ kind: "push", parameters: { branch: "g1-newer" } }],
          },
          G2_ROW,
        ];
      }
      server.state.bindingsFailure = null;
      await user.click(within(triggers).getByRole("button", { name: "Retry" }));
      await openStoredTriggerRows(dialog, user);
      await screen.findByDisplayValue("g2-release");
      await within(dialog).findByDisplayValue("g1-followup");
      if (updating) await within(dialog).findByDisplayValue("g1-newer");
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      expect(opsOf(server, "bindings.update")).toMatchObject(g1Updates);
      expect(opsOf(server, "bindings.create")).toEqual([]);
      await user.click(saveButton());
      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      expect(opsOf(server, "bindings.remove")).toMatchObject(g1Removals);
      expect(opsOf(server, "bindings.update")).toMatchObject([
        ...g1Updates,
        g2Update,
      ]);
      expect(opsOf(server, "bindings.create")).toMatchObject([g1Create]);
    },
  );

  it.each(["unavailable", "invalidated"] as const)(
    "keeps G2 pending after a Slack removal and an %s binding-list refresh",
    async (read) => {
      const g1UpdateGate = deferred();
      const server = createServer({
        channels: [ENABLED_SLACK],
        bindings: [STORED, G1_ROW, G2_ROW],
        descriptors: [GITHUB_DESCRIPTOR],
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");
      const channels = await within(dialog).findByRole("region", {
        name: "Channels",
      });
      await user.click(within(channels).getByRole("button", { name: "Slack" }));
      const slack = await screen.findByRole("dialog", { name: "Slack" });
      const generalRule = await within(slack).findByRole("button", {
        name: /Starts on for #general:/,
      });
      await user.click(generalRule);
      await user.click(
        within(slack).getByRole("button", { name: "Remove #general" }),
      );
      await user.click(screen.getByRole("button", { name: "Close Slack" }));
      await user.click(saveButton());
      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      const removal = { query: { bindingId: STORED.id } };
      expect(opsOf(server, "bindings.remove")).toMatchObject([removal]);

      openDialogAtTab(server, OWNER_ID, false, "triggers");
      const triggerDialog = await screen.findByRole("dialog");
      const triggers = await within(triggerDialog).findByRole("region", {
        name: "Triggers",
      });
      await openStoredTriggerRows(triggerDialog, user);
      fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
        target: { value: "g1-release" },
      });
      fireEvent.change(triggerInput("bot-trigger-param-g2-push-branch"), {
        target: { value: "g2-release" },
      });
      server.state.bindingUpdateGate = g1UpdateGate.promise;
      await user.click(saveButton());
      await waitFor(() =>
        expect(opsOf(server, "bindings.update")).toMatchObject([g1Update]),
      );

      const queryKey = ["bot-connector-settings", "bindings"];
      if (read === "unavailable") {
        server.state.bindingsFailure = { kind: "unavailable" };
        await refreshBindings();
        await within(triggers).findByText("Couldn't load triggers.");
      } else {
        await act(async () => {
          await dialogState.queryClient.invalidateQueries({
            queryKey,
            refetchType: "none",
          });
        });
      }

      const firstUpdates = [g1Update];
      g1UpdateGate.resolve();
      server.state.bindingUpdateGate = null;
      const reads = opsOf(server, "bindings.list").length;
      await waitFor(() => {
        expect(opsOf(server, "bindings.list").length).toBeGreaterThan(reads);
        expect(dialogState.queryClient.isFetching({ queryKey })).toBe(0);
      });
      expect(opsOf(server, "bindings.update")).toMatchObject(firstUpdates);

      await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      if (read === "unavailable") {
        expect(saveButton().disabled).toBe(true);
        server.state.bindingsFailure = null;
        await user.click(
          within(triggers).getByRole("button", { name: "Retry" }),
        );
      }
      await openStoredTriggerRows(triggerDialog, user);
      await within(triggerDialog).findByDisplayValue("g2-release");
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      expect(opsOf(server, "bindings.update")).toMatchObject(firstUpdates);
      await user.click(saveButton());
      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      expect(opsOf(server, "bindings.remove")).toMatchObject([removal]);
      expect(opsOf(server, "bindings.update")).toMatchObject([
        ...firstUpdates,
        g2Update,
      ]);
    },
  );
});
