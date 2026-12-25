import { nothingCanBeSent } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  deferred,
  triggerInput,
  OWNER_ID,
  dialogState,
  openDialogAtTab,
  addTriggerButton,
  setupDialogChannelsHooks,
  saveTriggersButton,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
  GITHUB_DESCRIPTOR,
  SENTRY_DESCRIPTOR,
  G1_ROW,
  G2_ROW,
  chooseScope,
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
import { openService } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  createServer,
  DISABLED_SLACK,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

setupDialogChannelsHooks();

async function openNewTrigger(server: Server, name: string): Promise<void> {
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  await openService(name);
}

async function openStoredTriggers(
  server: Server,
  user: UserEvent,
): Promise<void> {
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  const dialog = await screen.findByRole("dialog");
  const triggers = await within(dialog).findByRole("region", {
    name: "Triggers",
  });
  for (const edit of await within(triggers).findAllByRole("button", {
    name: "Edit",
  })) {
    await user.click(edit);
  }
}

describe("bot settings dialog trigger drafts", () => {
  it.each([
    { draft: "a completed draft", laterPage: false },
    { draft: "a checked event without a scope", laterPage: true },
  ])(
    "saves G2 while G1 disconnects with $draft and then recovers",
    async ({ laterPage }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: [],
        descriptors: [GITHUB_DESCRIPTOR],
        options: [{ key: "repo:1", label: "Repo One" }],
        moreOptions: laterPage ? [{ key: "repo:2", label: "Repo Two" }] : null,
      });
      const user = userEvent.setup();
      await openNewTrigger(server, "GitHub (acme-org)");

      const dialog = await screen.findByRole("dialog");
      const g1 = within(dialog).getByRole("group", {
        name: "GitHub (acme-org)",
      });
      const g1Scope = await within(g1).findByRole("combobox", {
        name: "Scope",
      });
      // One finished place is chosen by itself; a list with More is not.
      await waitFor(() =>
        expect(g1Scope.textContent).toBe(
          laterPage ? "Choose a repository" : "Repo One",
        ),
      );
      await user.click(within(g1).getByRole("checkbox", { name: "Push" }));
      await openService("GitHub (octo-org)");
      const g2 = within(dialog).getByRole("group", {
        name: "GitHub (octo-org)",
      });
      const g2Scope = await within(g2).findByRole("combobox", {
        name: "Scope",
      });
      if (laterPage) {
        server.state.optionsClosed = ["G1"];
        await user.click(within(g1).getByTestId("bot-trigger-more-github"));
      } else {
        fireEvent.change(within(g1).getByRole("textbox", { name: "Branch" }), {
          target: { value: "g1-branch" },
        });
        expect(addTriggerButton(g2).disabled).toBe(false);
        server.state.optionsClosed = ["G1"];
        await act(async () => {
          await dialogState.queryClient.invalidateQueries({
            queryKey: ["bot-connector-settings", "options"],
          });
        });
      }
      await within(g1).findByTestId("bot-trigger-connectors-github");
      expect(nothingCanBeSent()).toBe(true);
      expect(opsOf(server, "bindings.create")).toHaveLength(0);

      await chooseScope(user, g2Scope, "Repo One");
      await user.click(within(g2).getByRole("checkbox", { name: "Push" }));
      fireEvent.change(within(g2).getByRole("textbox", { name: "Branch" }), {
        target: { value: "g2-branch" },
      });
      await user.click(addTriggerButton(g2));
      await within(dialog).findByText(
        "Couldn't save Triggers. Add again to retry.",
      );
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      const g2Write = {
        binding: {
          installKey: "G2",
          triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
        },
      };
      expect(opsOf(server, "bindings.create")).toMatchObject([g2Write]);
      await writesSettled();
      expect(nothingCanBeSent()).toBe(true);

      server.state.optionsClosed = [];
      await act(async () => {
        await dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "options"],
        });
      });
      if (laterPage) {
        const scope = await within(g1).findByRole("combobox", {
          name: "Scope",
        });
        expect(
          within(g1)
            .getByRole("checkbox", { name: "Push" })
            .getAttribute("aria-checked"),
        ).toBe("true");
        await chooseScope(user, scope, "Repo One");
        fireEvent.change(within(g1).getByRole("textbox", { name: "Branch" }), {
          target: { value: "g1-branch" },
        });
      } else {
        expect(await within(g1).findByDisplayValue("g1-branch")).toBeTruthy();
      }
      await waitFor(() => {
        expect(addTriggerButton(g1).disabled).toBe(false);
      });
      await user.click(addTriggerButton(g1));
      await waitFor(() => {
        expect(opsOf(server, "bindings.create")).toHaveLength(2);
      });
      await writesSettled();
      expect(opsOf(server, "bindings.create")).toMatchObject([
        g2Write,
        {
          binding: {
            installKey: "G1",
            triggers: [{ kind: "push", parameters: { branch: "g1-branch" } }],
          },
        },
      ]);
    },
  );

  it("saves G2 while holding an absent G1 binding edit, then restores G1's edit", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [G1_ROW, G2_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    await openStoredTriggers(server, user);

    const dialog = await screen.findByRole("dialog");
    const g1Branch = await within(dialog).findByTestId(
      "bot-trigger-param-g1-push-branch",
    );
    const g2Branch = await within(dialog).findByTestId(
      "bot-trigger-param-g2-push-branch",
    );
    fireEvent.change(g1Branch, { target: { value: "g1-release" } });
    fireEvent.change(g2Branch, { target: { value: "g2-hotfix" } });

    server.state.optionsClosed = ["G1"];
    server.state.bindings = [G2_ROW];
    await act(async () => {
      await Promise.all([
        dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "options"],
        }),
        dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "bindings"],
        }),
      ]);
    });
    await within(dialog).findByTestId("bot-trigger-connectors-github");
    expect(
      within(dialog).queryByTestId("bot-trigger-param-g1-push-branch"),
    ).toBeNull();
    expect(triggerInput("bot-trigger-param-g2-push-branch").value).toBe(
      "g2-hotfix",
    );
    await user.click(saveTriggersButton());
    await within(dialog).findByText(
      "Couldn't save Triggers. Save again to retry.",
    );
    await writesSettled();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(nothingCanBeSent()).toBe(true);
    const g2Write = {
      binding: {
        id: "g2",
        installKey: "G2",
        triggers: [{ kind: "push", parameters: { branch: "g2-hotfix" } }],
      },
    };
    expect(opsOf(server, "bindings.update")).toMatchObject([g2Write]);

    server.state.optionsClosed = [];
    server.state.bindings = [G1_ROW, ...server.state.bindings];
    await act(async () => {
      await Promise.all([
        dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "options"],
        }),
        dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "bindings"],
        }),
      ]);
    });
    // The returned row is collapsed again; its held edit shows once it is opened.
    await user.click(
      await within(
        await within(dialog).findByRole("group", { name: "GitHub (acme-org)" }),
      ).findByRole("button", { name: "Edit" }),
    );
    expect(await within(dialog).findByDisplayValue("g1-release")).toBeTruthy();
    await waitFor(() => {
      expect(saveTriggersButton().disabled).toBe(false);
    });
    await user.click(saveTriggersButton());
    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(2);
    });
    await writesSettled();
    expect(opsOf(server, "bindings.update")).toMatchObject([
      g2Write,
      {
        binding: {
          id: "g1",
          installKey: "G1",
          triggers: [{ kind: "push", parameters: { branch: "g1-release" } }],
        },
      },
    ]);
  });

  it("keeps Add off for a checked event without a scope while a bindings read is pending or fails", async () => {
    const held = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptors: [GITHUB_DESCRIPTOR],
      bindings: [],
      options: [
        { key: "repo:1", label: "Repo One" },
        { key: "repo:2", label: "Repo Two" },
      ],
    });
    const user = userEvent.setup();
    await openNewTrigger(server, "GitHub (acme-org)");

    const dialog = await screen.findByRole("dialog");
    const card = within(dialog).getByRole("group", {
      name: "GitHub (acme-org)",
    });
    await within(card).findByRole("combobox", { name: "Scope" });
    await user.click(within(card).getByRole("checkbox", { name: "Push" }));
    expect(nothingCanBeSent()).toBe(true);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);

    const reads = opsOf(server, "bindings.list").length;
    server.state.bindingsFailure = { kind: "unavailable" };
    server.state.bindingsGate = held.promise;
    act(() => {
      void dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(reads + 1);
    });
    expect(nothingCanBeSent()).toBe(true);
    held.resolve();
    server.state.bindingsGate = null;
    await within(dialog).findByText("Couldn't load Triggers.");
    expect(nothingCanBeSent()).toBe(true);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
  });

  it("writes nothing for a Sentry place with no event, or after its event is unticked", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [SENTRY_DESCRIPTOR],
      options: [
        { key: "all", label: "All projects" },
        { key: "project:123", label: "Inbox" },
      ],
    });
    const user = userEvent.setup();
    await openNewTrigger(server, "Sentry");

    const dialog = await screen.findByRole("dialog");
    const card = within(dialog).getByRole("group", { name: "Sentry" });
    const scope = await within(card).findByRole("combobox", { name: "Scope" });
    await chooseScope(user, scope, "Inbox");
    expect(scope.textContent).toContain("Inbox");
    expect(nothingCanBeSent()).toBe(true);

    const event = within(card).getByRole("checkbox", {
      name: "Issue resolved",
    });
    await user.click(event);
    expect(event.getAttribute("aria-checked")).toBe("true");
    expect(addTriggerButton(card).disabled).toBe(false);
    await user.click(event);
    expect(event.getAttribute("aria-checked")).toBe("false");
    expect(nothingCanBeSent()).toBe(true);
    // Nothing is held: the window closes without asking.
    await user.keyboard("{Escape}");

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
  });
});
