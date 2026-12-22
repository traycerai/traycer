/**
 * The Triggers section of the Edit bot dialog: what it draws while closed, a
 * row's origin and pause state, the reads it asks for, its services and a
 * reconnect. Over a fake connector client (`bot-triggers-test-support.tsx`).
 */
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  BOT,
  STAMP,
  LATER,
  PUSH_DESCRIPTOR,
  PUSH_WITH_MENTION_DESCRIPTOR,
  LINEAR,
  LINEAR_L2,
  LINEAR_DISCONNECTED,
  LINEAR_NO_INSTALL,
  WEBHOOK,
  GITHUB,
  GITHUB_G2,
  SENTRY,
  SENTRY_PROJECT_DESCRIPTOR,
  stored,
  MAIN_ONLY,
  GITHUB_ROW,
  SENTRY_ROW,
  MULTI,
  SLACK_ROW,
  createServer,
  readScope,
  bindingsKey,
  invalidateOptions,
  only,
  single,
  BASE,
  mount,
  renderTriggers,
  signOut,
  openCombobox,
  chooseOption,
  githubCards,
  saveButton,
  branchInput,
  isChecked,
  branchValue,
  controlDisabled,
  scopeLoaded,
  startTriggersTest,
  endTriggersTest,
} from "./bot-triggers-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: (_taskId: string, userId: string | null) =>
    userId === "user-1" ? "Priya Shah" : null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

