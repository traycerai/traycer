import {
  deferred,
  triggerInput,
  OWNER_ID,
  KEY,
  STORED,
  dialogState,
  openDialogAtTab,
  saveTriggersButton,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
  GITHUB_DESCRIPTOR,
  SENTRY_DESCRIPTOR,
  G1_ROW,
  G2_ROW,
  formSaveButton,
} from "./bot-settings-dialog-trigger-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  nothingCanBeSent,
  openService,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  buttonOf,
  createServer,
  DISABLED_SLACK,
  ENABLED_SLACK,
  binding,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

setupDialogChannelsHooks();

async function fillNewGithubTrigger(user: UserEvent): Promise<HTMLElement> {
  const form = await openService("GitHub (acme-org)");
  const g1 = within(form);
  const scope = await g1.findByTestId("bot-trigger-scope-github");
  await waitFor(() => expect(scope.textContent).toBe("Repo One"));
  await user.click(g1.getByTestId("bot-trigger-kind-new-github-push"));
  fireEvent.change(g1.getByTestId("bot-trigger-param-new-github-push-branch"), {
    target: { value: "g1-followup" },
  });
  return form;
}

async function refreshBindings(): Promise<void> {
  await act(async () => {
    await dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "bindings"],
    });
  });
}

async function editGithubInstall(
  dialog: HTMLElement,
  user: UserEvent,
  account: string,
): Promise<void> {
  const group = await within(dialog).findByRole("group", {
    name: `GitHub (${account})`,
  });
  const edit = await within(group).findByRole("button", { name: /^Edit / });
  await waitFor(() => expect(buttonOf(edit).disabled).toBe(false));
  await user.click(edit);
}

async function pauseGithubInstall(
  dialog: HTMLElement,
  user: UserEvent,
  account: "acme-org" | "octo-org",
): Promise<void> {
  const group = await within(dialog).findByRole("group", {
    name: `GitHub (${account})`,
  });
  const installKey = account === "acme-org" ? "G1" : "G2";
  await user.click(
    await within(group).findByRole("switch", {
      name: `Pause repo:${installKey}`,
    }),
  );
}

async function openTab(dialog: HTMLElement, user: UserEvent, name: string) {
  await user.click(within(dialog).getByRole("tab", { name }));
  return within(dialog).findByRole("region", { name });
}

