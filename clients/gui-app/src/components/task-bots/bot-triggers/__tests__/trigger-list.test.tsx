import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  authnHostRowFixture,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  SharedTaskCollaboratorsContext,
  type SharedTaskCollaborators,
} from "@/hooks/epic/task-shared-reads-context";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import {
  UNRESOLVED_MEMBERS,
  type MemberResolver,
} from "@/lib/identity/member-directory";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  BASE,
  BOT,
  BOT_HOST,
  GITHUB,
  GITHUB_ROW,
  LINEAR,
  LINEAR_DISCONNECTED,
  MAIN_ONLY,
  PUSH_WITH_MENTION_DESCRIPTOR,
  SECOND,
  SENTRY,
  SENTRY_PROJECT_DESCRIPTOR,
  bindingsKey,
  botComputer,
  controlDisabled,
  createServer,
  deferred,
  endTriggersTest,
  only,
  renderTriggers,
  single,
  startTriggersTest,
  stored,
  triggerTree,
  type MountOptions,
  type Server,
} from "./bot-triggers-test-support";
import { PAGERDUTY, pagerDutyRow } from "./pagerduty-trigger-test-support";
import {
  PROJECTS,
  SENTRY_FORM,
  answerRules,
  rulesAnswer,
  sentryRow,
} from "./sentry-trigger-test-support";

const OPTIONS = [
  { key: "repo:1", label: "Repo One" },
  { key: "repo:2", label: "Repo Two" },
  { key: "repo:3", label: "Repo Three" },
  { key: "repo:4", label: "Repo Four" },
];

const THIRD = stored({
  id: "b3",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:3",
  triggers: [{ kind: "push", parameters: { branch: "staging" } }],
});

const FOURTH = stored({
  id: "b4",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:4",
  triggers: [{ kind: "push", parameters: { branch: "release" } }],
});

function collaborator(
  userId: string,
  displayName: string,
): EpicCollaboratorView {
  return {
    key: `user:${userId}`,
    userId,
    displayName,
    email: "",
    handle: "",
    avatarUrl: null,
    role: "editor",
    accessSource: "direct-user",
    teamId: null,
    teamName: null,
  };
}

const COLLABORATORS = [
  collaborator("user-priya", "Priya Shah"),
  collaborator("user-email", "someone@example.com"),
];

const PEOPLE: SharedTaskCollaborators = {
  epicId: BOT.taskId,
  collaborators: {
    directUsers: COLLABORATORS,
    teams: [],
    ownerTeam: null,
    flatRows: COLLABORATORS,
  },
};

const TEAM_ONLY: SharedTaskCollaborators = {
  epicId: BOT.taskId,
  collaborators: {
    directUsers: [],
    teams: [],
    ownerTeam: {
      key: "team:team-1",
      teamId: "team-1",
      teamName: "Acme",
      role: "owner",
      members: [],
    },
    flatRows: [],
  },
};

const TEAM_MEMBERS = new Map([
  ["user-sam", "Sam Rivera"],
  ["user-email", "someone@example.com"],
]);

function mountSection(server: Server, options: MountOptions): QueryClient {
  return mountSectionWith(server, options, PEOPLE, UNRESOLVED_MEMBERS);
}

function mountSectionWith(
  server: Server,
  options: MountOptions,
  people: SharedTaskCollaborators,
  resolveMember: MemberResolver,
): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  render(
    <SharedTaskCollaboratorsContext value={people}>
      <PersonMembersContext value={resolveMember}>
        {triggerTree(queryClient, server, options)}
      </PersonMembersContext>
    </SharedTaskCollaboratorsContext>,
  );
  return queryClient;
}

interface RestorableControls {
  removeHold: Promise<void> | null;
  restoreHold: Promise<void> | null;
  removeFailure: BotConnectorSettingsFailure | null;
  restoreFailure: BotConnectorSettingsFailure | null;
}

