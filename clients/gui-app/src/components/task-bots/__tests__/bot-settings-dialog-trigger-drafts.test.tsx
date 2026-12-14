import {
  PUSH_SCHEMA,
  deferred,
  triggerInput,
  OWNER_ID,
  KEY,
  STORED,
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
import { describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  createServer,
  DISABLED_SLACK,
  ENABLED_SLACK,
  binding,
  isChecked,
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

async function fillNewGithubTrigger(
  user: UserEvent,
  card: HTMLElement,
): Promise<void> {
  const g1 = within(card);
  await chooseScope(
    user,
    await g1.findByRole("combobox", { name: "Scope" }),
    "Repo One",
  );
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
      openDialog(server, OWNER_ID, false);

      const dialog = await screen.findByRole("dialog");
      const githubCards = await within(dialog).findAllByTestId(
        "bot-trigger-service-github",
      );
      const g1 = nth(githubCards, 0);
      const g2 = nth(githubCards, 1);
      const g1Scope = await within(g1).findByRole("combobox", {
        name: "Scope",
      });
      const g2Scope = await within(g2).findByRole("combobox", {
        name: "Scope",
      });
      if (!laterPage) await chooseScope(user, g1Scope, "Repo One");
      await user.click(within(g1).getByRole("checkbox", { name: "Push" }));
      if (laterPage) {
        server.state.optionsClosed = ["G1"];
        await user.click(within(g1).getByTestId("bot-trigger-more-github"));
      } else {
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
      }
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
        fireEvent.change(within(g1).getByRole("textbox", { name: "branch" }), {
          target: { value: "g1-branch" },
        });
      } else {
        expect(await within(g1).findByDisplayValue("g1-branch")).toBeTruthy();
      }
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
    expect(
      within(dialog).getByText("Select Save to apply your trigger changes."),
    ).not.toBeNull();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(within(card).getByRole("button", { name: "Clear" }));
    expect(scope.textContent).toBe("Choose a project");
    expect(
      within(dialog).queryByText("Select Save to apply your trigger changes."),
    ).toBeNull();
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
    const handle = await within(channels).findByRole("textbox", {
      name: "Handle",
    });
    await user.clear(handle);
    await user.type(handle, "night-watch");
    expect(
      within(dialog).getByText(
        "Select Save to apply your changes to Channels.",
      ),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(false);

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
    expect(
      within(dialog).getByText(
        "Select Save to apply your changes to Channels.",
      ),
    ).not.toBeNull();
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
    expect(
      within(dialog).getByText("Select Save to apply your trigger changes."),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(false);

    await user.clear(handle);
    await user.type(handle, "invalid handle");
    expect(handle.getAttribute("aria-invalid")).toBe("true");
    expect(saveButton().disabled).toBe(true);
    expect(
      within(dialog).queryByText("Select Save to apply your trigger changes."),
    ).toBeNull();

    await user.clear(handle);
    await user.type(handle, "night-watch-v2");
    expect(handle.getAttribute("aria-invalid")).toBe("false");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Other Bot" } });
    expect(saveButton().disabled).toBe(true);
    expect(within(dialog).queryByText(/^Select Save/)).toBeNull();
    fireEvent.change(name, { target: { value: "Triage Bot" } });
    expect(saveButton().disabled).toBe(false);
    expect(within(dialog).getAllByText(/^Select Save/)).toHaveLength(2);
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
    const card = within(await screen.findByRole("group", { name: "GitLab" }));
    await card.findByText("No projects available. Check your access.");
    expect(card.queryByRole("button", { name: "Retry" })).toBeNull();
    await user.click(card.getByRole("checkbox", { name: "Issue opened" }));
    expect(saveButton().disabled).toBe(true);
    await user.click(card.getByRole("button", { name: "Clear" }));
    expect(saveButton().disabled).toBe(false);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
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
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByTestId("bot-trigger-remove-g1"),
    );
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Release Bot" } });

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
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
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
      "Couldn't save Triggers. Save again to retry.",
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
      openDialog(server, OWNER_ID, false);
      const dialog = await screen.findByRole("dialog");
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
        "Couldn't save Triggers. Save again to retry.",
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
      await within(dialog).findByDisplayValue("g2-release");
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
      openDialog(server, OWNER_ID, false);
      const dialog = await screen.findByRole("dialog");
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
      await within(dialog).findByDisplayValue("g2-release");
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
    "keeps G2 pending when a Slack removal lands on an %s binding list",
    async (read) => {
      const removalGate = deferred();
      const g1UpdateGate = deferred();
      const slackUpdateGate = deferred();
      const slackRow = { ...STORED, id: "b2", scopeKey: "channel:C2" };
      const server = createServer({
        channels: [ENABLED_SLACK],
        bindings: [STORED, slackRow, G1_ROW, G2_ROW],
        descriptors: [GITHUB_DESCRIPTOR],
        removeGate: removalGate.promise,
        bindingUpdateGate: g1UpdateGate.promise,
      });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);
      const dialog = await screen.findByRole("dialog");
      const channels = await within(dialog).findByRole("region", {
        name: "Channels",
      });
      const triggers = await within(dialog).findByRole("region", {
        name: "Triggers",
      });
      await within(channels).findByText("random");
      await user.click(
        nth(
          within(channels).getAllByRole("checkbox", { name: "Every message" }),
          1,
        ),
      );
      await user.click(
        nth(within(channels).getAllByRole("button", { name: "Remove" }), 0),
      );
      fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
        target: { value: "g1-release" },
      });
      fireEvent.change(triggerInput("bot-trigger-param-g2-push-branch"), {
        target: { value: "g2-release" },
      });
      await user.click(saveButton());
      const removal = { query: { bindingId: STORED.id } };
      await waitFor(() => {
        expect(opsOf(server, "bindings.remove")).toMatchObject([removal]);
        expect(opsOf(server, "bindings.update")).toMatchObject([g1Update]);
      });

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

      // Hold the next Slack answer so its final refresh cannot repair the
      // shared list before G1 settles and Triggers considers sending G2.
      server.state.bindingUpdateGate = slackUpdateGate.promise;
      removalGate.resolve();
      const firstUpdates = [
        g1Update,
        {
          binding: {
            id: slackRow.id,
            triggers: [...slackRow.triggers, { kind: "every_message" }],
          },
        },
      ];
      await waitFor(() => {
        expect(opsOf(server, "bindings.update")).toMatchObject(firstUpdates);
      });
      server.state.bindingUpdateGate = null;
      const reads = opsOf(server, "bindings.list").length;
      g1UpdateGate.resolve();
      await waitFor(() => {
        expect(opsOf(server, "bindings.list").length).toBeGreaterThan(reads);
        expect(dialogState.queryClient.isFetching({ queryKey })).toBe(0);
      });
      expect(opsOf(server, "bindings.update")).toMatchObject(firstUpdates);

      // Another writer turned Every message off after Slack committed.
      // A retained edit would overwrite that choice on the next Save.
      server.state.bindings = server.state.bindings.map((row) =>
        row.id === slackRow.id
          ? { ...slackRow, updatedAt: "2026-12-12T11:00:00.000Z" }
          : row,
      );
      const beforeSlack = opsOf(server, "bindings.list").length;
      slackUpdateGate.resolve();
      await waitFor(() => {
        expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
          beforeSlack,
        );
        expect(dialogState.queryClient.isMutating()).toBe(0);
      });
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      if (read === "unavailable") {
        expect(saveButton().disabled).toBe(true);
        server.state.bindingsFailure = null;
        await user.click(
          within(triggers).getByRole("button", { name: "Retry" }),
        );
      }
      await within(dialog).findByDisplayValue("g2-release");
      await within(channels).findByRole("checkbox", {
        name: "Every message",
        checked: false,
      });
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