describe("bot settings dialog stored trigger edits and removals", () => {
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
    await user.click(
      await within(dialog).findByRole("button", { name: /^Edit / }),
    );
    const event = await within(dialog).findByTestId(
      "bot-trigger-kind-sentry-binding-issue.resolved",
    );
    await user.click(event);
    expect(formSaveButton().disabled).toBe(true);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    await user.click(
      within(dialog).getByTestId("bot-trigger-remove-sentry-binding"),
    );
    await waitFor(() => {
      expect(saveTriggersButton().disabled).toBe(false);
    });
    await user.click(saveTriggersButton());

    await writesSettled();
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
    expect(nothingCanBeSent()).toBe(true);

    await editGithubInstall(dialog, user, "octo-org");
    fireEvent.change(triggerInput("bot-trigger-param-g2-push-branch"), {
      target: { value: "g2-release" },
    });
    await user.click(discard);
    expect(name).toHaveProperty("value", "Release Bot");
    expect(triggerInput("bot-trigger-param-g2-push-branch").value).toBe(
      "g2-release",
    );
    await waitFor(() => {
      expect(formSaveButton().disabled).toBe(false);
    });
    await user.click(formSaveButton());
    await writesSettled();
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
    await user.click(
      await within(dialog).findByTestId("bot-trigger-remove-g1"),
    );
    await user.click(within(dialog).getByTestId("bot-trigger-remove-g2"));
    server.state.removeGate = held.promise;
    await user.click(saveTriggersButton());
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
      "Couldn't save Triggers. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(nothingCanBeSent()).toBe(true);
    expect(opsOf(server, "bindings.remove")).toMatchObject([
      { query: { bindingId: "g1" } },
    ]);
    expect(server.state.bindings).toEqual([G2_ROW]);

    server.state.listedInstall = null;
    await refreshBindings();
    await waitFor(() => {
      expect(saveTriggersButton().disabled).toBe(false);
    });
    await user.click(saveTriggersButton());
    await writesSettled();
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
  const g1Pause = {
    write: {
      bindingId: "g1",
      paused: true,
    },
  };
  const g2Pause = {
    write: {
      bindingId: "g2",
      paused: true,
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
      await pauseGithubInstall(dialog, user, "octo-org");
      if (removing) {
        await pauseGithubInstall(dialog, user, "acme-org");
        await user.click(screen.getByTestId("bot-trigger-remove-old-g1"));
        await user.click(screen.getByTestId("bot-trigger-remove-old-g2"));
        server.state.removeGate = held.promise;
        await fillNewGithubTrigger(user);
      } else {
        await editGithubInstall(dialog, user, "acme-org");
        fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
          target: { value: "g1-release" },
        });
        server.state.bindingUpdateGate = held.promise;
      }
      await user.click(formSaveButton());
      const firstOp = removing ? "bindings.remove" : "bindings.update";
      await waitFor(() => expect(opsOf(server, firstOp)).toHaveLength(1));

      server.state.listedInstall = "G1";
      await refreshBindings();
      await waitFor(() =>
        expect(
          within(dialog).queryByRole("group", { name: "GitHub (octo-org)" }),
        ).toBeNull(),
      );
      held.resolve();

      await within(dialog).findByText(
        "Couldn't save Triggers. Save again to retry.",
      );
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      expect(nothingCanBeSent()).toBe(true);
      const g1Removal = { query: { bindingId: "old-g1" } };
      expect(opsOf(server, "bindings.remove")).toMatchObject(
        removing ? [g1Removal] : [],
      );
      expect(opsOf(server, "bindings.update")).toMatchObject(
        removing ? [] : [g1Update],
      );
      expect(opsOf(server, "bindings.state")).toMatchObject(
        removing ? [g1Pause] : [],
      );
      expect(opsOf(server, "bindings.create")).toMatchObject(
        removing ? [g1Create] : [],
      );

      server.state.listedInstall = null;
      await refreshBindings();
      const g2Group = await within(dialog).findByRole("group", {
        name: "GitHub (octo-org)",
      });
      expect(
        await within(g2Group).findByRole("switch", { name: /^Resume / }),
      ).toBeTruthy();
      await waitFor(() => expect(saveTriggersButton().disabled).toBe(false));
      await user.click(saveTriggersButton());
      await writesSettled();
      expect(opsOf(server, "bindings.remove")).toMatchObject(
        removing ? [g1Removal, { query: { bindingId: "old-g2" } }] : [],
      );
      expect(opsOf(server, "bindings.update")).toMatchObject(
        removing ? [] : [g1Update],
      );
      expect(opsOf(server, "bindings.state")).toMatchObject(
        removing ? [g1Pause, g2Pause] : [g2Pause],
      );
      expect(opsOf(server, "bindings.create")).toHaveLength(removing ? 1 : 0);
    },
  );

  it.each(["update", "removal"] as const)(
    "keeps the G2 pause and new G1 trigger pending when the list fails during a G1 %s",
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
      await pauseGithubInstall(dialog, user, "octo-org");
      if (updating) {
        await editGithubInstall(dialog, user, "acme-org");
        fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
          target: { value: "g1-release" },
        });
        server.state.bindingUpdateGate = held.promise;
      } else {
        const g1 = await within(dialog).findByRole("group", {
          name: "GitHub (acme-org)",
        });
        await user.click(within(g1).getByTestId("bot-trigger-remove-g1"));
        server.state.removeGate = held.promise;
        await fillNewGithubTrigger(user);
      }
      await user.click(formSaveButton());
      const firstOp = updating ? "bindings.update" : "bindings.remove";
      await waitFor(() => expect(opsOf(server, firstOp)).toHaveLength(1));

      server.state.bindingsFailure = { kind: "unavailable" };
      await refreshBindings();
      const triggers = within(dialog).getByRole("region", { name: "Triggers" });
      await within(triggers).findByText("Couldn't load Triggers.");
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
      expect(opsOf(server, "bindings.state")).toEqual([]);
      expect(opsOf(server, "bindings.create")).toEqual([]);
      expect(nothingCanBeSent()).toBe(true);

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
      if (updating) {
        const g2Group = await within(dialog).findByRole("group", {
          name: "GitHub (octo-org)",
        });
        expect(
          await within(g2Group).findByRole("switch", { name: /^Resume / }),
        ).toBeTruthy();
        await editGithubInstall(dialog, user, "acme-org");
        await within(dialog).findByDisplayValue("g1-newer");
        await user.click(
          within(dialog).getByRole("button", { name: "Cancel" }),
        );
        await waitFor(() => expect(saveTriggersButton().disabled).toBe(false));
        expect(opsOf(server, "bindings.update")).toMatchObject(g1Updates);
        await user.click(saveTriggersButton());
      } else {
        await within(dialog).findByDisplayValue("g1-followup");
        await waitFor(() => expect(formSaveButton().disabled).toBe(false));
        expect(opsOf(server, "bindings.create")).toEqual([]);
        await user.click(formSaveButton());
      }
      await writesSettled();
      expect(opsOf(server, "bindings.remove")).toMatchObject(g1Removals);
      expect(opsOf(server, "bindings.update")).toMatchObject(g1Updates);
      expect(opsOf(server, "bindings.state")).toMatchObject([g2Pause]);
      expect(opsOf(server, "bindings.create")).toMatchObject(
        updating ? [] : [g1Create],
      );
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
      await waitFor(() =>
        expect(opsOf(server, "bindings.remove")).toHaveLength(1),
      );
      await writesSettled();
      const removal = { query: { bindingId: STORED.id } };
      expect(opsOf(server, "bindings.remove")).toMatchObject([removal]);

      await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
      const triggerDialog = dialog;
      const triggers = await within(triggerDialog).findByRole("region", {
        name: "Triggers",
      });
      await pauseGithubInstall(triggerDialog, user, "octo-org");
      await editGithubInstall(triggerDialog, user, "acme-org");
      fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
        target: { value: "g1-release" },
      });
      server.state.bindingUpdateGate = g1UpdateGate.promise;
      await user.click(formSaveButton());
      await waitFor(() =>
        expect(opsOf(server, "bindings.update")).toMatchObject([g1Update]),
      );

      const queryKey = ["bot-connector-settings", "bindings"];
      if (read === "unavailable") {
        server.state.bindingsFailure = { kind: "unavailable" };
        await refreshBindings();
        await within(triggers).findByText("Couldn't load Triggers.");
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
      expect(opsOf(server, "bindings.state")).toEqual([]);

      await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      if (read === "unavailable") {
        expect(nothingCanBeSent()).toBe(true);
        server.state.bindingsFailure = null;
        await user.click(
          within(triggers).getByRole("button", { name: "Retry" }),
        );
      }
      const g2Group = await within(triggerDialog).findByRole("group", {
        name: "GitHub (octo-org)",
      });
      expect(
        await within(g2Group).findByRole("switch", { name: /^Resume / }),
      ).toBeTruthy();
      await waitFor(() => expect(saveTriggersButton().disabled).toBe(false));
      expect(opsOf(server, "bindings.update")).toMatchObject(firstUpdates);
      await user.click(saveTriggersButton());
      await writesSettled();
      expect(opsOf(server, "bindings.remove")).toMatchObject([removal]);
      expect(opsOf(server, "bindings.update")).toMatchObject(firstUpdates);
      expect(opsOf(server, "bindings.state")).toMatchObject([g2Pause]);
    },
  );
});