function createRestorableServer(initial: readonly ConnectorBindingDetails[]): {
  readonly server: Server;
  readonly controls: RestorableControls;
} {
  const order = new Map(initial.map((row, index) => [row.id, index]));
  const removed = new Map<string, ConnectorBindingDetails>();
  const controls: RestorableControls = {
    removeHold: null,
    restoreHold: null,
    removeFailure: null,
    restoreFailure: null,
  };
  const server = createServer({
    bindings: [...initial],
    options: OPTIONS,
    intercept: (request): Promise<BotConnectorSettingsResult> | null => {
      if (request.op === "bindings.remove") {
        return (async () => {
          if (controls.removeHold !== null) await controls.removeHold;
          if (controls.removeFailure !== null) return controls.removeFailure;
          const { bindingId } = request.query;
          const row = server.state.bindings.find(({ id }) => id === bindingId);
          if (row !== undefined) removed.set(bindingId, row);
          server.state.bindings = server.state.bindings.filter(
            ({ id }) => id !== bindingId,
          );
          return {
            kind: "ok",
            answer: { op: "bindings.remove", restorable: true },
          };
        })();
      }
      if (request.op === "bindings.restore") {
        return (async () => {
          if (controls.restoreHold !== null) await controls.restoreHold;
          if (controls.restoreFailure !== null) return controls.restoreFailure;
          const { bindingId } = request.write;
          const row = removed.get(bindingId);
          if (row === undefined) return { kind: "not_found" };
          removed.delete(bindingId);
          const next = [
            ...server.state.bindings.filter(({ id }) => id !== bindingId),
            row,
          ].toSorted(
            (left, right) =>
              (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0),
          );
          server.state.bindings = next;
          return {
            kind: "ok",
            answer: { op: "bindings.restore", binding: row },
          };
        })();
      }
      return null;
    },
  });
  return { server, controls };
}

function rowSummaries(): string[] {
  const list = screen.getByRole("list", { name: "Event triggers" });
  return within(list)
    .getAllByRole("listitem")
    .map((item) => {
      const status = within(item).queryByRole("status")?.textContent ?? "";
      const line =
        item.querySelector("span.wrap-anywhere")?.textContent ?? "unknown";
      return `${line} [${status}]`;
    });
}

let transport: OwnEnvironmentTransport | null = null;
let serviceRead: Promise<Response> | null = null;
const environmentId = "env-team-a";

const GITLAB_OFF: BotTriggerServiceAdvertisement = {
  ...LINEAR_DISCONNECTED,
  provider: "gitlab",
};
const GITLAB_ROW = stored({
  id: "gl1",
  provider: "gitlab",
  installKey: "GL1",
  scopeKey: "repo:1",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});

function disconnectedService(
  provider: "gitlab" | "pagerduty",
  statusReason: string | null,
): Response {
  const installKey = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  return jsonResponse(200, {
    connectors: [
      {
        catalogueId: provider,
        tools: null,
        events: {
          status: "disconnected",
          installs: [
            {
              id: installKey,
              environmentId,
              provider,
              vendorAccountId: "42",
              vendorAccountLabel: "Acme",
              botAddress: null,
              status: "disconnected",
              statusReason,
            },
          ],
        },
        actionSnapshot: {
          tools: null,
          install: {
            installKey,
            ownershipGeneration: "1c2d3e4f-5a6b-4c5d-8e6f-708192a3b4c5",
            credentialRevision: 1,
          },
        },
      },
    ],
  });
}

async function installEnvironmentRole(
  effectiveRole: "editor" | "viewer",
): Promise<void> {
  const directory = {
    environments: [
      {
        environmentId,
        ownerKind: "organization" as const,
        ownerId: "team-1",
        roomId: "room-1",
        label: "Team",
        effectiveRole,
        kind: "team" as const,
        hostCount: 1,
        providerHandle: null,
      },
    ],
  };
  transport = installOwnEnvironmentTransport((request) => {
    const path = request.url.pathname;
    if (path === "/api/environments") return jsonResponse(200, directory);
    if (path.endsWith("/hosts")) {
      return jsonResponse(200, {
        hosts: [authnHostRowFixture({ hostId: BOT_HOST })],
      });
    }
    if (path.endsWith("/members")) {
      return jsonResponse(200, { viewer: { effectiveRole } });
    }
    if (path.endsWith("/connector-services"))
      return serviceRead ?? jsonResponse(200, { connectors: [] });
    return undefined;
  }, directory);
  await signInOwnEnvironment(botComputer().runtime);
  useAuthStore.setState({
    shareableTeams: [{ teamId: "team-1", slug: "team-a", avatarUrl: null }],
  });
  recordNegotiatedHostMethods(BOT_HOST, ["environment.status"]);
}