describe("Triggers section while closed", () => {
  it("draws only the heading and asks for nothing when signed out", () => {
    signOut();
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, BASE);

    expect(
      screen.getByRole("heading", { name: "Event triggers" }),
    ).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it("draws only the heading and asks for nothing when no client is injected", () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, { ...BASE, injected: false });

    expect(
      screen.getByRole("heading", { name: "Event triggers" }),
    ).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it.each<BotConnectorSettingsFailure>([
    { kind: "forbidden" },
    { kind: "not_found" },
    { kind: "unauthorized" },
  ])(
    "draws only the heading when the bindings read answers $kind",
    async (failure) => {
      const server = createServer({
        bindings: [MAIN_ONLY],
        bindingsFailure: failure,
      });
      mount(server, BASE);

      await waitFor(() => {
        expect(only(server, "bindings.list")).toHaveLength(1);
        expect(screen.queryByTestId("bot-triggers-loading")).toBeNull();
      });

      expect(
        screen.getByRole("heading", { name: "Event triggers" }),
      ).toBeTruthy();
      expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByText("Linear")).toBeNull();
      expect(screen.queryByText("Repo One")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(only(server, "options.list")).toHaveLength(0);
    },
  );
});

describe("trigger row origin and pause state", () => {
  it("pauses before an edited trigger and spends the returned version", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(service).getByRole("textbox", { name: "Branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Pause Repo One" }),
    );
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    await user.click(saveButton());

    await waitFor(() =>
      expect(only(server, "bindings.update")).toHaveLength(1),
    );
    expect(
      server.requests
        .filter(
          (request) =>
            request.op === "bindings.state" || request.op === "bindings.update",
        )
        .map((request) => request.op),
    ).toEqual(["bindings.state", "bindings.update"]);
    expect(single(only(server, "bindings.state")).write).toMatchObject({
      bindingId: MAIN_ONLY.id,
      paused: true,
      updatedAt: STAMP,
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: MAIN_ONLY.id,
      updatedAt: LATER,
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
  });

  it("edits before resuming and never offers Mention from a paused row", async () => {
    const paused = { ...MAIN_ONLY, paused: true };
    const server = createServer({ bindings: [paused] });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    fireEvent.change(within(service).getByRole("textbox", { name: "Branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Resume Repo One" }),
    );
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    await user.click(saveButton());

    await waitFor(() => expect(only(server, "bindings.state")).toHaveLength(1));
    expect(
      server.requests
        .filter(
          (request) =>
            request.op === "bindings.state" || request.op === "bindings.update",
        )
        .map((request) => request.op),
    ).toEqual(["bindings.update", "bindings.state"]);
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: MAIN_ONLY.id,
      updatedAt: STAMP,
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
    expect(single(only(server, "bindings.state")).write).toMatchObject({
      bindingId: MAIN_ONLY.id,
      paused: false,
      updatedAt: LATER,
    });
  });

  it("retries a failed edit after pausing without spending the pause version twice", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      bindingUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(service).getByRole("textbox", { name: "Branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Pause Repo One" }),
    );
    await user.click(saveButton());
    await screen.findByText("Couldn't save Triggers. Save again to retry.");
    expect(only(server, "bindings.state")).toHaveLength(1);
    expect(only(server, "bindings.update")).toHaveLength(1);

    server.state.bindingUpdateFailure = null;
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.update")).toHaveLength(2),
    );
    expect(only(server, "bindings.state")).toHaveLength(1);
    expect(
      only(server, "bindings.update").map(
        (request) => request.binding.updatedAt,
      ),
    ).toEqual([LATER, LATER]);
  });

  it("retries resume state after an edit without repeating saved content", async () => {
    const server = createServer({
      bindings: [{ ...MAIN_ONLY, paused: true }],
      bindingStateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(service).getByRole("textbox", { name: "Branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Resume Repo One" }),
    );
    await user.click(saveButton());
    await screen.findByText("Couldn't save Triggers. Save again to retry.");
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.state")).toHaveLength(1);

    server.state.bindingStateFailure = null;
    await user.click(saveButton());
    await waitFor(() => expect(only(server, "bindings.state")).toHaveLength(2));
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(
      only(server, "bindings.state").map((request) => request.write.updatedAt),
    ).toEqual([LATER, LATER]);
  });

  it("keeps Add by hand collapsed until asked and saves pause through the state route", async () => {
    const chatRule: ConnectorBindingDetails = {
      ...stored({
        id: "chat-rule",
        provider: "linear",
        installKey: "L1",
        scopeKey: "repo:2",
        triggers: [{ kind: "push", parameters: { branch: "main" } }],
      }),
      origin: "chat",
    };
    const manualRule = stored({
      id: "manual-rule",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
    const server = createServer({ bindings: [manualRule, chatRule] });
    const user = userEvent.setup();
    mount(server, { ...BASE, expandAddByHand: false });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(within(service).getByText("By hand · Priya Shah")).not.toBeNull();
    expect(within(service).getByText("From chat · Priya Shah")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Add by hand" }));
    await screen.findByRole("combobox", { name: "Scope" });

    const pause = within(service).getByRole("switch", {
      name: "Pause Repo Two",
    });
    await user.click(pause);
    expect(
      within(service).getByRole("switch", { name: "Resume Repo Two" }),
    ).not.toBeNull();
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.state")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.state")).write).toEqual({
      ...BOT,
      bindingId: "chat-rule",
      paused: true,
      updatedAt: STAMP,
    });
    expect(only(server, "bindings.update")).toEqual([]);
    expect(within(service).getByText("Paused")).not.toBeNull();
  });

  it("hides pause controls when the server says it does not store pause", async () => {
    const rule = stored({
      id: "legacy-rule",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "main" } }],
    });
    const server = createServer({ bindings: [rule], supportsPause: false });
    mount(server, BASE);

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("By hand · Priya Shah")).not.toBeNull();
    expect(within(service).queryByRole("switch")).toBeNull();
  });
});

