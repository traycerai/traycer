import {
  deferred,
  host,
  OWNER_ID,
  KEY,
  dialogState,
  openDialog,
  openDialogAtTab,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  GITHUB_DESCRIPTOR,
  SENTRY_DESCRIPTOR,
  chooseScope,
} from "./bot-settings-dialog-trigger-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  openService,
  stored,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  createServer,
  ENABLED_SLACK,
  GITLAB_CONNECTION,
  gitlabBot,
  isChecked,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { onGitlab } from "@/components/task-bots/bot-channels/gitlab/__tests__/gitlab-test-support";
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

async function openHandAuthoredTrigger(
  user: UserEvent,
  dialog: HTMLElement,
  service: string,
): Promise<void> {
  await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
  await openService(service);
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
      options: [
        { key: "project:1", label: "Sample project" },
        { key: "project:2", label: "Other project" },
      ],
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

    await openHandAuthoredTrigger(user, dialog, "GitLab");
    const card = await within(dialog).findByTestId(
      "bot-trigger-service-gitlab",
    );
    const scope = await within(card).findByRole("combobox", { name: "Scope" });
    expect(scope.textContent).toBe("Choose a project");
    const event = within(card).getByRole("checkbox", { name: "Issue opened" });

    await user.click(event);
    expect(scope.getAttribute("aria-invalid")).toBe("true");
    expect(saveButton().disabled).toBe(true);
    expect(
      within(dialog).queryByText(
        "Select Save to apply your changes to Channels.",
      ),
    ).toBeNull();
    await user.click(event);
    expect(scope.getAttribute("aria-invalid")).toBe("false");
    expect(saveButton().disabled).toBe(false);
    expect(handle).toHaveProperty("value", "night-watch");
    expect(opsOf(server, "bindings.create")).toHaveLength(0);

    await user.click(event);
    expect(saveButton().disabled).toBe(true);
    await chooseScope(user, scope, "Sample project");
    expect(scope.getAttribute("aria-invalid")).toBe("false");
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

    await openHandAuthoredTrigger(
      user,
      await screen.findByRole("dialog"),
      "GitLab",
    );
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    const retry = await card.findByRole("button", { name: "Retry" });
    expect(card.getByText("Couldn't load projects.")).not.toBeNull();
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(card.queryByText(/No projects available/)).toBeNull();
    expect(saveButton().disabled).toBe(true);
    // The ticked event keeps GitLab on screen while Sentry is opened.
    await openService("Sentry");
    const other = within(screen.getByRole("group", { name: "Sentry" }));
    await other.findByRole("button", { name: "Retry" });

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
    await waitFor(() => expect(scope.textContent).toBe("Sample project"));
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

  it("guides an empty GitLab project list and lets unticking release Save", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    await openHandAuthoredTrigger(
      user,
      await screen.findByRole("dialog"),
      "GitLab",
    );
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    await card.findByText("No projects available. Check your access.");
    expect(card.queryByRole("button", { name: "Retry" })).toBeNull();
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(saveButton().disabled).toBe(true);
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(saveButton().disabled).toBe(false);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("reads a stored trigger's unlisted project as its number", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_DESCRIPTOR],
      bindings: [
        {
          ...stored({
            id: "b1",
            provider: "gitlab",
            installKey: "GL1",
            scopeKey: "project:42",
            triggers: [{ kind: "issue.opened", parameters: {} }],
          }),
          ...KEY,
        },
      ],
      options: [],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    await openHandAuthoredTrigger(
      user,
      await screen.findByRole("dialog"),
      "GitLab",
    );
    const card = within(await screen.findByRole("group", { name: "GitLab" }));

    expect(await card.findByText("Project 42")).toBeTruthy();
    expect(card.queryByText("project:42")).toBeNull();
  });

  it("reads a new trigger's nameless project as its number, one that left the list included", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [
        { key: "project:43", label: "" },
        { key: "project:44", label: "acme/web" },
      ],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    await openHandAuthoredTrigger(
      user,
      await screen.findByRole("dialog"),
      "GitLab",
    );
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    const scope = await card.findByRole("combobox", { name: "Scope" });
    await chooseScope(user, scope, "Project 43");
    await chooseScope(user, scope, "acme/web");
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));

    server.state.options = [{ key: "project:43", label: "" }];
    await dialogState.queryClient.invalidateQueries();

    await waitFor(() => expect(scope.textContent).toBe("Project 44"));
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
    await openHandAuthoredTrigger(
      user,
      await screen.findByRole("dialog"),
      "GitLab",
    );
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    const more = await card.findByRole("button", { name: "More" });
    expect(card.queryByText(/No projects available/)).toBeNull();
    await user.click(more);
    const scope = await card.findByRole("combobox", { name: "Scope" });
    await waitFor(() => expect(scope.textContent).toBe("Later project"));
    expect(card.queryByRole("button", { name: "More" })).toBeNull();
  });

  it.each<{
    readonly name: string;
    readonly failure: BotConnectorSettingsFailure;
    readonly recovery: "retry" | "untick";
  }>([
    {
      name: "unavailable and recovers by retry",
      failure: { kind: "unavailable" },
      recovery: "retry",
    },
    {
      name: "unavailable and recovers by unticking",
      failure: { kind: "unavailable" },
      recovery: "untick",
    },
    {
      name: "forbidden (403) and unticks without Retry",
      failure: { kind: "forbidden" },
      recovery: "untick",
    },
    {
      name: "not_found (404) and unticks without Retry",
      failure: { kind: "not_found" },
      recovery: "untick",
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
      await openHandAuthoredTrigger(user, dialog, "GitLab");
      const gitlab = within(
        await within(dialog).findByRole("group", { name: "GitLab" }),
      );
      await chooseScope(
        user,
        await gitlab.findByRole("combobox", { name: "Scope" }),
        "Sample project",
      );
      await user.click(gitlab.getByRole("checkbox", { name: "Issue opened" }));
      // The ticked event keeps GitLab on screen while Sentry is opened.
      await openService("Sentry");
      const sentry = within(
        within(dialog).getByRole("group", { name: "Sentry" }),
      );
      await sentry.findByRole("combobox", { name: "Scope" });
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
      if (retryable) {
        expect(gitlab.getByRole("button", { name: "Retry" })).not.toBeNull();
      } else {
        expect(gitlab.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(gitlab.queryByText(/\bRetry\b/i)).toBeNull();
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

      await user.click(gitlab.getByRole("checkbox", { name: "Issue opened" }));
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      const reopened = within(
        within(dialog).getByRole("group", { name: "GitLab" }),
      );
      expect(reopened.getByText("Couldn't load projects.")).not.toBeNull();
      if (retryable) {
        expect(reopened.getByRole("button", { name: "Retry" })).not.toBeNull();
      } else {
        expect(reopened.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(reopened.queryByText(/\bRetry\b/i)).toBeNull();
      }
      expect(within(dialog).queryByText(/project:1/)).toBeNull();
      expect(
        isChecked(reopened.getByRole("checkbox", { name: "Issue opened" })),
      ).toBe(false);
      expect(saveButton().disabled).toBe(false);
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

const TWO_EVENT_GITLAB: ConnectorTriggerDescriptor = {
  ...GITLAB_DESCRIPTOR,
  bindingSchema: {
    ...GITLAB_DESCRIPTOR.bindingSchema,
    triggers: [
      ...GITLAB_DESCRIPTOR.bindingSchema.triggers,
      {
        kind: "issue.closed",
        label: "Issue closed",
        sender: "human",
        parameters: [],
        addressesBot: false,
        requiresExistingConversation: false,
      },
    ],
  },
};

/** A bot not on GitLab, over a connection that names these of `count` projects. */
function gitlabNaming(
  ids: readonly string[],
  count: number,
): GitlabBotResponse {
  return {
    connection: {
      ...GITLAB_CONNECTION,
      projects: {
        all: false,
        count,
        connected: ids.map((id) => ({ id, label: `acme/${id}` })),
      },
    },
    bot: null,
  };
}

function gitlabTrigger(id: string, scopeKey: string) {
  return {
    ...stored({
      id,
      provider: "gitlab",
      installKey: "GL1",
      scopeKey,
      triggers: [{ kind: "issue.opened", parameters: {} }],
    }),
    ...KEY,
  };
}

async function triggersTab(user: UserEvent): Promise<HTMLElement> {
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
  return dialog;
}

describe("where a new GitLab trigger starts", () => {
  const web = { projectId: "1", label: "Sample project", connected: true };
  const infra = { projectId: "2", label: "Other project", connected: true };

  it.each<{
    name: string;
    mentions: "all" | (typeof web)[];
    starts: string;
  }>([
    {
      name: "at the one project the bot is kept to",
      mentions: [infra],
      starts: "Other project",
    },
    {
      name: "unchosen when the bot is kept to several",
      mentions: [web, infra],
      starts: "Choose a project",
    },
    {
      name: "unchosen when the bot hears every project",
      mentions: "all",
      starts: "Choose a project",
    },
  ])("is $name", async ({ mentions, starts }) => {
    const server = createServer({
      channels: [],
      bindings: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [
        { key: "project:1", label: "Sample project" },
        { key: "project:2", label: "Other project" },
      ],
      gitlab: onGitlab(gitlabBot({ mentions })),
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "GitLab settings" });

    await openHandAuthoredTrigger(user, dialog, "GitLab");

    const card = await within(dialog).findByTestId(
      "bot-trigger-service-gitlab",
    );
    const scope = await within(card).findByRole("combobox", { name: "Scope" });
    await waitFor(() => expect(scope.textContent).toBe(starts));
  });
});

describe("a stored trigger on a GitLab project that is off the list", () => {
  it.each([
    {
      server: "names every connected project",
      gitlab: gitlabNaming(["43"], 1),
      notes: 1,
    },
    {
      server: "names only some of them",
      gitlab: gitlabNaming(["43"], 2),
      notes: 0,
    },
    {
      server: "is from before a bot had a name on GitLab",
      gitlab: null,
      notes: 0,
    },
  ])("has $notes note when the server $server", async ({ gitlab, notes }) => {
    const server = createServer({
      channels: [],
      descriptors: [TWO_EVENT_GITLAB, SENTRY_DESCRIPTOR],
      gitlab,
      bindings: [
        gitlabTrigger("b1", "project:42"),
        gitlabTrigger("b2", "project:43"),
        gitlabTrigger("b3", "all"),
        {
          ...stored({
            id: "b4",
            provider: "sentry",
            installKey: "S1",
            scopeKey: "project:7",
            triggers: [{ kind: "issue.resolved", parameters: {} }],
          }),
          ...KEY,
        },
      ],
      options: [],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    const dialog = await triggersTab(user);
    await within(dialog).findByRole("group", { name: "GitLab" });
    await within(dialog).findByRole("group", { name: "Sentry" });
    await waitFor(() => expect(dialogState.queryClient.isFetching()).toBe(0));

    const shown = within(dialog).queryAllByText("Not connected");
    expect(shown).toHaveLength(notes);
    for (const note of shown)
      expect(note.parentElement?.textContent).toContain("Project 42");
  });

  it.each([
    { after: "lists it", gitlab: gitlabNaming(["42"], 1), notes: 0 },
    { after: "still leaves it out", gitlab: gitlabNaming([], 0), notes: 1 },
  ])(
    "has $notes note after its save, when the server then $after",
    async ({ gitlab, notes }) => {
      // The host refuses the new look, which keeps the dialog open after the
      // trigger's save without reading any connector setting again.
      host.methods.add("epic.setChatAppearance");
      host.appearanceUpdated = false;
      const server = createServer({
        channels: [],
        descriptors: [TWO_EVENT_GITLAB],
        gitlab: gitlabNaming([], 0),
        bindings: [gitlabTrigger("b1", "project:42")],
        options: [],
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "profile");

      const dialog = await screen.findByRole("dialog");
      const mascots = await within(dialog).findAllByRole("button", {
        name: /^Mascot: /,
      });
      const other = mascots.find(
        (mascot) => mascot.getAttribute("aria-pressed") === "false",
      );
      if (other === undefined) throw new Error("no other mascot colour");
      await user.click(other);
      await triggersTab(user);
      await within(dialog).findByText("Not connected");
      await user.click(within(dialog).getByRole("button", { name: "Edit" }));
      await user.click(
        within(dialog).getByRole("checkbox", { name: "Issue closed" }),
      );

      server.state.gitlab = gitlab;
      await user.click(saveButton());
      await waitFor(() => {
        expect(opsOf(server, "bindings.update")).toHaveLength(1);
        expect(host.appearanceWrites).toBe(1);
        expect(dialogState.queryClient.isMutating()).toBe(0);
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });

      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      expect(within(dialog).queryAllByText("Not connected")).toHaveLength(
        notes,
      );
    },
  );
});

describe("one Save that changes a GitLab trigger", () => {
  const GITHUB_NAMED: ConnectorMentionChoice = {
    provider: "github",
    state: "everywhere",
    scopes: [],
    names: [
      {
        installKey: "G1",
        scopeKey: null,
        mentionName: "Night Triage",
        workspaceKey: "d".repeat(64),
        workspaceLabel: "Acme",
        followsDisplayName: false,
      },
    ],
  };

  it.each([
    {
      reread: "fail",
      answer: (
        _released: Promise<void>,
        _send: () => Promise<BotConnectorSettingsResult>,
      ): Promise<BotConnectorSettingsResult> =>
        Promise.resolve({ kind: "unavailable" }),
    },
    {
      reread: "are slow",
      answer: (
        released: Promise<void>,
        send: () => Promise<BotConnectorSettingsResult>,
      ): Promise<BotConnectorSettingsResult> => released.then(send),
    },
  ])(
    "also saves the mention name and the mentions when the reads of them $reread",
    async ({ answer }) => {
      const released = deferred();
      const server = createServer({
        channels: [],
        descriptors: [
          TWO_EVENT_GITLAB,
          {
            ...GITHUB_DESCRIPTOR,
            bindingSchema: {
              ...GITHUB_DESCRIPTOR.bindingSchema,
              mentionScope: {
                key: "all",
                label: "All repositories",
                narrowKind: "repo",
              },
            },
            installs: [GITHUB_DESCRIPTOR.installs[0]],
          },
        ],
        mentions: [GITHUB_NAMED],
        mentionName: {
          mentionName: "Night Triage",
          version: "00000000-0000-4000-8000-000000000001",
          workspaceLabel: "Acme",
          workspaceKey: "d".repeat(64),
          followsDisplayName: false,
        },
        bindings: [gitlabTrigger("b1", "project:42")],
        optionsByScopeKind: {
          repo: [{ key: "repo:acme/one", label: "acme/one" }],
          project: [{ key: "project:42", label: "acme/one" }],
        },
      });
      const send = server.client.send.bind(server.client);
      let triggerSent = false;
      vi.spyOn(server.client, "send").mockImplementation((request, origin) => {
        if (request.op === "bindings.update") triggerSent = true;
        if (triggerSent && request.op === "mentions.list")
          return answer(released.promise, () => send(request, origin));
        return send(request, origin);
      });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);
      const dialog = await screen.findByRole("dialog");
      await user.click(
        await within(dialog).findByRole("button", { name: "GitHub" }),
      );
      const menu = await screen.findByRole("dialog", { name: "GitHub" });
      await user.click(
        await within(menu).findByRole("button", { name: "acme/one" }),
      );
      await user.click(
        within(menu).getByRole("button", { name: "Edit mention name" }),
      );
      const input = await within(menu).findByRole("textbox", {
        name: "Mention name",
      });
      await waitFor(() =>
        expect(input.getAttribute("value")).toBe("Night Triage"),
      );
      await user.clear(input);
      await user.type(input, "Helper{Enter}");
      await waitFor(() =>
        expect(opsOf(server, "mention-name.check")).toHaveLength(1),
      );
      await user.keyboard("{Escape}");
      await triggersTab(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "Edit" }),
      );
      await user.click(
        within(dialog).getByRole("checkbox", { name: "Issue closed" }),
      );
      await user.click(saveButton());

      await waitFor(() => {
        expect(opsOf(server, "bindings.update")).toHaveLength(1);
        expect(opsOf(server, "mention-name.update")).toHaveLength(1);
        expect(opsOf(server, "mentions.update")).toHaveLength(1);
      });
      released.resolve();

      await waitFor(() =>
        expect(useBotSettingsDialogStore.getState().target).toBeNull(),
      );
      expect(screen.queryByText(/Couldn't save/)).toBeNull();
    },
  );

  const TWO_EVENT_SENTRY: ConnectorTriggerDescriptor = {
    ...SENTRY_DESCRIPTOR,
    bindingSchema: {
      ...SENTRY_DESCRIPTOR.bindingSchema,
      triggers: [
        ...SENTRY_DESCRIPTOR.bindingSchema.triggers,
        {
          kind: "issue.created",
          label: "Issue created",
          sender: "system",
          parameters: [],
          addressesBot: false,
          requiresExistingConversation: false,
        },
      ],
    },
  };

  it.each([
    {
      service: "GitLab",
      event: "Issue closed",
      counted: "asks",
      invalidated: true,
    },
    {
      service: "Sentry",
      event: "Issue created",
      counted: "does not ask",
      invalidated: false,
    },
  ])(
    "$counted for the GitLab project count again after a $service trigger changes",
    async ({ service, event, invalidated }) => {
      const server = createServer({
        channels: [],
        descriptors: [TWO_EVENT_GITLAB, TWO_EVENT_SENTRY],
        bindings: [
          service === "GitLab"
            ? gitlabTrigger("b1", "project:42")
            : {
                ...stored({
                  id: "b1",
                  provider: "sentry",
                  installKey: "S1",
                  scopeKey: "project:7",
                  triggers: [{ kind: "issue.resolved", parameters: {} }],
                }),
                ...KEY,
              },
        ],
        options: [],
      });
      const count = [
        "environment",
        "connector-services",
        "env-a",
        "user-1",
        "gitlab-projects",
      ];
      dialogState.queryClient.setQueryData(count, { all: false, count: 3 });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);
      const dialog = await triggersTab(user);
      const card = within(
        await within(dialog).findByRole("group", { name: service }),
      );
      await user.click(card.getByRole("button", { name: "Edit" }));
      await user.click(card.getByRole("checkbox", { name: event }));
      expect(dialogState.queryClient.getQueryState(count)?.isInvalidated).toBe(
        false,
      );
      await user.click(saveButton());

      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
        expect(opsOf(server, "bindings.update")).toHaveLength(1);
        expect(dialogState.queryClient.isMutating()).toBe(0);
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });
      expect(dialogState.queryClient.getQueryState(count)?.isInvalidated).toBe(
        invalidated,
      );
    },
  );
});