beforeEach(startTriggersTest);

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  transport?.restore();
  transport = null;
  serviceRead = null;
  resetNegotiatedManifests();
  endTriggersTest();
});

describe("Trigger list remove and undo", () => {
  it("keeps one or two removed middle rows in their places and restores on Undo", async () => {
    const { server } = createRestorableServer([
      MAIN_ONLY,
      SECOND,
      THIRD,
      FOURTH,
    ]);
    const user = userEvent.setup();
    mountSection(server, BASE);

    await screen.findByText("Repo Three · Push");
    await user.click(screen.getByTestId("bot-trigger-remove-b3"));
    await screen.findByRole("button", { name: /^Undo: Linear, Repo Three/ });

    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand]",
      "Repo Two · Push [By hand]",
      "Repo Three · Push [Removed]",
      "Repo Four · Push [By hand]",
    ]);
    expect(
      screen.getByText("Repo Three · Push").className.includes("line-through"),
    ).toBe(true);

    await user.click(screen.getByTestId("bot-trigger-remove-b2"));
    await screen.findByRole("button", { name: /^Undo: Linear, Repo Two/ });

    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand]",
      "Repo Two · Push [Removed]",
      "Repo Three · Push [Removed]",
      "Repo Four · Push [By hand]",
    ]);

    await user.click(
      screen.getByRole("button", { name: /^Undo: Linear, Repo Two/ }),
    );
    await screen.findByTestId("bot-trigger-remove-b2");

    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand]",
      "Repo Two · Push [By hand]",
      "Repo Three · Push [Removed]",
      "Repo Four · Push [By hand]",
    ]);
    expect(
      screen.getByText("Repo Two · Push").className.includes("line-through"),
    ).toBe(false);
    expect(single(only(server, "bindings.restore")).write).toEqual({
      ...BOT,
      bindingId: "b2",
    });
  });

  it("keeps a trigger brought back with Undo in its old place while the list is still being read again", async () => {
    const { server } = createRestorableServer([MAIN_ONLY, SECOND, THIRD]);
    const user = userEvent.setup();
    const queryClient = mountSection(server, BASE);
    const inOrder = [
      "Repo One · Push [By hand]",
      "Repo Two · Push [By hand]",
      "Repo Three · Push [By hand]",
    ];

    await screen.findByText("Repo One · Push");
    await user.click(screen.getByTestId("bot-trigger-remove-b1"));
    const undo = await screen.findByRole("button", {
      name: /^Undo: Linear, Repo One/,
    });
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    const reread = deferred();
    server.state.listHold = reread.promise;
    const readsBefore = only(server, "bindings.list").length;

    await user.click(undo);
    await screen.findByTestId("bot-trigger-remove-b1");

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(readsBefore + 1);
    });
    expect(queryClient.isFetching()).toBe(1);
    expect(rowSummaries()).toEqual(inOrder);

    reread.resolve();
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(rowSummaries()).toEqual(inOrder);
  });

  it("keeps the triggers of a service together when one is added after Undo", async () => {
    const { server } = createRestorableServer([MAIN_ONLY, SECOND, GITHUB_ROW]);
    const user = userEvent.setup();
    const queryClient = mountSection(server, {
      ...BASE,
      services: [LINEAR, GITHUB],
    });

    await user.click(await screen.findByTestId("bot-trigger-remove-g1"));
    await user.click(
      await screen.findByRole("button", { name: /^Undo: GitHub/ }),
    );
    await screen.findByTestId("bot-trigger-remove-g1");
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    server.state.bindings = [...server.state.bindings, THIRD];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await screen.findByText("Repo Three · Push");
    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand]",
      "Repo Two · Push [By hand]",
      "Repo Three · Push [By hand]",
      "Repo One · Push [By hand]",
    ]);
  });

  it("shows Couldn't save on that row and leaves it active when Remove is refused", async () => {
    const { server, controls } = createRestorableServer([MAIN_ONLY, SECOND]);
    controls.removeFailure = { kind: "forbidden" };
    const user = userEvent.setup();
    mountSection(server, BASE);

    await screen.findByText("Repo Two · Push");
    await user.click(screen.getByTestId("bot-trigger-remove-b2"));

    const items = within(
      screen.getByRole("list", { name: "Event triggers" }),
    ).getAllByRole("listitem");
    expect((await within(items[1]).findByRole("alert")).textContent).toBe(
      "Couldn't save",
    );
    expect(within(items[0]).queryByRole("alert")).toBeNull();
    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand]",
      "Repo Two · Push [By hand]",
    ]);
    expect(screen.queryByRole("button", { name: /^Undo:/ })).toBeNull();
  });

  it("shows Couldn't save and keeps the row removed when Undo is refused", async () => {
    const { server, controls } = createRestorableServer([MAIN_ONLY, SECOND]);
    controls.restoreFailure = { kind: "forbidden" };
    const user = userEvent.setup();
    mountSection(server, BASE);

    await screen.findByText("Repo One · Push");
    await user.click(screen.getByTestId("bot-trigger-remove-b1"));
    const undo = await screen.findByRole("button", {
      name: /^Undo: Linear, Repo One/,
    });

    await user.click(undo);

    const items = within(
      screen.getByRole("list", { name: "Event triggers" }),
    ).getAllByRole("listitem");
    expect((await within(items[0]).findByRole("alert")).textContent).toBe(
      "Couldn't save",
    );
    expect(rowSummaries()).toEqual([
      "Repo One · Push [Removed]",
      "Repo Two · Push [By hand]",
    ]);
    expect(
      screen.getByRole("button", { name: /^Undo: Linear, Repo One/ }),
    ).toBeTruthy();
  });

  it("drops a removed row without Undo when restorable is missing, and hands its focus to Add by hand", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND, THIRD],
      options: OPTIONS,
    });
    const user = userEvent.setup();
    mountSection(server, BASE);

    await screen.findByText("Repo Two · Push");
    screen.getByTestId("bot-trigger-remove-b2").focus();
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(rowSummaries()).toEqual([
        "Repo One · Push [By hand]",
        "Repo Three · Push [By hand]",
      ]);
    });
    expect(screen.queryByRole("button", { name: /^Undo:/ })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add by hand" }),
    );
  });

  it("keeps the button enabled, busy and focused with dots while pending, sends one press, and hands focus from Remove to Undo", async () => {
    const removeGate = deferred();
    const { server, controls } = createRestorableServer([MAIN_ONLY]);
    controls.removeHold = removeGate.promise;
    const user = userEvent.setup();
    mountSection(server, BASE);

    const removeButton = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Remove Linear, Repo One · Push, Branch: main",
    });
    removeButton.focus();
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(removeButton.getAttribute("aria-busy")).toBe("true");
    });
    const row = within(
      screen.getByRole("list", { name: "Event triggers" }),
    ).getByRole("listitem");
    expect(row.textContent).toContain("⠋");
    expect(removeButton.disabled).toBe(false);
    expect(document.activeElement).toBe(removeButton);

    await user.click(removeButton);
    expect(only(server, "bindings.remove")).toHaveLength(1);

    removeGate.resolve();
    const undoButton = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Undo: Linear, Repo One · Push, Branch: main",
    });
    expect(document.activeElement).toBe(undoButton);
  });

  it("hands focus from Undo back to Remove", async () => {
    const restoreGate = deferred();
    const { server, controls } = createRestorableServer([MAIN_ONLY]);
    controls.restoreHold = restoreGate.promise;
    const user = userEvent.setup();
    mountSection(server, BASE);

    const removeButton = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Remove Linear, Repo One · Push, Branch: main",
    });
    removeButton.focus();
    await user.keyboard("{Enter}");

    const undoButton = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Undo: Linear, Repo One · Push, Branch: main",
    });
    expect(document.activeElement).toBe(undoButton);

    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(undoButton.getAttribute("aria-busy")).toBe("true");
    });
    expect(undoButton.disabled).toBe(false);
    expect(document.activeElement).toBe(undoButton);

    await user.click(undoButton);
    expect(only(server, "bindings.restore")).toHaveLength(1);

    restoreGate.resolve();
    const restoredRemove = await screen.findByRole<HTMLButtonElement>(
      "button",
      {
        name: "Remove Linear, Repo One · Push, Branch: main",
      },
    );
    expect(document.activeElement).toBe(restoredRemove);
  });
});

