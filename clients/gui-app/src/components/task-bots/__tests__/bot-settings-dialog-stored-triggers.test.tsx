import {
  deferred,
  triggerInput,
  OWNER_ID,
  KEY,
  dialogState,
  openDialogAtTab,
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
import { nothingCanBeSent } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  buttonOf,
  createServer,
  DISABLED_SLACK,
  binding,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

setupDialogChannelsHooks();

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
  const edit = await within(dialog).findByRole("button", {
    name: new RegExp(`^Edit GitHub \\(${account}\\), `),
  });
  await waitFor(() => expect(buttonOf(edit).disabled).toBe(false));
  await user.click(edit);
}

async function openTab(dialog: HTMLElement, user: UserEvent, name: string) {
  await user.click(within(dialog).getByRole("tab", { name }));
  return within(dialog).findByRole("region", { name });
}

describe("bot settings dialog stored trigger edits and removals", () => {
  it("never sends a trigger emptied of events: its form's Remove removes it", async () => {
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
    const form = within(dialog).getByRole("group", {
      name: "Edit Sentry trigger",
    });
    await user.click(within(form).getByRole("button", { name: "Remove" }));

    await writesSettled();
    expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("discards a G1 edit whose row is gone, and keeps the typed name", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [G1_ROW, G2_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const dialog = await screen.findByRole("dialog");
    await editGithubInstall(dialog, user, "acme-org");
    fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
      target: { value: "g1-release" },
    });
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
    await user.click(discard);

    expect(name).toHaveProperty("value", "Release Bot");
    expect(
      within(dialog).queryByRole("button", {
        name: "Discard unavailable edits",
      }),
    ).toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
  });

  it("does not replay an acknowledged G1 edit after the list failed during its Save", async () => {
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
    await editGithubInstall(dialog, user, "acme-org");
    fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
      target: { value: "g1-release" },
    });
    server.state.bindingUpdateGate = held.promise;
    await user.click(formSaveButton());
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    server.state.bindingsFailure = { kind: "unavailable" };
    await refreshBindings();
    const triggers = within(dialog).getByRole("region", { name: "Triggers" });
    await within(triggers).findByText("Couldn't load Triggers.");
    const reads = opsOf(server, "bindings.list").length;
    held.resolve();
    await waitFor(() => {
      expect(opsOf(server, "bindings.list").length).toBeGreaterThan(reads);
      expect(
        screen.queryByRole("region", { name: "Triggers", busy: true }),
      ).toBeNull();
    });

    // A later change would expose a replay of the acknowledged edit.
    server.state.bindings = [
      {
        ...G1_ROW,
        updatedAt: "2026-12-12T11:00:00.000Z",
        triggers: [{ kind: "push", parameters: { branch: "g1-newer" } }],
      },
      G2_ROW,
    ];
    server.state.bindingsFailure = null;
    await user.click(within(triggers).getByRole("button", { name: "Retry" }));
    await editGithubInstall(dialog, user, "acme-org");
    await within(dialog).findByDisplayValue("g1-newer");
    await writesSettled();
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
});
