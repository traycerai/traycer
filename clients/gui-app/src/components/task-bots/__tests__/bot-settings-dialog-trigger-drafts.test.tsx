import {
  deferred,
  OWNER_ID,
  dialogState,
  openDialogAtTab,
  setupDialogChannelsHooks,
  saveTriggersButton,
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
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  choosePlace,
  nothingCanBeSent,
  openPlaces,
  openService,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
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

async function refreshOptions(): Promise<void> {
  await act(async () => {
    await dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "options"],
    });
  });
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
        name: "New GitHub (acme-org) trigger",
      });
      const g1Scope = await within(g1).findByTestId("bot-trigger-scope-github");
      // One finished place is chosen by itself; a list with later pages is not.
      await waitFor(() =>
        expect(g1Scope.textContent).toBe(
          laterPage ? "Choose a repository" : "Repo One",
        ),
      );
      await user.click(within(g1).getByRole("checkbox", { name: "Push" }));
      if (laterPage) {
        server.state.optionsClosed = ["G1"];
        await openPlaces(user, "github");
      } else {
        fireEvent.change(within(g1).getByRole("textbox", { name: "Branch" }), {
          target: { value: "g1-branch" },
        });
        expect(formSaveButton().disabled).toBe(false);
        server.state.optionsClosed = ["G1"];
        await refreshOptions();
      }
      await within(dialog).findByTestId("bot-trigger-connectors-github");
      expect(nothingCanBeSent()).toBe(true);
      expect(opsOf(server, "bindings.create")).toHaveLength(0);

      // Reconnecting while G1 is still picked restores the open draft intact.
      server.state.optionsClosed = [];
      await refreshOptions();
      const restored = await within(dialog).findByRole("group", {
        name: "New GitHub (acme-org) trigger",
      });
      expect(
        within(restored)
          .getByRole("checkbox", { name: "Push" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      if (!laterPage) {
        expect(
          await within(restored).findByDisplayValue("g1-branch"),
        ).toBeTruthy();
      }

      // Disconnecting G1 again still lets G2 open and save on its own.
      server.state.optionsClosed = ["G1"];
      await refreshOptions();
      await within(dialog).findByTestId("bot-trigger-connectors-github");

      const g2 = await openService("GitHub (octo-org)");
      await within(g2).findByTestId("bot-trigger-scope-github");
      await choosePlace(user, "github", "Repo One");
      await user.click(within(g2).getByRole("checkbox", { name: "Push" }));
      fireEvent.change(within(g2).getByRole("textbox", { name: "Branch" }), {
        target: { value: "g2-branch" },
      });
      await waitFor(() => expect(formSaveButton().disabled).toBe(false));
      await user.click(formSaveButton());
      const g2Write = {
        binding: {
          installKey: "G2",
          triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
        },
      };
      await waitFor(() =>
        expect(opsOf(server, "bindings.create")).toMatchObject([g2Write]),
      );
      await writesSettled();
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();

      server.state.optionsClosed = [];
      await refreshOptions();
      const g1Again = await openService("GitHub (acme-org)");
      const g1AgainScope = await within(g1Again).findByTestId(
        "bot-trigger-scope-github",
      );
      if (laterPage) {
        await choosePlace(user, "github", "Repo One");
      } else {
        await waitFor(() => expect(g1AgainScope.textContent).toBe("Repo One"));
      }
      await user.click(within(g1Again).getByRole("checkbox", { name: "Push" }));
      fireEvent.change(
        within(g1Again).getByRole("textbox", { name: "Branch" }),
        {
          target: { value: "g1-branch" },
        },
      );
      await waitFor(() => {
        expect(formSaveButton().disabled).toBe(false);
      });
      await user.click(formSaveButton());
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
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    const g2Group = await within(dialog).findByRole("group", {
      name: "GitHub (octo-org)",
    });
    await user.click(
      await within(g2Group).findByRole("switch", { name: /^Pause / }),
    );
    const g1Group = await within(dialog).findByRole("group", {
      name: "GitHub (acme-org)",
    });
    await user.click(
      await within(g1Group).findByRole("button", { name: /^Edit / }),
    );
    const g1Branch = await within(dialog).findByTestId(
      "bot-trigger-param-g1-push-branch",
    );
    fireEvent.change(g1Branch, { target: { value: "g1-release" } });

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
    await user.click(saveTriggersButton());
    await within(dialog).findByText(
      "Couldn't save Triggers. Save again to retry.",
    );
    await writesSettled();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(nothingCanBeSent()).toBe(true);
    const g2Pause = {
      write: {
        bindingId: "g2",
        paused: true,
      },
    };
    expect(opsOf(server, "bindings.state")).toMatchObject([g2Pause]);
    expect(opsOf(server, "bindings.update")).toEqual([]);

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
    expect(await within(dialog).findByDisplayValue("g1-release")).toBeTruthy();
    await waitFor(() => {
      expect(formSaveButton().disabled).toBe(false);
    });
    await user.click(formSaveButton());
    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(1);
    });
    await writesSettled();
    expect(opsOf(server, "bindings.state")).toMatchObject([g2Pause]);
    expect(opsOf(server, "bindings.update")).toMatchObject([
      {
        binding: {
          id: "g1",
          installKey: "G1",
          triggers: [{ kind: "push", parameters: { branch: "g1-release" } }],
        },
      },
    ]);
  });

  it("keeps Save off for a checked event without a scope while a bindings read is pending or fails", async () => {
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
      name: "New GitHub (acme-org) trigger",
    });
    await within(card).findByTestId("bot-trigger-scope-github");
    await user.click(within(card).getByRole("checkbox", { name: "Push" }));
    expect(formSaveButton().disabled).toBe(true);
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
    expect(formSaveButton().disabled).toBe(true);
    held.resolve();
    server.state.bindingsGate = null;
    await within(dialog).findByText("Couldn't load Triggers.");
    // No form is drawn over a failed read, so there is nothing to press.
    expect(within(dialog).queryByRole("group", { name: /^New / })).toBeNull();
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
    const card = within(dialog).getByRole("group", {
      name: "New Sentry trigger",
    });
    const scope = await within(card).findByTestId("bot-trigger-scope-sentry");
    await choosePlace(user, "sentry", "Inbox");
    expect(scope.textContent).toContain("Inbox");
    expect(nothingCanBeSent()).toBe(true);

    const event = within(card).getByRole("checkbox", {
      name: "Issue resolved",
    });
    await user.click(event);
    expect(event.getAttribute("aria-checked")).toBe("true");
    expect(formSaveButton().disabled).toBe(false);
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