describe("Triggers reads", () => {
  it("asks the first options page without a cursor, by the service's install and scope kind", async () => {
    const server = createServer({});
    mount(server, BASE);

    await scopeLoaded();

    const asked = single(only(server, "options.list"));
    expect(asked.query).toStrictEqual({
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "chat-1",
      provider: "linear",
      installKey: "L1",
      scopeKind: "repo",
    });
    expect(Object.hasOwn(asked.query, "cursor")).toBe(false);
  });

  it("keeps every binding the bot has in the shared cache while the view draws only its own services", async () => {
    const server = createServer({ bindings: [MULTI, SLACK_ROW] });
    const queryClient = mount(server, BASE);

    await scopeLoaded();

    expect(queryClient.getQueryData(bindingsKey(server))).toStrictEqual({
      op: "bindings.list",
      bindings: [MULTI, SLACK_ROW],
      supportsPause: true,
    });
    expect(screen.queryByText("channel:C1")).toBeNull();
    expect(screen.queryByText("Slack")).toBeNull();
    expect(screen.getAllByRole("checkbox", { name: "Push" })).toHaveLength(2);
  });

  it("offers GitHub and Sentry beside Linear and reads each one's scope options", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [GITHUB, SENTRY, LINEAR] });

    await screen.findByText("GitHub");
    expect(screen.getByText("acme-org")).toBeTruthy();
    await screen.findByText("Sentry");
    await screen.findByText("Linear");
    expect(screen.queryByText("linear-workspace")).toBeNull();

    await waitFor(() => {
      const providers = only(server, "options.list").map(
        (request) => request.query.provider,
      );
      expect(providers).toContain("github");
      expect(providers).toContain("sentry");
      expect(providers).toContain("linear");
    });
    const github = only(server, "options.list").filter(
      (request) => request.query.provider === "github",
    );
    expect(github[0].query).toMatchObject({ installKey: "G1" });
  });

  it.each([
    { label: "All projects", key: "all", later: false },
    { label: "Inbox", key: "project:123", later: false },
    { label: "Project 456", key: "project:456", later: true },
  ])(
    "Sentry saves $label with its advertised scope key",
    async ({ label, key, later }) => {
      const server = createServer({
        options: [
          { key: "all", label: "All projects" },
          { key: "project:123", label: "Inbox" },
        ],
        optionsCursor: "next",
        laterOptions: [{ key: "project:456", label: "Project 456" }],
      });
      const user = userEvent.setup();
      mount(server, {
        ...BASE,
        services: [{ ...SENTRY, descriptor: SENTRY_PROJECT_DESCRIPTOR }],
      });
      await scopeLoaded();

      expect(screen.queryByRole("combobox", { name: "Scope kind" })).toBeNull();
      expect(single(only(server, "options.list")).query).toMatchObject({
        provider: "sentry",
        scopeKind: "project",
      });
      if (later) {
        await user.click(screen.getByTestId("bot-trigger-more-sentry"));
        await waitFor(() => {
          expect(screen.queryByTestId("bot-trigger-more-sentry")).toBeNull();
        });
      }
      openCombobox("Scope");
      chooseOption(label);
      await user.click(
        screen.getByRole("checkbox", { name: "Issue resolved" }),
      );
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
      });
      expect(single(only(server, "bindings.create")).binding).toMatchObject({
        provider: "sentry",
        scopeKey: key,
        triggers: [{ kind: "issue.resolved", parameters: {} }],
      });
    },
  );

  it("names each GitHub install and draws only its own stored binding", async () => {
    const g1Row = stored({
      id: "g1-binding",
      provider: "github",
      installKey: "G1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "g1-branch" } }],
    });
    const g2Row = stored({
      id: "g2-binding",
      provider: "github",
      installKey: "G2",
      scopeKey: "repo:2",
      triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
    });
    const server = createServer({ bindings: [g1Row, g2Row] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, {
      ...BASE,
      services: [GITHUB, GITHUB_G2],
    });

    const [cardG1, cardG2] = await githubCards();
    expect(within(cardG1).getByText("acme-org")).toBeTruthy();
    const branchG1 = within(cardG1).getByDisplayValue("g1-branch");
    expect(within(cardG1).queryByDisplayValue("g2-branch")).toBeNull();
    expect(within(cardG2).getByText("octo-org")).toBeTruthy();
    const branchG2 = within(cardG2).getByDisplayValue("g2-branch");
    expect(within(cardG2).queryByDisplayValue("g1-branch")).toBeNull();

    fireEvent.change(branchG1, {
      target: { value: "held-from-g1" },
    });
    server.state.optionsClosed = ["G1"];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-g1-binding-push")),
      ).toBe(true);
    });
    expect(
      within(cardG1).getByRole("button", {
        name: "Connect GitHub (acme-org)",
      }).textContent,
    ).toContain("Connect");
    expect(saveButton().disabled).toBe(true);

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-g2-binding-push")),
    ).toBe(false);
    fireEvent.change(branchG2, {
      target: { value: "updated-by-g2" },
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "g2-binding",
      installKey: "G2",
      triggers: [{ kind: "push", parameters: { branch: "updated-by-g2" } }],
    });
  });

  it("draws a stored GitHub binding and a stored Sentry binding under their cards with their triggers checked", async () => {
    const server = createServer({ bindings: [GITHUB_ROW, SENTRY_ROW] });
    mount(server, { ...BASE, services: [GITHUB, SENTRY, LINEAR] });

    const githubKind = await screen.findByTestId("bot-trigger-kind-g1-push");
    const sentryKind = await screen.findByTestId("bot-trigger-kind-sn1-push");

    expect(isChecked(githubKind)).toBe(true);
    expect(isChecked(sentryKind)).toBe(true);
    expect(branchValue("bot-trigger-param-g1-push-branch")).toBe("main");
    expect(branchValue("bot-trigger-param-sn1-push-branch")).toBe("prod");
    expect(
      screen.getByTestId("bot-trigger-service-github").contains(githubKind),
    ).toBe(true);
    expect(
      screen.getByTestId("bot-trigger-service-sentry").contains(sentryKind),
    ).toBe(true);
  });

  it("asks for a scope kind only when the descriptor lists more than one", async () => {
    const server = createServer({});
    mount(server, BASE);
    await scopeLoaded();
    expect(screen.queryByRole("combobox", { name: "Scope kind" })).toBeNull();
    cleanup();

    mount(server, {
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: { ...PUSH_DESCRIPTOR, scopeKinds: ["repo", "org"] },
        },
      ],
    });

    expect(
      await screen.findByRole("combobox", { name: "Scope kind" }),
    ).toBeTruthy();
  });

  it("pages More through consecutive empty pages with distinct cursors before finding a repository", async () => {
    const server = createServer({
      optionsPages: {
        root: { options: [], nextCursor: "page-2" },
        "page-2": { options: [], nextCursor: "page-3" },
        "page-3": {
          options: [{ key: "repo:11", label: "Repo Eleven" }],
          nextCursor: null,
        },
      },
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB] });

    await screen.findByTestId("bot-trigger-more-github");
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(
      screen.queryByText("No repositories available. Check your access."),
    ).toBeNull();

    await user.click(screen.getByTestId("bot-trigger-kind-new-github-push"));
    fireEvent.change(
      screen.getByTestId("bot-trigger-param-new-github-push-branch"),
      { target: { value: "release" } },
    );

    await user.click(screen.getByTestId("bot-trigger-more-github"));
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
      expect(
        screen.queryByTestId("bot-trigger-more-spinner-github"),
      ).toBeNull();
    });
    expect(screen.getByTestId("bot-trigger-more-github")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(
      screen.queryByText("No repositories available. Check your access."),
    ).toBeNull();
    expect(
      isChecked(screen.getByTestId("bot-trigger-kind-new-github-push")),
    ).toBe(true);
    expect(branchValue("bot-trigger-param-new-github-push-branch")).toBe(
      "release",
    );

    await user.click(screen.getByTestId("bot-trigger-more-github"));
    await scopeLoaded();
    expect(screen.queryByTestId("bot-trigger-more-github")).toBeNull();
    expect(
      only(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "page-2", "page-3"]);

    openCombobox("Scope");
    chooseOption("Repo Eleven");
    expect(
      isChecked(screen.getByTestId("bot-trigger-kind-new-github-push")),
    ).toBe(true);
    expect(branchValue("bot-trigger-param-new-github-push-branch")).toBe(
      "release",
    );
    expect(saveButton().disabled).toBe(false);

    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.create")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.create")).binding).toMatchObject({
      provider: "github",
      installKey: "G1",
      scopeKey: "repo:11",
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
  });

  it("stops offering More when a later empty page returns a terminal null cursor", async () => {
    const server = createServer({
      bindings: [GITHUB_ROW],
      optionsPages: {
        root: { options: [], nextCursor: "page-2" },
        "page-2": { options: [], nextCursor: null },
      },
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB] });

    await screen.findByTestId("bot-trigger-more-github");
    await screen.findByTestId("bot-trigger-kind-g1-push");
    expect(
      screen.queryByText("No repositories available. Check your access."),
    ).toBeNull();

    fireEvent.change(screen.getByTestId("bot-trigger-param-g1-push-branch"), {
      target: { value: "hotfix" },
    });

    await user.click(screen.getByTestId("bot-trigger-more-github"));
    await screen.findByText("No repositories available. Check your access.");
    expect(screen.queryByTestId("bot-trigger-more-github")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(
      only(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "page-2"]);
    expect(isChecked(screen.getByTestId("bot-trigger-kind-g1-push"))).toBe(
      true,
    );
    expect(branchValue("bot-trigger-param-g1-push-branch")).toBe("hotfix");
    expect(saveButton().disabled).toBe(false);

    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "g1",
      installKey: "G1",
      triggers: [{ kind: "push", parameters: { branch: "hotfix" } }],
    });
  });
});

