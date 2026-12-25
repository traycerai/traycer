import {
  OWNER_ID,
  KEY,
  dialogState,
  openDialog,
  addTriggerButton,
  saveButton,
  saveTriggersButton,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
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
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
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
  it("keeps Add off until a ticked event has a project, and Save off for a name another bot has", async () => {
    dialogState.secondBot = true;
    const server = createServer({
      channels: [ENABLED_SLACK],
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
    await openHandAuthoredTrigger(user, dialog, "GitLab");
    const card = await within(dialog).findByTestId(
      "bot-trigger-service-gitlab",
    );
    const scope = await within(card).findByRole("combobox", { name: "Scope" });
    expect(scope.textContent).toBe("Choose a project");
    const event = within(card).getByRole("checkbox", { name: "Issue opened" });

    await user.click(event);
    expect(scope.getAttribute("aria-invalid")).toBe("true");
    expect(addTriggerButton(card).disabled).toBe(true);
    await chooseScope(user, scope, "Sample project");
    expect(scope.getAttribute("aria-invalid")).toBe("false");
    expect(addTriggerButton(card).disabled).toBe(false);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);

    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Other Bot" } });
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(name, { target: { value: "Release Bot" } });
    expect(saveButton().disabled).toBe(false);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("retries just the unavailable GitLab project list and adds the checked event", async () => {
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
    const group = screen.getByRole("group", { name: "GitLab" });
    expect(addTriggerButton(group).disabled).toBe(true);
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
    await user.click(addTriggerButton(group));
    await waitFor(() =>
      expect(opsOf(server, "bindings.create")).toHaveLength(1),
    );
    await writesSettled();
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

  it("guides an empty GitLab project list, and holds nothing once the event is unticked", async () => {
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
    const group = screen.getByRole("group", { name: "GitLab" });
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(addTriggerButton(group).disabled).toBe(true);
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    await user.keyboard("{Escape}");

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it.each([
    { listed: "acme/web", scopeName: "acme/old-web", shown: "acme/web" },
    { listed: null, scopeName: "acme/web", shown: "acme/web" },
    { listed: "", scopeName: "acme/web", shown: "acme/web" },
    { listed: null, scopeName: null, shown: "A project" },
  ])(
    "calls a stored trigger's project, listed as $listed and saved as $scopeName, $shown",
    async ({ listed, scopeName, shown }) => {
      const server = createServer({
        channels: [],
        descriptors: [GITLAB_DESCRIPTOR],
        bindings: [{ ...gitlabTrigger("b1", "project:90224659"), scopeName }],
        options:
          listed === null ? [] : [{ key: "project:90224659", label: listed }],
      });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);
      await openHandAuthoredTrigger(
        user,
        await screen.findByRole("dialog"),
        "GitLab",
      );
      const card = within(await screen.findByRole("group", { name: "GitLab" }));

      expect(
        await card.findByRole("switch", { name: `Pause ${shown}` }),
      ).toBeTruthy();
      expect(card.queryByText(/90224659/u)).toBeNull();
    },
  );

  it("shows no number for a new trigger's nameless project, one that left the list included", async () => {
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
    await chooseScope(user, scope, "A project");
    await chooseScope(user, scope, "acme/web");
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));

    server.state.options = [{ key: "project:43", label: "" }];
    await dialogState.queryClient.invalidateQueries();

    await waitFor(() => expect(scope.textContent).toBe("A project"));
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
    "keeps Add off when Webhook Create refreshes with only GitLab options $name",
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
      const gitlabGroup = (): HTMLElement =>
        within(dialog).getByRole("group", { name: "GitLab" });
      expect(addTriggerButton(gitlabGroup()).disabled).toBe(false);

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
      expect(addTriggerButton(gitlabGroup()).disabled).toBe(true);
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
        await waitFor(() =>
          expect(addTriggerButton(gitlabGroup()).disabled).toBe(false),
        );
        expect(opsOf(server, "bindings.create")).toHaveLength(0);

        await user.click(addTriggerButton(gitlabGroup()));
        await waitFor(() =>
          expect(opsOf(server, "bindings.create")).toHaveLength(1),
        );
        await writesSettled();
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
      expect(opsOf(server, "bindings.create")).toHaveLength(0);

      // Nothing is held: the window closes without asking.
      await user.keyboard("{Escape}");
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
        { ...gitlabTrigger("b1", "project:42"), scopeName: "acme/old" },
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
      expect(note.parentElement?.textContent).toContain("acme/old");
  });

  it.each([
    { after: "lists it", gitlab: gitlabNaming(["42"], 1), notes: 0 },
    { after: "still leaves it out", gitlab: gitlabNaming([], 0), notes: 1 },
  ])(
    "has $notes note after its save, when the server then $after",
    async ({ gitlab, notes }) => {
      const server = createServer({
        channels: [],
        descriptors: [TWO_EVENT_GITLAB],
        gitlab: gitlabNaming([], 0),
        bindings: [gitlabTrigger("b1", "project:42")],
        options: [],
      });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);

      const dialog = await triggersTab(user);
      await within(dialog).findByText("Not connected");
      await user.click(within(dialog).getByRole("button", { name: "Edit" }));
      await user.click(
        within(dialog).getByRole("checkbox", { name: "Issue closed" }),
      );

      server.state.gitlab = gitlab;
      await user.click(saveTriggersButton());
      await waitFor(() => {
        expect(opsOf(server, "bindings.update")).toHaveLength(1);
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

describe("saving a changed GitLab trigger", () => {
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
      await user.click(saveTriggersButton());

      await waitFor(() => {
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
