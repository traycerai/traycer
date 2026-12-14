import {
  PUSH_SCHEMA,
  deferred,
  triggerInput,
  OWNER_ID,
  KEY,
  dialogState,
  openDialog,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  createServer,
  DISABLED_SLACK,
  binding,
  nth,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

setupDialogChannelsHooks();

const GITHUB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "github",
  bindingSchema: PUSH_SCHEMA,
  installs: [
    { installKey: "G1", accountDisplayName: "acme-org" },
    { installKey: "G2", accountDisplayName: "octo-org" },
  ],
};

const SENTRY_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "sentry",
  bindingSchema: {
    scopeKinds: ["project", "all"],
    triggers: [
      {
        kind: "issue.resolved",
        label: "Issue resolved",
        sender: "system",
        requiresExistingConversation: false,
        addressesBot: false,
        parameters: [],
      },
    ],
  },
  installs: [{ installKey: "S1", accountDisplayName: null }],
};

function githubBinding(id: string, installKey: string): ConnectorBindingWrite {
  return {
    ...binding(id, `repo:${installKey}`, [
      { kind: "push", parameters: { branch: "main" } },
    ]),
    ...KEY,
    provider: "github",
    installKey,
  };
}

const G1_ROW = githubBinding("g1", "G1");
const G2_ROW = githubBinding("g2", "G2");

async function chooseScope(
  user: UserEvent,
  scope: HTMLElement,
  optionName: string,
): Promise<void> {
  fireEvent.keyDown(scope, { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: optionName }));
}

describe("bot settings dialog trigger drafts", () => {
  it("saves G2 while holding a completed G1 draft through disconnect and recovery", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const githubCards = await within(dialog).findAllByTestId(
      "bot-trigger-service-github",
    );
    const g1 = nth(githubCards, 0);
    const g2 = nth(githubCards, 1);
    const g1Scope = await within(g1).findByRole("combobox", { name: "Scope" });
    const g2Scope = await within(g2).findByRole("combobox", { name: "Scope" });
    await chooseScope(user, g1Scope, "Repo One");
    await user.click(within(g1).getByRole("checkbox", { name: "Push" }));
    fireEvent.change(within(g1).getByRole("textbox", { name: "branch" }), {
      target: { value: "g1-branch" },
    });
    expect(saveButton().disabled).toBe(false);

    server.state.optionsClosed = ["G1"];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });
    await within(g1).findByTestId("bot-trigger-connectors-github");
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);

    await chooseScope(user, g2Scope, "Repo One");
    await user.click(within(g2).getByRole("checkbox", { name: "Push" }));
    fireEvent.change(within(g2).getByRole("textbox", { name: "branch" }), {
      target: { value: "g2-branch" },
    });
    await user.click(saveButton());
    await within(dialog).findByText(
      "Couldn't save Triggers. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    const g2Write = {
      binding: {
        installKey: "G2",
        triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
      },
    };
    expect(opsOf(server, "bindings.create")).toMatchObject([g2Write]);
    expect(saveButton().disabled).toBe(true);

    server.state.optionsClosed = [];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });
    expect(await within(g1).findByDisplayValue("g1-branch")).toBeTruthy();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.create")).toMatchObject([
      g2Write,
      {
        binding: {
          installKey: "G1",
          triggers: [{ kind: "push", parameters: { branch: "g1-branch" } }],
        },
      },
    ]);
  });

  it("saves G2 while holding an absent G1 binding edit, then restores G1's edit", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [G1_ROW, G2_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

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
    await user.click(saveButton());
    await within(dialog).findByText(
      "Couldn't save Triggers. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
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
    expect(await within(dialog).findByDisplayValue("g1-release")).toBeTruthy();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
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

  it("keeps Save disabled for a checked event without a scope while a bindings read is pending or fails", async () => {
    const held = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptors: [GITHUB_DESCRIPTOR],
      bindings: [],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const card = nth(
      await within(dialog).findAllByTestId("bot-trigger-service-github"),
      0,
    );
    await within(card).findByRole("combobox", { name: "Scope" });
    await user.click(within(card).getByRole("checkbox", { name: "Push" }));
    expect(saveButton().disabled).toBe(true);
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
    expect(saveButton().disabled).toBe(true);
    held.resolve();
    server.state.bindingsGate = null;
    await within(dialog).findByText("Couldn't load Triggers.");
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
  });

  it("requires an event, and Clear resets a Sentry scope and event", async () => {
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
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const card = await within(dialog).findByTestId(
      "bot-trigger-service-sentry",
    );
    const scope = await within(card).findByRole("combobox", { name: "Scope" });
    expect(
      within(card).queryByRole("combobox", { name: "Scope kind" }),
    ).toBeNull();
    await chooseScope(user, scope, "All projects");
    expect(scope.textContent).toContain("All projects");
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);

    await user.click(
      within(card).getByRole("checkbox", { name: "Issue resolved" }),
    );
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(within(card).getByRole("button", { name: "Clear" }));
    expect(scope.textContent).toBe("Scope");
    expect(
      within(card)
        .getByRole("checkbox", { name: "Issue resolved" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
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
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const event = await within(dialog).findByTestId(
      "bot-trigger-kind-sentry-binding-issue.resolved",
    );
    await user.click(event);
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
});