describe("Triggers services", () => {
  it("names Webhook and gives it no Connectors button", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [WEBHOOK] });

    await screen.findByText("Webhook");

    expect(screen.queryByTestId("bot-trigger-connectors-webhook")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Open Connectors/ }),
    ).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });

  it("links a service that is not connected to Connectors", async () => {
    const onConnectors = vi.fn();
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
      onConnectors,
    });

    await user.click(
      await screen.findByRole("button", {
        name: "Connect Linear",
      }),
    );

    expect(onConnectors).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });

  it("links a connected service whose scope list answers not connected, with no scope select", async () => {
    const onConnectors = vi.fn();
    const server = createServer({ optionsFailure: { kind: "not_connected" } });
    const user = userEvent.setup();
    mount(server, { ...BASE, onConnectors });

    await user.click(
      await screen.findByRole("button", {
        name: "Connect Linear",
      }),
    );

    expect(onConnectors).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Push" })).toBeNull();
  });

  it("names a connected service with no install and draws no Connectors button or scope select", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [LINEAR_NO_INSTALL] });

    await screen.findByText("Linear");

    expect(
      screen.queryByRole("button", { name: /Open Connectors/ }),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });
});

describe("Triggers reconnect", () => {
  it("keeps a disconnected service's triggers inactive and restores them without creating", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
      editStoredRows: false,
    });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(within(service).getByRole("button", { name: "Edit" })),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "options.list")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);

    rerender({ ...BASE, editStoredRows: false });

    const reconnectedService = await screen.findByTestId(
      "bot-trigger-service-linear",
    );
    const editAfterReconnect = within(reconnectedService).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() =>
      expect(controlDisabled(editAfterReconnect)).toBe(false),
    );
    await user.click(editAfterReconnect);
    const retained = await screen.findByTestId("bot-trigger-kind-b1-push");
    expect(isChecked(retained)).toBe(true);
    expect(controlDisabled(retained)).toBe(false);
    expect(branchInput().value).toBe("main");
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      false,
    );
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });

  it("hides a binding the read omitted and does not delete it", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const { queryClient } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(within(service).getByRole("button", { name: "Edit" })),
    ).toBe(true);
    server.state.bindings = [];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: bindingsKey(server),
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("bot-trigger-kind-b1-push")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    expect(only(server, "bindings.remove")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it.each<{
    readonly name: string;
    readonly service: BotTriggerServiceAdvertisement;
    readonly binding: ConnectorBindingDetails;
    readonly visible: boolean;
  }>([
    {
      name: "a Sentry row from S1 is hidden under connected S2",
      service: { ...SENTRY, installKey: "S2" },
      binding: SENTRY_ROW,
      visible: false,
    },
    {
      name: "a server-returned Sentry row stays disabled on its disconnected card",
      service: { ...SENTRY, installKey: null, connected: false },
      binding: SENTRY_ROW,
      visible: true,
    },
    {
      name: "an old GitHub row stays hidden on its disconnected card",
      service: {
        ...GITHUB,
        installKey: null,
        accountName: null,
        connected: false,
      },
      binding: GITHUB_ROW,
      visible: false,
    },
  ])("$name", async ({ service, binding, visible }) => {
    const server = createServer({ bindings: [binding] });
    mount(server, { ...BASE, services: [service] });

    await screen.findByTestId(`bot-trigger-service-${service.provider}`);
    const row = screen.queryByTestId(`bot-trigger-kind-${binding.id}-push`);
    if (!visible) {
      expect(row).toBeNull();
      return;
    }
    const serviceCard = screen.getByTestId(
      `bot-trigger-service-${service.provider}`,
    );
    expect(within(serviceCard).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(
        within(serviceCard).getByRole("button", { name: "Edit" }),
      ),
    ).toBe(true);
  });

  it("refetches triggers and marks Channels stale when the service disconnects, keeping the edit", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, {
      ...BASE,
      editStoredRows: false,
    });
    const channelsKey = botConnectorQueryKeys.channels(
      readScope(server.client),
      BOT,
    );
    queryClient.setQueryData(channelsKey, []);
    const service = await screen.findByTestId("bot-trigger-service-linear");
    const editBeforeDisconnect = within(service).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() =>
      expect(controlDisabled(editBeforeDisconnect)).toBe(false),
    );
    await user.click(editBeforeDisconnect);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    expect(only(server, "bindings.list")).toHaveLength(1);
    fireEvent.change(branchInput(), { target: { value: "topic" } });

    rerender({
      ...BASE,
      editStoredRows: false,
      services: [LINEAR_DISCONNECTED],
    });

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(
      controlDisabled(
        within(screen.getByTestId("bot-trigger-service-linear")).getByRole(
          "button",
          { name: "Edit" },
        ),
      ),
    ).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(queryClient.getQueryState(channelsKey)?.isInvalidated).toBe(true);
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);

    rerender({ ...BASE, editStoredRows: false });
    const reconnectedService = await screen.findByTestId(
      "bot-trigger-service-linear",
    );
    const edit = within(reconnectedService).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() => expect(controlDisabled(edit)).toBe(false));
    await user.click(edit);
    expect(branchInput().value).toBe("topic");
  });

  it("saves a returned row after the advertisement install changes and holds the edit while disconnected", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, {
      ...BASE,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    const edit = within(service).getByRole("button", { name: "Edit" });
    await waitFor(() => expect(controlDisabled(edit)).toBe(false));
    await user.click(edit);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    expect(saveButton().disabled).toBe(false);

    rerender({
      ...BASE,
      editStoredRows: false,
      services: [LINEAR_DISCONNECTED],
    });

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(
      controlDisabled(
        within(screen.getByTestId("bot-trigger-service-linear")).getByRole(
          "button",
          { name: "Edit" },
        ),
      ),
    ).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();

    rerender({
      ...BASE,
      editStoredRows: false,
      services: [LINEAR_L2],
    });

    const reconnectedService = await screen.findByTestId(
      "bot-trigger-service-linear",
    );
    const editAfterReconnect = within(reconnectedService).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() =>
      expect(controlDisabled(editAfterReconnect)).toBe(false),
    );
    await user.click(editAfterReconnect);
    expect(branchInput().value).toBe("topic");
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    const update = single(only(server, "bindings.update"));
    expect(update.binding.installKey).toBe("L1");
    expect(update.binding.triggers).toStrictEqual([
      { kind: "push", parameters: { branch: "topic" } },
    ]);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("does not let a hidden draft block the advertisement that replaced it", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    openCombobox("Scope");
    chooseOption("Repo One");
    expect(saveButton().disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);

    rerender({ ...BASE, services: [LINEAR_L2] });

    await scopeLoaded();
    expect(saveButton().disabled).toBe(true);
    openCombobox("Scope");
    chooseOption("Repo One");
    expect(saveButton().disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.create")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.create")).binding.installKey).toBe(
      "L2",
    );
  });

  it("marks Channels stale while the bindings reload is still in flight", async () => {
    let release = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = createServer({ bindings: [MAIN_ONLY] });
    const { queryClient, rerender } = renderTriggers(server, BASE);
    const channelsKey = botConnectorQueryKeys.channels(
      readScope(server.client),
      BOT,
    );
    queryClient.setQueryData(channelsKey, []);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    server.state.listHold = hold;

    rerender({ ...BASE, services: [LINEAR_DISCONNECTED] });

    await waitFor(() => {
      expect(queryClient.getQueryState(channelsKey)?.isInvalidated).toBe(true);
    });
    release();
    server.state.listHold = null;
  });
});

