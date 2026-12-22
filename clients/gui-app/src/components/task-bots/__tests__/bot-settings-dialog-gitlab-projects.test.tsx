import {
  deferred,
  OWNER_ID,
  KEY,
  dialogState,
  openDialog,
  openDialogAtTab,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  SENTRY_DESCRIPTOR,
  chooseScope,
} from "./bot-settings-dialog-trigger-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  createServer,
  ENABLED_SLACK,
  NOT_CONNECTED_SLACK,
  isChecked,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

setupDialogChannelsHooks();

const GITLAB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "gitlab",
  bindingSchema: {
    scopeKinds: ["project"],
    triggers: [
      {
        kind: "issue.opened",
        label: "Issue opened",
        sender: "human",
        parameters: [],
        addressesBot: false,
        requiresExistingConversation: false,
      },
    ],
  },
  installs: [{ installKey: "GL1", accountDisplayName: null }],
};

const WEBHOOK_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "webhook",
  bindingSchema: {
    scopeKinds: ["all"],
    triggers: [
      {
        kind: "webhook.received",
        label: "Any request",
        sender: "system",
        parameters: [],
        addressesBot: false,
        requiresExistingConversation: false,
      },
    ],
  },
  installs: [],
};

const ISSUED_WEBHOOK = {
  installKey: "W1",
  url: "https://events.traycer.example/api/connector-events/vendor/webhook/W1",
  key: "w".repeat(43),
};

async function openHandAuthoredTriggers(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
  await user.click(within(dialog).getByRole("button", { name: "Add by hand" }));
}

