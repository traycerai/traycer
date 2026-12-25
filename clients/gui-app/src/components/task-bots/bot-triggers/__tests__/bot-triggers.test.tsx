/**
 * The Triggers section of the Edit bot dialog: what it draws while closed, a
 * row's origin and pause state, the reads it asks for, its services, "Add by
 * hand" and a reconnect. Over a fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import {
  act,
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
  githubCards,
  choosePlace,
  openEdit,
  openPlaces,
  placeControl,
  cancelForm,
  saveButton,
  nothingCanBeSent,
  branchInput,
  isChecked,
  branchValue,
  controlDisabled,
  saveGateText,
  showServices,
  openService,
  scopeLoaded,
  deferred,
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
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(
      await within(service).findByRole("switch", { name: "Pause Repo One" }),
    );
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    expect(screen.queryByRole("checkbox", { name: "Mention" })).toBeNull();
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
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(
      await within(service).findByRole("switch", { name: "Resume Repo One" }),
    );
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    await openEdit(user, "Repo One");
    expect(screen.queryByRole("checkbox", { name: "Mention" })).toBeNull();
    fireEvent.change(branchInput(), { target: { value: "release" } });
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
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(
      await within(service).findByRole("switch", { name: "Pause Repo One" }),
    );
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await screen.findByText("Couldn't save");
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
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(
      await within(service).findByRole("switch", { name: "Resume Repo One" }),
    );
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await screen.findByText("Couldn't save");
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
    mount(server, BASE);

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(screen.queryByTestId("bot-trigger-scope-linear")).toBeNull();
    expect(within(service).getByText("By hand · Priya Shah")).not.toBeNull();
    expect(within(service).getByText("From chat · Priya Shah")).not.toBeNull();
    expect(screen.queryByRole("list", { name: "Services" })).toBeNull();
    const pause = await within(service).findByRole("switch", {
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

    await scopeLoaded("Linear");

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

    await screen.findByRole("button", { name: "Edit Repo One" });

    expect(queryClient.getQueryData(bindingsKey(server))).toStrictEqual({
      op: "bindings.list",
      bindings: [MULTI, SLACK_ROW],
      supportsPause: true,
    });
    expect(screen.queryByText("channel:C1")).toBeNull();
    expect(screen.queryByText("Slack")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(1);
  });

  it("offers GitHub and Sentry beside Linear, without Webhook, and reads each one's scope options", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [GITHUB, SENTRY, LINEAR, WEBHOOK] });

    const list = await showServices();
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["GitHub (acme-org)", "Sentry", "Linear"]);
    expect(within(list).queryByText("Webhook")).toBeNull();
    expect(within(list).getByText("acme-org")).toBeTruthy();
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
    { label: "All projects", key: "all" },
    { label: "Inbox", key: "project:123" },
    { label: "Project 456", key: "project:456" },
  ])(
    "Sentry saves $label with its advertised scope key, then starts over on All",
    async ({ label, key }) => {
      const server = createServer({
        options: [
          { key: "project:123", label: "Inbox" },
          { key: "all", label: "All projects" },
        ],
        optionsCursor: "next",
        laterOptions: [{ key: "project:456", label: "Project 456" }],
      });
      const user = userEvent.setup();
      mount(server, {
        ...BASE,
        services: [{ ...SENTRY, descriptor: SENTRY_PROJECT_DESCRIPTOR }],
      });
      const scope = await scopeLoaded("Sentry");
      expect(scope.textContent).toContain("All projects");
      expect(single(only(server, "options.list")).query).toMatchObject({
        provider: "sentry",
        scopeKind: "project",
      });
      await openPlaces(user, "sentry");
      await screen.findByRole("option", { name: "Project 456" });
      expect(
        screen
          .getAllByRole("option")
          .slice(0, 2)
          .map((option) => option.textContent),
      ).toEqual(["All projects", "Inbox"]);
      await choosePlace(user, "sentry", label);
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
      await waitFor(() => {
        expect(
          screen.queryByRole("group", { name: "New Sentry trigger" }),
        ).toBeNull();
      });
      const next = await openService("Sentry");
      expect(
        isChecked(
          within(next).getByRole("checkbox", { name: "Issue resolved" }),
        ),
      ).toBe(false);
      expect(placeControl("sentry").textContent).toContain("All projects");
      expect(saveButton().disabled).toBe(true);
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
    await within(cardG1).findByRole("button", { name: "Edit Repo One" });
    expect(within(cardG1).queryByText("Repo Two")).toBeNull();
    expect(within(cardG2).getByText("octo-org")).toBeTruthy();
    await within(cardG2).findByRole("button", { name: "Edit Repo Two" });
    expect(within(cardG2).queryByText("Repo One")).toBeNull();

    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("g1-branch");
    fireEvent.change(branchInput(), { target: { value: "held-from-g1" } });
    server.state.optionsClosed = ["G1"];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await screen.findByRole("button", { name: "Connect GitHub (acme-org)" });
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(
      controlDisabled(
        await screen.findByRole("button", { name: "Edit repo:1" }),
      ),
    ).toBe(true);
    expect(saveButton().disabled).toBe(true);

    await openEdit(user, "Repo Two");
    expect(branchInput().value).toBe("g2-branch");
    fireEvent.change(branchInput(), { target: { value: "updated-by-g2" } });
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
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB, SENTRY, LINEAR] });

    for (const [provider, place, id, branch] of [
      ["github", "Repo One", "g1", "main"],
      ["sentry", "Repo Two", "sn1", "prod"],
    ]) {
      const card = await screen.findByTestId(`bot-trigger-service-${provider}`);
      expect(
        await within(card).findByRole("button", { name: `Edit ${place}` }),
      ).toBeTruthy();
      expect(within(card).getByText("Push")).toBeTruthy();
      await openEdit(user, place);
      expect(isChecked(screen.getByTestId(`bot-trigger-kind-${id}-push`))).toBe(
        true,
      );
      expect(branchValue(`bot-trigger-param-${id}-push-branch`)).toBe(branch);
      await cancelForm(user);
    }
  });

  it("draws one place control and lists places by the first scope kind that is not all", async () => {
    const server = createServer({});
    mount(server, {
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: {
            ...PUSH_DESCRIPTOR,
            scopeKinds: ["all", "org", "repo"],
          },
        },
      ],
    });
    await scopeLoaded("Linear");

    expect(screen.getAllByTestId(/^bot-trigger-scope-/)).toHaveLength(1);
    expect(single(only(server, "options.list")).query.scopeKind).toBe("org");
  });

  it("loads later pages by itself through consecutive empty ones until it finds a repository", async () => {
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

    await openService("GitHub (acme-org)");
    await user.click(screen.getByTestId("bot-trigger-kind-new-github-push"));
    fireEvent.change(
      screen.getByTestId("bot-trigger-param-new-github-push-branch"),
      { target: { value: "release" } },
    );
    await openPlaces(user, "github");

    await waitFor(() => {
      expect(placeControl("github").textContent).toContain("Repo Eleven");
    });
    expect(
      only(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "page-2", "page-3"]);
    expect(
      isChecked(screen.getByTestId("bot-trigger-kind-new-github-push")),
    ).toBe(true);
    expect(branchValue("bot-trigger-param-new-github-push-branch")).toBe(
      "release",
    );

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

  it("reads a stored trigger's place to the last page, keeps it savable and says a new one has nothing to watch", async () => {
    const server = createServer({
      bindings: [GITHUB_ROW],
      optionsPages: {
        root: { options: [], nextCursor: "page-2" },
        "page-2": { options: [], nextCursor: null },
      },
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB] });

    await openEdit(user, "repo:1");
    await waitFor(() => {
      expect(placeControl("github").textContent).toBe("repo:1");
    });
    expect(
      only(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "page-2"]);
    fireEvent.change(branchInput(), { target: { value: "hotfix" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "g1",
      installKey: "G1",
      triggers: [{ kind: "push", parameters: { branch: "hotfix" } }],
    });

    await openService("GitHub (acme-org)");
    expect(
      await screen.findByText("No repositories available. Check your access."),
    ).toBeTruthy();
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

  it("offers a service that is not connected only in the list, with Connect", async () => {
    const onConnectors = vi.fn();
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
      onConnectors,
    });

    await screen.findByRole("button", { name: "Add by hand" });
    expect(screen.queryByTestId("bot-trigger-service-linear")).toBeNull();
    const list = await showServices();
    expect(within(list).queryByRole("button", { name: "Linear" })).toBeNull();
    await user.click(
      within(list).getByRole("button", { name: "Connect Linear" }),
    );

    expect(onConnectors).toHaveBeenCalledExactlyOnceWith("linear");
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

    const list = await showServices();
    fireEvent.click(within(list).getByRole("button", { name: "Linear" }));
    const card = await screen.findByRole("group", { name: "Linear" });

    expect(
      within(card).queryByRole("button", { name: "Connect Linear" }),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });
});

/** A service that offers "All" and needs nothing but a ticked event. */
const TEAM_OR_ALL_DESCRIPTOR: ConnectorBindingSchema = {
  scopeKinds: ["team", "all"],
  triggers: SENTRY_PROJECT_DESCRIPTOR.triggers,
};
const LINEAR_ALL: BotTriggerServiceAdvertisement = {
  ...LINEAR,
  descriptor: TEAM_OR_ALL_DESCRIPTOR,
};
const TEAMS = [
  { key: "team:1", label: "Core" },
  { key: "team:2", label: "Web" },
];