describe("Trigger list mentions and author names", () => {
  it("sends bindings.update keeping only the mentions when removing a mixed binding", async () => {
    const mixed = stored({
      id: "b1",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [
        { kind: "push", parameters: { branch: "main" } },
        { kind: "mention", parameters: {} },
      ],
    });
    const server = createServer({ bindings: [mixed] });
    const user = userEvent.setup();
    mountSection(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
    });

    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")).toHaveLength(0);
    expect(single(only(server, "bindings.update")).binding.triggers).toEqual([
      { kind: "mention", parameters: {} },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("list", { name: "Event triggers" })).toBeNull();
    });
    expect(screen.queryByRole("button", { name: /^Undo:/ })).toBeNull();
  });

  it("disables Remove and sends nothing when a mention binding carries an unknown event kind", async () => {
    const unknown = stored({
      id: "b1",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [
        { kind: "push", parameters: { branch: "main" } },
        { kind: "future_mention_kind", parameters: {} },
      ],
    });
    const server = createServer({ bindings: [unknown] });
    mountSection(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
    });

    const removeButton = await screen.findByTestId("bot-trigger-remove-b1");
    expect(controlDisabled(removeButton)).toBe(true);
    fireEvent.click(removeButton);

    expect(only(server, "bindings.remove")).toHaveLength(0);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("shows only By hand and omits an email address when the author's stored name is an address", async () => {
    const byEmail: ConnectorBindingDetails = {
      ...MAIN_ONLY,
      createdByUserId: "user-email",
      origin: "manual",
    };
    const byTeammate: ConnectorBindingDetails = {
      ...SECOND,
      createdByUserId: "user-priya",
      origin: "chat",
    };
    const server = createServer({
      bindings: [byEmail, byTeammate],
      options: OPTIONS,
    });
    mountSection(server, BASE);

    await screen.findByText("Repo Two · Push");

    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand]",
      "Repo Two · Push [From chat · Priya Shah]",
    ]);
    expect(document.body.textContent).not.toContain("someone@example.com");
  });

  it("names a team's member on a task whose people list has the team and no members", async () => {
    const madeBy = (
      row: ConnectorBindingDetails,
      createdByUserId: string,
      origin: "manual" | "chat",
    ): ConnectorBindingDetails => ({ ...row, createdByUserId, origin });
    const server = createServer({
      bindings: [
        madeBy(MAIN_ONLY, "user-sam", "manual"),
        madeBy(SECOND, "user-sam", "chat"),
        madeBy(THIRD, "user-email", "manual"),
      ],
      options: OPTIONS,
    });
    mountSectionWith(server, BASE, TEAM_ONLY, (userId) => {
      const displayName = TEAM_MEMBERS.get(userId);
      return displayName === undefined
        ? null
        : { displayName, avatarUrl: null };
    });

    await screen.findByText("Repo Three · Push");

    expect(rowSummaries()).toEqual([
      "Repo One · Push [By hand · Sam Rivera]",
      "Repo Two · Push [From chat · Sam Rivera]",
      "Repo Three · Push [By hand]",
    ]);
    expect(document.body.textContent).not.toContain("someone@example.com");
  });
});