describe("bot settings dialog GitLab project selection and recovery", () => {
  it("only suggests Save when the whole dialog can submit Slack and GitLab changes", async () => {
    dialogState.secondBot = true;
    const update = deferred();
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateGate: update.promise,
      bindings: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [{ key: "project:1", label: "Sample project" }],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const channels = await within(dialog).findByRole("region", {
      name: "Channels",
    });
    await user.click(within(channels).getByRole("button", { name: "Slack" }));
    const slack = await screen.findByRole("dialog", { name: "Slack" });
    await user.click(
      within(slack).getByRole("button", { name: "Edit handle" }),
    );
    const handle = await within(slack).findByRole("textbox", {
      name: "Handle",
    });
    await user.clear(handle);
    await user.type(handle, "night-watch");
    expect(saveButton().disabled).toBe(false);
    expect(saveButton().disabled).toBe(false);

    await openHandAuthoredTriggers(user, dialog);
    const card = await within(dialog).findByTestId(
      "bot-trigger-service-gitlab",
    );
    const scope = await within(card).findByRole("combobox", { name: "Scope" });
    expect(scope.textContent).toBe("Choose a project");
    await chooseScope(user, scope, "Sample project");

    expect(
      within(card).getByText("Select at least one event or clear this draft."),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(
      within(dialog).queryByText(
        "Select Save to apply your changes to Channels.",
      ),
    ).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Clear" }));
    expect(
      within(card).queryByText(
        "Select at least one event or clear this draft.",
      ),
    ).toBeNull();
    expect(scope.textContent).toBe("Choose a project");
    expect(saveButton().disabled).toBe(false);
    expect(handle).toHaveProperty("value", "night-watch");
    expect(opsOf(server, "bindings.create")).toHaveLength(0);

    await user.click(
      within(card).getByRole("checkbox", { name: "Issue opened" }),
    );

    expect(
      within(card).getByText("Choose a project or clear this draft."),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
    await chooseScope(user, scope, "Sample project");
    expect(
      within(card).queryByText("Choose a project or clear this draft."),
    ).toBeNull();
    expect(saveButton().disabled).toBe(false);

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    const channelsAfter = await within(dialog).findByRole("region", {
      name: "Channels",
    });
    await user.click(
      within(channelsAfter).getByRole("button", { name: "Slack" }),
    );
    const slackAfter = await screen.findByRole("dialog", { name: "Slack" });
    await user.click(
      within(slackAfter).getByRole("button", { name: "Edit handle" }),
    );
    const editedHandle = await within(slackAfter).findByRole("textbox", {
      name: "Handle",
    });
    await user.clear(editedHandle);
    await user.type(editedHandle, "invalid handle");
    expect(editedHandle.getAttribute("aria-invalid")).toBe("true");
    expect(saveButton().disabled).toBe(true);
    expect(
      within(dialog).queryByText("Select Save to apply your trigger changes."),
    ).toBeNull();

    await user.clear(editedHandle);
    await user.type(editedHandle, "night-watch-v2");
    expect(editedHandle.getAttribute("aria-invalid")).toBe("false");
    await user.click(
      within(slackAfter).getByRole("button", { name: "Close Slack" }),
    );
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Other Bot" } });
    expect(saveButton().disabled).toBe(true);
    expect(within(dialog).queryByText(/^Select Save/)).toBeNull();
    fireEvent.change(name, { target: { value: "Triage Bot" } });
    expect(saveButton().disabled).toBe(false);
    expect(within(dialog).queryByText(/^Select Save/)).toBeNull();
    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(saveButton().disabled).toBe(true);
    expect(within(dialog).queryByText(/^Select Save/)).toBeNull();
    update.resolve();

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "channels.update")).toMatchObject([
      {
        write: {
          provider: "slack",
          installKey: "T1",
          handle: "night-watch-v2",
        },
      },
    ]);
    expect(opsOf(server, "bindings.create")).toMatchObject([
      {
        binding: {
          provider: "gitlab",
          installKey: "GL1",
          scopeKey: "project:1",
          triggers: [{ kind: "issue.opened", parameters: {} }],
        },
      },
    ]);
  });

  it("retries just the unavailable GitLab project list and saves the checked event", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_DESCRIPTOR, SENTRY_DESCRIPTOR],
      optionsFailureByCursor: { root: { kind: "unavailable" } },
      options: [{ key: "project:1", label: "Sample project" }],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    await openHandAuthoredTriggers(user, await screen.findByRole("dialog"));
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    const other = within(await screen.findByRole("group", { name: "Sentry" }));
    await other.findByRole("button", { name: "Retry" });
    const retry = await card.findByRole("button", { name: "Retry" });
    expect(card.getByText("Couldn't load projects.")).not.toBeNull();
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(card.queryByText(/No projects available/)).toBeNull();
    expect(card.getByRole("button", { name: "Clear" })).not.toBeNull();
    expect(saveButton().disabled).toBe(true);

    const beforeRetry = server.requests.length;
    server.state.optionsFailureByCursor = null;
    await user.click(retry);
    const scope = await card.findByRole("combobox", { name: "Scope" });
    expect(server.requests.slice(beforeRetry)).toEqual([
      {
        op: "options.list",
        query: {
          ...KEY,
          provider: "gitlab",
          installKey: "GL1",
          scopeKind: "project",
        },
      },
    ]);
    expect(other.getByRole("button", { name: "Retry" })).not.toBeNull();
    expect(
      isChecked(card.getByRole("checkbox", { name: "Issue opened" })),
    ).toBe(true);
    await chooseScope(user, scope, "Sample project");
    await user.click(saveButton());
    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().target).toBeNull(),
    );
    expect(opsOf(server, "bindings.create")).toMatchObject([
      {
        binding: {
          provider: "gitlab",
          scopeKey: "project:1",
          triggers: [{ kind: "issue.opened", parameters: {} }],
        },
      },
    ]);
  });

  it("guides an empty GitLab project list and lets Clear release Save", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    await openHandAuthoredTriggers(user, await screen.findByRole("dialog"));
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    await card.findByText("No projects available. Check your access.");
    expect(card.queryByRole("button", { name: "Retry" })).toBeNull();
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(saveButton().disabled).toBe(true);
    await user.click(card.getByRole("button", { name: "Clear" }));
    expect(saveButton().disabled).toBe(false);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps the project to connect when GitLab refuses it, and offers Save again", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [
        {
          ...GITLAB_DESCRIPTOR,
          bindingSchema: {
            ...GITLAB_DESCRIPTOR.bindingSchema,
            mentionScope: {
              key: "all",
              label: "All connected projects",
              narrowKind: "project",
            },
          },
        },
      ],
      mentions: [{ provider: "gitlab", state: "everywhere", scopes: [] }],
      gitlabProjects: [],
      optionsByScopeKind: {
        "mention-project": [],
        project: [{ key: "project:43", label: "acme/two" }],
      },
      mentionsUpdateFailure: { kind: "not_found" },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const openGitlab = async () => {
      await user.click(
        await within(dialog).findByRole("button", { name: "GitLab" }),
      );
      return screen.findByRole("dialog", { name: "GitLab" });
    };
    const menu = await openGitlab();
    await user.click(
      within(menu).getByRole("button", { name: "Connect a project" }),
    );
    await user.click(
      await within(menu).findByRole("button", { name: "acme/two" }),
    );
    await user.keyboard("{Escape}");
    await user.click(saveButton());

    await screen.findByText(
      "Couldn't save Code and issues. Save again to retry.",
    );
    const reopened = await openGitlab();
    expect(
      within(reopened)
        .getByRole("button", { name: "acme/two" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(saveButton().disabled).toBe(false);
  });

  it("offers More instead of an empty notice when the first project is on the next page", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [],
      moreOptions: [{ key: "project:2", label: "Later project" }],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    await openHandAuthoredTriggers(user, await screen.findByRole("dialog"));
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    const more = await card.findByRole("button", { name: "More" });
    expect(card.queryByText(/No projects available/)).toBeNull();
    await user.click(more);
    await chooseScope(
      user,
      await card.findByRole("combobox", { name: "Scope" }),
      "Later project",
    );
    expect(card.queryByRole("button", { name: "More" })).toBeNull();
  });

  it.each<{
    readonly name: string;
    readonly failure: BotConnectorSettingsFailure;
    readonly recovery: "retry" | "clear";
  }>([
    {
      name: "unavailable and recovers by retry",
      failure: { kind: "unavailable" },
      recovery: "retry",
    },
    {
      name: "unavailable and recovers by clear",
      failure: { kind: "unavailable" },
      recovery: "clear",
    },
    {
      name: "forbidden (403) and clears without Retry",
      failure: { kind: "forbidden" },
      recovery: "clear",
    },
    {
      name: "not_found (404) and clears without Retry",
      failure: { kind: "not_found" },
      recovery: "clear",
    },
  ])(
    "blocks Save when Webhook Create refreshes with only GitLab options $name",
    async ({ failure, recovery }) => {
      const retryable = failure.kind === "unavailable";
      const server = createServer({
        channels: [],
        descriptors: [GITLAB_DESCRIPTOR, SENTRY_DESCRIPTOR, WEBHOOK_DESCRIPTOR],
        nextWebhook: ISSUED_WEBHOOK,
        options: [
          { key: "project:1", label: "Sample project" },
          { key: "project:2", label: "Other project" },
        ],
      });
      let gitlabFailure: BotConnectorSettingsFailure | null = null;
      const send = server.client.send.bind(server.client);
      vi.spyOn(server.client, "send").mockImplementation((request, origin) => {
        if (
          gitlabFailure !== null &&
          request.op === "options.list" &&
          request.query.provider === "gitlab"
        ) {
          server.requests.push(request);
          return Promise.resolve(gitlabFailure);
        }
        return send(request, origin);
      });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);

      const dialog = await screen.findByRole("dialog");
      await openHandAuthoredTriggers(user, dialog);
      const gitlab = within(
        await within(dialog).findByRole("group", { name: "GitLab" }),
      );
      const sentry = within(
        await within(dialog).findByRole("group", { name: "Sentry" }),
      );
      await sentry.findByRole("combobox", { name: "Scope" });
      await chooseScope(
        user,
        await gitlab.findByRole("combobox", { name: "Scope" }),
        "Sample project",
      );
      await user.click(gitlab.getByRole("checkbox", { name: "Issue opened" }));
      expect(saveButton().disabled).toBe(false);

      const beforeCreate = server.requests.length;
      gitlabFailure = failure;
      await user.click(await within(dialog).findByTestId("bot-webhook-create"));

      await within(dialog).findByTestId("bot-webhook-key");
      await gitlab.findByText("Couldn't load projects.");
      await waitFor(() => {
        expect(dialogState.queryClient.isMutating()).toBe(0);
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });

      const refreshRequests = server.requests.slice(beforeCreate);
      expect(opsOf(server, "webhook.create")).toHaveLength(1);
      expect(
        refreshRequests.some(
          (request) =>
            request.op === "options.list" &&
            request.query.provider === "gitlab",
        ),
      ).toBe(true);
      expect(
        refreshRequests.some(
          (request) =>
            request.op === "options.list" &&
            request.query.provider === "sentry",
        ),
      ).toBe(true);
      expect(sentry.queryByText(/Couldn't load/)).toBeNull();
      expect(sentry.getByRole("combobox", { name: "Scope" })).not.toBeNull();

      expect(gitlab.queryByRole("combobox", { name: "Scope" })).toBeNull();
      expect(gitlab.getByRole("button", { name: "Clear" })).not.toBeNull();
      if (retryable) {
        expect(gitlab.getByRole("button", { name: "Retry" })).not.toBeNull();
        expect(
          gitlab.getByText("Retry or use Clear to drop this selection."),
        ).not.toBeNull();
      } else {
        expect(gitlab.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(gitlab.queryByText(/\bRetry\b/i)).toBeNull();
        expect(
          gitlab.getByText("Use Clear to drop this selection."),
        ).not.toBeNull();
      }
      expect(within(dialog).queryByText(/project:1/)).toBeNull();
      expect(
        isChecked(gitlab.getByRole("checkbox", { name: "Issue opened" })),
      ).toBe(true);
      expect(saveButton().disabled).toBe(true);
      expect(
        within(dialog).queryByText(
          "Select Save to apply your trigger changes.",
        ),
      ).toBeNull();
      expect(opsOf(server, "bindings.create")).toHaveLength(0);
      expect(opsOf(server, "bindings.update")).toHaveLength(0);
      expect(opsOf(server, "bindings.remove")).toHaveLength(0);

      if (recovery === "retry") {
        gitlabFailure = null;
        await user.click(gitlab.getByRole("button", { name: "Retry" }));

        const scope = await gitlab.findByRole("combobox", { name: "Scope" });
        expect(scope.textContent).toBe("Sample project");
        expect(gitlab.queryByText("Couldn't load projects.")).toBeNull();
        expect(
          gitlab.queryByText("Retry or use Clear to drop this selection."),
        ).toBeNull();
        expect(
          isChecked(gitlab.getByRole("checkbox", { name: "Issue opened" })),
        ).toBe(true);
        await waitFor(() => expect(saveButton().disabled).toBe(false));
        expect(opsOf(server, "bindings.create")).toHaveLength(0);

        await user.click(saveButton());
        await waitFor(() => {
          expect(useBotSettingsDialogStore.getState().target).toBeNull();
        });
        expect(opsOf(server, "bindings.create")).toMatchObject([
          {
            binding: {
              provider: "gitlab",
              installKey: "GL1",
              scopeKey: "project:1",
              triggers: [{ kind: "issue.opened", parameters: {} }],
            },
          },
        ]);
        return;
      }

      await user.click(gitlab.getByRole("button", { name: "Clear" }));
      expect(gitlab.getByText("Couldn't load projects.")).not.toBeNull();
      if (retryable) {
        expect(gitlab.getByRole("button", { name: "Retry" })).not.toBeNull();
      } else {
        expect(gitlab.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(gitlab.queryByText(/\bRetry\b/i)).toBeNull();
      }
      expect(gitlab.queryByRole("button", { name: "Clear" })).toBeNull();
      expect(gitlab.queryByText(/drop this selection\./)).toBeNull();
      expect(within(dialog).queryByText(/project:1/)).toBeNull();
      expect(
        isChecked(gitlab.getByRole("checkbox", { name: "Issue opened" })),
      ).toBe(false);
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      expect(opsOf(server, "bindings.create")).toHaveLength(0);

      await user.click(saveButton());
      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      expect(opsOf(server, "bindings.create")).toHaveLength(0);
      expect(opsOf(server, "bindings.update")).toHaveLength(0);
      expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    },
  );
});