describe("Add by hand", () => {
  it("opens one service's form at a time and saves only that one", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB, GITHUB_G2, LINEAR] });

    const linear = await openService("Linear");
    expect(document.activeElement).toBe(linear);
    expect(screen.queryByRole("list", { name: "Services" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
    await user.click(within(linear).getByRole("checkbox", { name: "Push" }));
    await cancelForm(user);

    const github = await openService("GitHub (octo-org)");
    expect(screen.queryAllByRole("group", { name: /^New / })).toEqual([github]);
    await choosePlace(user, "github", "Repo Two");
    await user.click(within(github).getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "g2-branch" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.queryByRole("group", { name: /^New / })).toBeNull();
    });
    expect(single(only(server, "bindings.create")).binding).toMatchObject({
      provider: "github",
      installKey: "G2",
      scopeKey: "repo:2",
    });
  });

  it.each([
    {
      name: "the options answer",
      options: [...TEAMS, { key: "all", label: "Every team" }],
      descriptor: TEAM_OR_ALL_DESCRIPTOR,
      label: "Every team",
    },
    {
      name: "the service's mention scope",
      options: TEAMS,
      descriptor: {
        ...TEAM_OR_ALL_DESCRIPTOR,
        mentionScope: {
          key: "all" as const,
          label: "Whole workspace",
          narrowKind: "team" as const,
        },
      },
      label: "Whole workspace",
    },
    {
      name: "the place kind",
      options: TEAMS,
      descriptor: TEAM_OR_ALL_DESCRIPTOR,
      label: "All teams",
    },
  ])(
    "starts on All, named by $name, and saves it with one tick",
    async ({ options, descriptor, label }) => {
      const server = createServer({ options });
      const user = userEvent.setup();
      mount(server, { ...BASE, services: [{ ...LINEAR, descriptor }] });
      const scope = await scopeLoaded("Linear");
      await waitFor(() => expect(scope.textContent).toBe(label));
      expect(single(only(server, "options.list")).query.scopeKind).toBe("team");
      await openPlaces(user, "linear");
      await screen.findByRole("option", { name: "Web" });
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual([label, "Core", "Web"]);
      await choosePlace(user, "linear", label);

      await user.click(
        screen.getByRole("checkbox", { name: "Issue resolved" }),
      );
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
      });
      expect(single(only(server, "bindings.create")).binding.scopeKey).toBe(
        "all",
      );
    },
  );

  it.each(["loading", "unavailable"] as const)(
    "keeps All savable while the places are %s",
    async (read) => {
      const hold = deferred();
      const server = createServer(
        read === "loading"
          ? { optionsHold: hold.promise }
          : { optionsFailure: { kind: "unavailable" } },
      );
      const user = userEvent.setup();
      mount(server, { ...BASE, services: [LINEAR_ALL] });
      const scope = await scopeLoaded("Linear");
      await openPlaces(user, "linear");
      expect(
        await screen.findByText(
          read === "loading" ? "Loading teams" : "Couldn't load teams",
        ),
      ).toBeTruthy();
      expect(scope.textContent).toBe("All teams");

      await user.click(
        screen.getByRole("checkbox", { name: "Issue resolved" }),
      );
      expect(saveGateText()).toBe("open");
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
      });
      expect(single(only(server, "bindings.create")).binding.scopeKey).toBe(
        "all",
      );
      hold.resolve();
    },
  );

  it("says there is nothing to watch when the finished list is empty, and keeps Save off", async () => {
    const server = createServer({ options: [] });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_ALL] });
    const trigger = await openService("Linear");
    await screen.findByText("No teams available. Check your access.");
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();

    const event = within(trigger).getByRole("checkbox", {
      name: "Issue resolved",
    });
    await user.click(event);
    expect(saveGateText()).toBe("blocked");
    expect(nothingCanBeSent()).toBe(true);

    await user.click(event);
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it.each([
    {
      name: "ends up empty",
      change: { options: [] },
      status: "No teams available. Check your access.",
      control: null,
    },
    {
      name: "fails to load",
      change: { optionsFailure: { kind: "unavailable" } },
      status: "Couldn't load teams",
      control: "team:1",
    },
  ] as const)(
    "keeps Save off for a chosen place when the list then $name",
    async ({ change, status, control }) => {
      const server = createServer({ options: TEAMS });
      const user = userEvent.setup();
      const queryClient = mount(server, { ...BASE, services: [LINEAR_ALL] });
      await scopeLoaded("Linear");
      await choosePlace(user, "linear", "Core");
      await user.click(
        screen.getByRole("checkbox", { name: "Issue resolved" }),
      );
      expect(saveButton().disabled).toBe(false);

      Object.assign(server.state, change);
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "options"],
        });
      });

      if (control === null) {
        expect(await screen.findByText(status)).toBeTruthy();
        expect(screen.queryByTestId("bot-trigger-scope-linear")).toBeNull();
      } else {
        await waitFor(() => {
          expect(placeControl("linear").textContent).toBe(control);
        });
        await openPlaces(user, "linear");
        expect(screen.getByText(status)).toBeTruthy();
      }
      expect(saveGateText()).toBe("blocked");
      expect(nothingCanBeSent()).toBe(true);
    },
  );

  it.each([
    {
      name: "chooses the only place of a finished list",
      optionsCursor: null,
      shown: "Repo One",
    },
    {
      name: "leaves the choice to the person while More could add places",
      optionsCursor: "next",
      shown: "Choose a repository",
    },
  ])("$name", async ({ optionsCursor, shown }) => {
    const server = createServer({
      options: [{ key: "repo:1", label: "Repo One" }],
      optionsCursor,
    });
    mount(server, BASE);

    const scope = await scopeLoaded("Linear");

    await waitFor(() => expect(scope.textContent).toBe(shown));
    expect(saveGateText()).toBe("open");
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("names a stored All trigger that the options answer does not list", async () => {
    const server = createServer({
      bindings: [{ ...MAIN_ONLY, scopeKey: "all" }],
      options: TEAMS,
    });
    mount(server, { ...BASE, services: [LINEAR_ALL] });

    const card = await screen.findByTestId("bot-trigger-service-linear");

    expect(within(card).getByText("All teams")).toBeTruthy();
    expect(within(card).queryByText("all")).toBeNull();
  });
});