function triggerDef(
  kind: string,
  label: string,
  parameters: ConnectorBindingSchema["triggers"][number]["parameters"],
): ConnectorBindingSchema["triggers"][number] {
  return {
    kind,
    label,
    sender: "either",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters,
  };
}

describe("Triggers parameter labels", () => {
  it("shows all seven approved filter labels across string and list fields in the Triggers form", async () => {
    const jiraRow = stored({
      id: "j1",
      provider: "jira",
      installKey: "J1",
      scopeKey: "project:ENG",
      triggers: [
        {
          kind: "issue_assigned",
          parameters: { assigneeAccountIds: ["acc-1"] },
        },
        {
          kind: "issue_transitioned",
          parameters: { toStatuses: ["Done"] },
        },
      ],
    });
    const services: readonly BotTriggerServiceAdvertisement[] = [
      {
        provider: "jira",
        installKey: "J1",
        accountName: null,
        connected: true,
        descriptor: {
          scopeKinds: ["project"],
          triggers: [
            triggerDef("issue_assigned", "Issue assigned", [
              {
                key: "assigneeAccountIds",
                type: "string-list",
                required: false,
              },
            ]),
            triggerDef("issue_transitioned", "Issue transitioned", [
              { key: "toStatuses", type: "string-list", required: false },
            ]),
          ],
        },
      },
      {
        ...LINEAR,
        descriptor: {
          scopeKinds: ["team"],
          triggers: [
            triggerDef("issue_updated", "Issue updated", [
              { key: "stateTypes", type: "string-list", required: false },
            ]),
          ],
        },
      },
      {
        provider: "pagerduty",
        installKey: "P1",
        accountName: null,
        connected: true,
        descriptor: {
          scopeKinds: ["service"],
          triggers: [
            triggerDef("incident_triggered", "Incident triggered", [
              { key: "urgencies", type: "string-list", required: false },
            ]),
          ],
        },
      },
      {
        ...SENTRY,
        descriptor: {
          scopeKinds: ["project"],
          triggers: [
            triggerDef("issue.created", "Issue created", [
              { key: "levels", type: "string-list", required: false },
              { key: "rules", type: "string-list", required: false },
              { key: "emoji", type: "string", required: false },
            ]),
          ],
        },
      },
    ];
    const server = createServer({ bindings: [jiraRow] });
    const user = userEvent.setup();
    mount(server, { ...BASE, services });

    expect(
      await screen.findByRole("textbox", { name: "Assignee account IDs" }),
    ).toHaveProperty("value", "acc-1");
    expect(screen.getByRole("textbox", { name: "New status" })).toHaveProperty(
      "value",
      "Done",
    );

    await user.click(
      await screen.findByRole("checkbox", { name: "Issue updated" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: "Incident triggered" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Issue created" }));

    for (const label of ["State type", "Urgency", "Level", "Rule", "Emoji"]) {
      expect(screen.getByRole("textbox", { name: label })).toBeTruthy();
    }
  });

  it("formats unknown parameter keys into words without uppercasing substrings of words", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: {
            scopeKinds: ["team"],
            triggers: [
              triggerDef("custom_event", "Custom event", [
                { key: "channel_ids", type: "string-list", required: false },
                { key: "teamId", type: "string", required: false },
                { key: "userIds", type: "string-list", required: false },
                { key: "validOnly", type: "boolean", required: false },
              ]),
            ],
          },
        },
      ],
    });
    await scopeLoaded();

    await user.click(screen.getByRole("checkbox", { name: "Custom event" }));

    for (const label of ["Channel IDs", "Team ID", "User IDs"]) {
      expect(screen.getByRole("textbox", { name: label })).toBeTruthy();
    }
    expect(screen.getByRole("checkbox", { name: "Valid only" })).toBeTruthy();
  });
});