async function settledConnectorRead(queryClient: QueryClient): Promise<void> {
  await waitFor(() => {
    expect(
      transport?.requests.some(({ url }) =>
        url.pathname.endsWith("/connector-services"),
      ),
    ).toBe(true);
    expect(queryClient.isFetching()).toBe(0);
  });
}

describe("Trigger list access ended and layout", () => {
  it.each(["credential_revoked", "access_ended", "failed", null])(
    "keeps a saved PagerDuty trigger and offers recovery only after access ended (%s)",
    async (statusReason) => {
      const read = Promise.withResolvers<Response>();
      serviceRead = read.promise;
      await installEnvironmentRole("editor");
      const reconnected: ConnectorProviderId[] = [];
      const binding = pagerDutyRow("p1", "all", [
        { kind: "incident.triggered", parameters: {} },
      ]);
      const queryClient = mountSection(createServer({ bindings: [binding] }), {
        ...BASE,
        services: [
          {
            ...PAGERDUTY,
            connected: false,
            installKey: null,
            accountName: null,
          },
        ],
        onReconnect: (provider) => reconnected.push(provider),
      });

      function expectNoRecovery() {
        expect(rowSummaries()).toHaveLength(1);
        expect(screen.queryByText("PagerDuty access ended")).toBeNull();
        expect(screen.queryByText("PagerDuty isn't connected")).toBeNull();
        expect(
          screen.queryByRole("button", {
            name: /Connect PagerDuty|Reconnect PagerDuty/,
          }),
        ).toBeNull();
      }

      await waitFor(() =>
        expect(
          transport?.requests.some(({ url }) =>
            url.pathname.endsWith("/connector-services"),
          ),
        ).toBe(true),
      );
      expectNoRecovery();
      expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
      read.resolve(
        statusReason === "failed"
          ? jsonResponse(403, {})
          : disconnectedService("pagerduty", statusReason),
      );
      await settledConnectorRead(queryClient);
      if (statusReason === null || statusReason === "failed") {
        expectNoRecovery();
      } else {
        expect(screen.getByText("PagerDuty access ended")).toBeTruthy();
        fireEvent.click(
          await screen.findByRole("button", { name: "Reconnect PagerDuty" }),
        );
        expect(reconnected).toEqual(["pagerduty"]);
      }
    },
  );

  it("shows one access-ended line for two rows of the same non-Sentry service and calls Reconnect for the chosen service", async () => {
    await installEnvironmentRole("editor");
    const reconnected: ConnectorProviderId[] = [];
    const sentryDisconnected = {
      ...SENTRY,
      installKey: null,
      connected: false,
      descriptor: SENTRY_PROJECT_DESCRIPTOR,
    };
    const sentryBinding = sentryRow("project:123", [
      { kind: "issue.resolved", parameters: {} },
    ]);
    const server = createServer({
      bindings: [
        { ...MAIN_ONLY, scopeName: "acme/web" },
        SECOND,
        sentryBinding,
      ],
    });
    const user = userEvent.setup();
    mountSection(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED, sentryDisconnected],
      onReconnect: (provider) => {
        reconnected.push(provider);
      },
    });

    const reconnectLinear = await screen.findByRole("button", {
      name: "Reconnect Linear",
    });
    const reconnectSentry = screen.getByRole("button", {
      name: "Reconnect Sentry",
    });
    expect(screen.getAllByText("Linear access ended")).toHaveLength(1);
    expect(screen.getAllByText("Sentry access ended")).toHaveLength(1);

    const list = screen.getByRole("list", { name: "Event triggers" });
    expect(within(list).getByText("acme/web · Push")).toBeTruthy();
    expect(within(list).getByText("1 repository · Push")).toBeTruthy();
    expect(within(list).getByText("1 project · Issue resolved")).toBeTruthy();
    expect(within(list).queryByRole("switch")).toBeNull();
    expect(within(list).queryByRole("button", { name: /^Edit / })).toBeNull();

    await user.click(reconnectLinear);
    expect(reconnected).toEqual(["linear"]);
    await user.click(reconnectSentry);
    expect(reconnected).toEqual(["linear", "sentry"]);
  });

  it("offers Connect, and names no failure, after a person's own Disconnect", async () => {
    serviceRead = Promise.resolve(disconnectedService("gitlab", null));
    await installEnvironmentRole("editor");
    const reconnected: ConnectorProviderId[] = [];
    mountSection(createServer({ bindings: [GITLAB_ROW] }), {
      ...BASE,
      services: [GITLAB_OFF],
      onReconnect: (provider) => {
        reconnected.push(provider);
      },
    });

    expect(await screen.findByText("GitLab isn't connected")).toBeTruthy();
    expect(screen.queryByText("GitLab access ended")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(rowSummaries()).toHaveLength(1);

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Connect GitLab" }));
    expect(reconnected).toEqual(["gitlab"]);
  });

  it("offers Reconnect when the service ended the access", async () => {
    serviceRead = Promise.resolve(
      disconnectedService("gitlab", "credential_revoked"),
    );
    await installEnvironmentRole("editor");
    const queryClient = mountSection(createServer({ bindings: [GITLAB_ROW] }), {
      ...BASE,
      services: [GITLAB_OFF],
    });

    await screen.findByRole("button", { name: "Reconnect GitLab" });
    await settledConnectorRead(queryClient);

    expect(screen.getByRole("alert").textContent).toBe("GitLab access ended");
    expect(screen.queryByText("GitLab isn't connected")).toBeNull();
  });

  it("omits Reconnect when the viewer may not change the environment's connectors", async () => {
    await installEnvironmentRole("viewer");
    const server = createServer({ bindings: [MAIN_ONLY] });
    const queryClient = mountSection(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
    });

    await screen.findByText("Linear access ended");
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByRole("button", { name: /Reconnect/ })).toBeNull();
  });

  it("places the add buttons under the list at phone width and above it on a wide window", async () => {
    const originalMatchMedia = window.matchMedia;
    let isPhone = true;
    window.matchMedia = (query: string): MediaQueryList => {
      const base = originalMatchMedia.call(window, query);
      if (query !== "(max-width: 590px)") return base;
      return {
        ...base,
        matches: isPhone,
        media: query,
      };
    };
    try {
      const server = createServer({ bindings: [MAIN_ONLY] });
      mountSection(server, { ...BASE, onAsk: () => undefined });

      const phoneList = await screen.findByRole("list", {
        name: "Event triggers",
      });
      const phoneAsk = screen.getByRole("button", { name: "Ask in chat" });
      const phoneAdd = screen.getByRole("button", { name: "Add by hand" });
      expect(phoneList.compareDocumentPosition(phoneAsk)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(phoneList.compareDocumentPosition(phoneAdd)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );

      cleanup();
      isPhone = false;
      mountSection(server, { ...BASE, onAsk: () => undefined });

      const wideList = await screen.findByRole("list", {
        name: "Event triggers",
      });
      const wideAsk = screen.getByRole("button", { name: "Ask in chat" });
      expect(wideList.compareDocumentPosition(wideAsk)).toBe(
        Node.DOCUMENT_POSITION_PRECEDING,
      );
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("moves keyboard focus from Add by hand to Back, and from Back to Add by hand", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mountSection(server, BASE);

    await screen.findByRole("list", { name: "Event triggers" });
    screen.getByRole("button", { name: "Add by hand" }).focus();
    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back" }),
    );

    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add by hand" }),
    );
  });

  it("shows No triggers with a filled Ask in chat button when empty, and marks a gone rule and worker receiver", async () => {
    const emptyServer = createServer({ bindings: [] });
    mountSection(emptyServer, { ...BASE, onAsk: () => undefined });

    expect(
      await screen.findByRole("heading", { name: "No triggers" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Ask in chat" })
        .getAttribute("data-variant"),
    ).toBe("default");

    cleanup();

    const handle = __getOpenEpicRegistryForTests().acquire(BOT.taskId, () =>
      openStoreForTest({
        epicId: BOT.taskId,
        userId: null,
        factories: silentLaneFactories(),
        writeCommand: null,
      }),
    );
    handle.store.setState({
      chats: {
        allIds: ["worker-notes", BOT.botChatId],
        byId: {
          "worker-notes": chatProjection("worker-notes", {
            title: "Notes worker",
            hostId: BOT_HOST,
            userId: "user-1",
          }),
          [BOT.botChatId]: chatProjection(BOT.botChatId, {
            title: "The bot itself",
            hostId: BOT_HOST,
            userId: "user-1",
          }),
        },
      },
    });
    const ruleGoneBinding: ConnectorBindingDetails = {
      ...sentryRow("project:123", [
        { kind: "alert.triggered", parameters: { rules: ["id:99:Old rule"] } },
      ]),
      receiverChatId: "worker-notes",
    };
    const ownBinding: ConnectorBindingDetails = {
      ...sentryRow("project:123", [{ kind: "issue.resolved", parameters: {} }]),
      id: "own",
      receiverChatId: BOT.botChatId,
    };
    const sentryServer = createServer({
      bindings: [ruleGoneBinding, ownBinding],
      options: PROJECTS,
      intercept: answerRules(() =>
        Promise.resolve(rulesAnswer([{ key: "1", label: "Checkout spike" }])),
      ),
    });
    mountSection(sentryServer, { ...BASE, services: [SENTRY_FORM] });

    const list = await screen.findByRole("list", { name: "Event triggers" });
    expect(
      await within(list).findByText("Inbox · Alert triggered"),
    ).toBeTruthy();
    expect(within(list).getByText("Old rule")).toBeTruthy();
    expect(within(list).getByText("Notes worker")).toBeTruthy();
    expect(within(list).getByText("Inbox · Issue resolved")).toBeTruthy();
    expect(within(list).queryByText("The bot itself")).toBeNull();
    expect((await within(list).findByRole("alert")).textContent).toBe(
      "Rule no longer in Sentry",
    );
  });
});

describe("Trigger list place names", () => {
  it("asks whether a row's rule is still there only once the section is shown", async () => {
    const server = createServer({
      bindings: [
        sentryRow("project:123", [
          {
            kind: "alert.triggered",
            parameters: { rules: ["id:99:Old rule"] },
          },
        ]),
      ],
      options: PROJECTS,
      intercept: answerRules(() =>
        Promise.resolve(rulesAnswer([{ key: "1", label: "Checkout spike" }])),
      ),
    });
    const hidden = { ...BASE, services: [SENTRY_FORM], shown: false };
    const ruleReads = () =>
      only(server, "options.list").filter(
        ({ query }) => query.scopeKind === "alert",
      );
    const { queryClient, rerender } = renderTriggers(server, hidden);

    const list = await screen.findByRole("list", { name: "Event triggers" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(ruleReads()).toHaveLength(0);

    rerender({ ...hidden, shown: true });

    expect((await within(list).findByRole("alert")).textContent).toBe(
      "Rule no longer in Sentry",
    );
    expect(ruleReads()).toHaveLength(1);
  });

  it("names a rule stored by its id alone as Sentry does", async () => {
    const server = createServer({
      bindings: [
        sentryRow("project:123", [
          { kind: "alert.triggered", parameters: { rules: ["id:1"] } },
        ]),
      ],
      options: PROJECTS,
      intercept: answerRules(() =>
        Promise.resolve(rulesAnswer([{ key: "1", label: "Checkout spike" }])),
      ),
    });
    mountSection(server, { ...BASE, services: [SENTRY_FORM] });

    const list = await screen.findByRole("list", { name: "Event triggers" });
    expect(await within(list).findByText("Checkout spike")).toBeTruthy();
  });

  it("reads the later pages of places only for a trigger with no stored name", async () => {
    const named: ConnectorBindingDetails = {
      ...stored({
        id: "b8",
        provider: "linear",
        installKey: "L1",
        scopeKey: "repo:8",
        triggers: [{ kind: "push", parameters: { branch: "main" } }],
      }),
      scopeName: "acme/web",
    };
    const unnamed = stored({
      id: "b9",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:9",
      triggers: [{ kind: "push", parameters: { branch: "dev" } }],
    });
    const server = createServer({
      bindings: [named, unnamed],
      optionsCursor: "page-2",
      laterOptions: [{ key: "repo:9", label: "Repo Nine" }],
    });
    mountSection(server, BASE);

    expect(await screen.findByText("Repo Nine · Push")).toBeTruthy();
    expect(screen.getByText("acme/web · Push")).toBeTruthy();
    expect(
      only(server, "options.list").filter(
        ({ query }) => query.cursor !== undefined,
      ),
    ).toHaveLength(1);
  });

  const GONE_REPOSITORY: ConnectorBindingDetails = {
    ...GITHUB_ROW,
    scopeKey: "repo:9",
    scopeName: "acme/docs",
  };
  const GONE_PROJECT: ConnectorBindingDetails = {
    ...sentryRow("project:999", [{ kind: "issue.created", parameters: {} }]),
    scopeName: "Billing",
  };

  it("says that a repository isn't connected, and nothing about a Sentry project", async () => {
    const server = createServer({ bindings: [GONE_REPOSITORY, GONE_PROJECT] });
    const queryClient = mountSection(server, {
      ...BASE,
      services: [GITHUB, SENTRY_FORM],
    });

    await screen.findByText("acme/docs isn’t connected");
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(
      screen.getAllByRole("alert").map((line) => line.textContent),
    ).toEqual(["acme/docs isn’t connected"]);
    expect(screen.getByText("Billing · Issue created")).toBeTruthy();
  });

  it("reads the later pages for a named repository, and not for a named project", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [GONE_REPOSITORY, GONE_PROJECT],
      optionsCursor: "page-2",
      laterOptions: [{ key: "repo:3", label: "Repo Three" }],
      optionsHolds: [later.promise],
    });
    mountSection(server, { ...BASE, services: [GITHUB, SENTRY_FORM] });
    const laterReads = () =>
      only(server, "options.list")
        .filter(({ query }) => query.cursor !== undefined)
        .map(({ query }) => query.provider);
    await waitFor(() => {
      expect(laterReads()).toEqual(["github"]);
    });
    expect(screen.queryByText("acme/docs isn’t connected")).toBeNull();

    later.resolve();

    await screen.findByText("acme/docs isn’t connected");
    expect(laterReads()).toEqual(["github"]);
  });
});