describe("Triggers reconnect", () => {
  it("keeps a disconnected service's triggers inactive and restores them without creating", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
    });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(
        within(service).getByRole("button", { name: "Edit repo:1" }),
      ),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(screen.queryByTestId("bot-trigger-scope-linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);

    rerender(BASE);

    await openEdit(user, "Repo One");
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
      controlDisabled(within(service).getByRole("button", { name: /^Edit / })),
    ).toBe(true);
    server.state.bindings = [];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: bindingsKey(server),
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("bot-trigger-service-linear")).toBeNull();
    });
    expect(screen.queryByTestId("bot-trigger-kind-b1-push")).toBeNull();
    const list = await showServices();
    expect(
      within(list).getByRole("button", { name: "Connect Linear" }),
    ).toBeTruthy();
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

    await showServices();
    const card = screen.queryByTestId(
      `bot-trigger-service-${service.provider}`,
    );
    if (!visible) {
      expect(card).toBeNull();
      expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
      return;
    }
    if (card === null) throw new Error("expected the stored row's card");
    expect(within(card).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(within(card).getByRole("button", { name: /^Edit / })),
    ).toBe(true);
  });

  it("keeps the opened service on screen with Connect when it loses its install", async () => {
    const server = createServer({});
    const { rerender } = renderTriggers(server, BASE);
    await scopeLoaded("Linear");

    rerender({ ...BASE, services: [LINEAR_DISCONNECTED] });

    const card = screen.getByRole("group", { name: "Linear" });
    expect(
      within(card).getByRole("button", { name: "Connect Linear" }),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
  });

  it("refetches triggers and marks Channels stale when the service disconnects, keeping the edit", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, {
      ...BASE,
    });
    const channelsKey = botConnectorQueryKeys.channels(
      readScope(server.client),
      BOT,
    );
    queryClient.setQueryData(channelsKey, []);
    await openEdit(user, "Repo One");
    expect(only(server, "bindings.list")).toHaveLength(1);
    fireEvent.change(branchInput(), { target: { value: "topic" } });

    rerender({
      ...BASE,
      services: [LINEAR_DISCONNECTED],
    });

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(
      controlDisabled(screen.getByRole("button", { name: /^Edit / })),
    ).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(queryClient.getQueryState(channelsKey)?.isInvalidated).toBe(true);
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);

    rerender(BASE);
    await screen.findByRole("group", { name: "Edit Linear trigger" });
    expect(branchInput().value).toBe("topic");
  });

  it("saves a returned row after the advertisement install changes and holds the edit while disconnected", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, {
      ...BASE,
    });
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    expect(saveButton().disabled).toBe(false);

    rerender({
      ...BASE,
      services: [LINEAR_DISCONNECTED],
    });

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(
      controlDisabled(screen.getByRole("button", { name: /^Edit / })),
    ).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();

    rerender({
      ...BASE,
      services: [LINEAR_L2],
    });

    await screen.findByRole("group", { name: "Edit Linear trigger" });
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
    await scopeLoaded("Linear");
    await choosePlace(user, "linear", "Repo One");
    expect(saveButton().disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);

    rerender({ ...BASE, services: [LINEAR_L2] });

    expect(saveGateText()).toBe("open");
    await scopeLoaded("Linear");
    expect(saveButton().disabled).toBe(true);
    await choosePlace(user, "linear", "Repo One");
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
    await screen.findByRole("button", { name: "Edit Repo One" });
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

    await openEdit(user, "project:ENG");
    expect(
      screen.getByRole("textbox", { name: "Assignee account IDs" }),
    ).toHaveProperty("value", "acc-1");
    expect(screen.getByRole("textbox", { name: "New status" })).toHaveProperty(
      "value",
      "Done",
    );
    await cancelForm(user);

    for (const [service, event, label] of [
      ["Linear", "Issue updated", "State type"],
      ["PagerDuty", "Incident triggered", "Urgency"],
    ]) {
      const trigger = await openService(service);
      await user.click(within(trigger).getByRole("checkbox", { name: event }));
      expect(screen.getByRole("textbox", { name: label })).toBeTruthy();
      await cancelForm(user);
    }

    // Sentry's new trigger starts with "Issue created" ticked.
    await openService("Sentry");
    expect(screen.getByRole("button", { name: /^Level: / })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Rule: / })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Emoji" })).toBeTruthy();
  });

  it.each([
    {
      provider: "pagerduty" as const,
      says: ["Answers: a note on the incident", "Sam's Mac is off since"],
    },
    { provider: "sentry" as const, says: [] },
  ])(
    "says where a $provider trigger's answers go and why none come only for PagerDuty",
    async ({ provider, says }) => {
      const binding = {
        ...stored({
          id: "p1",
          provider,
          installKey: "P1",
          scopeKey: "repo:1",
          triggers: [{ kind: "push", parameters: { branch: "main" } }],
        }),
        answers: "a note on the incident",
      };
      const server = createServer({
        intercept: (request) =>
          request.op === "bindings.list"
            ? Promise.resolve({
                kind: "ok",
                answer: {
                  op: "bindings.list",
                  bindings: [binding],
                  supportsPause: true,
                  computer: { name: "Sam's Mac", offSince: STAMP },
                },
              })
            : null,
      });
      mount(server, {
        ...BASE,
        services: [{ ...LINEAR, provider, installKey: "P1" }],
      });

      await screen.findByTestId("bot-trigger-remove-p1");

      expect(
        screen
          .queryAllByText(/^Answers:| is off since /u)
          .map((line) => line.textContent.replace(/ since .*$/u, " since")),
      ).toEqual(says);
    },
  );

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
    await scopeLoaded("Linear");

    await user.click(screen.getByRole("checkbox", { name: "Custom event" }));

    for (const label of ["Channel IDs", "Team ID", "User IDs"]) {
      expect(screen.getByRole("textbox", { name: label })).toBeTruthy();
    }
    expect(screen.getByRole("checkbox", { name: "Valid only" })).toBeTruthy();
  });
});
