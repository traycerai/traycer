import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  taskMoveSchema,
  taskMoveStatusSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import type { TaskMove } from "@traycer/protocol/environment/environment-operations";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import type {
  ScopedTaskCall,
  ScopedTaskExchange,
} from "@traycer-clients/shared/host-client/scoped-task";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamPageSignedIn,
  TEAM_TEST_VIEWER,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { EnvironmentMoveReview } from "../environment-move-review";

const fixture = taskMoveSchema.parse(JSON.parse(scopedBytes.move));
const receipt = taskMoveStatusSchema.parse(JSON.parse(scopedBytes.adoption));
const receiver = { ...fixture.receiver, registrationGen: 1 };
const target = {
  taskId: fixture.home.taskId,
  taskTitle: "Rotate the payments key",
  environmentId: receiver.environmentId,
  teamName: "Acme",
};
const header = "scoped.epic.list@1.0, scoped.epic.move@1.0";
const taskRow = {
  home: fixture.home,
  owner: fixture.source.owner,
  name: "Production",
  title: target.taskTitle,
  origin: "environment",
  chatId: null,
  botId: null,
  snippet: null,
  pinned: false,
  activityAtMs: 1,
};
const previewPath = "/api/tasks/move/scoped/preview";

afterEach(() => {
  cleanup();
  useTaskMoveDialogStore.getState().reset();
  resetTeamPageHarness();
  vi.restoreAllMocks();
});

function directory(): DirectoryPage {
  return {
    nextCursor: null,
    owners: [
      {
        owner: fixture.source.owner,
        directoryRevision: fixture.source.directoryRevision,
        total: 3,
        seatId: "seat",
        capabilities: [],
      },
    ],
    authorized: [
      {
        ...fixture.source,
        name: "Production",
        role: "editor",
        audience: "chosen",
        isDefault: false,
        orderKey: "1",
        capabilities: ["read", "moveTaskOut"],
      },
      {
        ...fixture.operation.target,
        name: "Default",
        role: "editor",
        audience: "everyone",
        isDefault: true,
        orderKey: "2",
        capabilities: ["read", "moveTaskIn", "useComputer"],
      },
      {
        ...fixture.source,
        environmentId: "env_00000000000000000000000003",
        name: "Staging",
        role: "viewer",
        audience: "chosen",
        isDefault: false,
        orderKey: "3",
        capabilities: ["read"],
      },
    ],
  };
}

async function mount(
  page: DirectoryPage,
  server: (call: ScopedTaskCall | null) => unknown,
) {
  const harness = mountSignedInTeamPage(poolSource("editor"), {});
  await teamPageSignedIn();
  const cloud = harness.auth.environmentCloud();
  const owner = page.authorized.find(
    (row) => row.environmentId === target.environmentId,
  )?.owner;
  const personal = owner?.kind === "personal";
  const reviewTarget = personal
    ? {
        ...target,
        teamName: "Personal",
        personalDestinationId: target.environmentId,
      }
    : target;
  const placements = vi.fn(() => [
    personal ? { ...receiver, owner, mode: "personal" as const } : receiver,
  ]);
  vi.spyOn(harness.auth, "environmentCloud").mockReturnValue({
    ...cloud,
    transport: (request) => {
      const url = new URL(request.url);
      if (
        url.pathname === "/api/v3/hosts" &&
        !url.searchParams.get("include")?.split(",").includes("owner")
      )
        return Promise.resolve({
          status: 200,
          text: JSON.stringify({ hosts: [] }),
        });
      const data =
        url.pathname === "/api/v3/hosts/placements" &&
        url.searchParams.get("environmentId") === target.environmentId
          ? { bindings: placements() }
          : {
              hosts: [
                {
                  ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
                  hostId: receiver.hostId,
                  displayName: "Acme build server",
                },
              ],
            };
      return Promise.resolve({ status: 200, text: JSON.stringify(data) });
    },
  });
  const scopedTask: ScopedTaskExchange = (_token, call) =>
    Promise.resolve(server(call));
  Object.assign(harness.runnerHost, { scopedTask });
  useAuthStore.setState({
    contextMetadata: {
      userId: TEAM_TEST_VIEWER,
      username: "Meera",
      directory: page,
      scopedMethods: new Map([
        ["scoped.host.directory", { major: 1, minor: 0 }],
      ]),
    },
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  const key = taskMoveQueryKeys.move(TEAM_TEST_VIEWER, target.taskId);
  // Retain the inactive legacy read through the async status exchange.
  harness.queryClient.setQueryDefaults(key, { gcTime: Infinity });
  harness.queryClient.setQueryData(key, {
    kind: "move",
    move: null,
    startsAllowed: true,
  });
  useTaskMoveDialogStore.getState().openOverview(reviewTarget);
  const opened = Promise.withResolvers<void>();
  render(
    <harness.Wrapper>
      <EnvironmentMoveReview
        sourceId={fixture.source.environmentId}
        target={reviewTarget}
        title={target.taskTitle}
        openTask={() => opened.resolve()}
        onClose={() =>
          useTaskMoveDialogStore.getState().closeOverview(reviewTarget)
        }
      />
    </harness.Wrapper>,
  );
  return {
    placements,
    opened: opened.promise,
    queryClient: harness.queryClient,
    key,
  };
}

function response(
  call: Extract<ScopedTaskCall, { path: typeof previewPath }>,
): TaskMove {
  return {
    ...fixture,
    ...call.payload,
    payerId: "team",
    previousAudienceSize: 5,
    gainedReaders: ["Ravi"],
    lostReaders: [],
    pausedChannels: ["#releases"],
    bots: [{ chatId: "bot", name: "Release checklist bot" }],
    channels: [{ chatId: "bot", provider: "Slack", label: "#releases" }],
    excludedSandboxes: ["sandbox"],
  };
}

it("follows the source cursor, confirms the displayed preview once and recovers a lost reply by status before refreshing the task", async () => {
  const sent: ScopedTaskCall[] = [];
  const previews: TaskMove[] = [];
  const { opened, queryClient, key } = await mount(directory(), (call) => {
    if (!call) return header;
    if (call.method === "scoped.work.createTarget")
      throw new Error("Unexpected quote");
    sent.push(call);
    switch (call.path) {
      case "/api/tasks/scoped/list":
        return call.payload.cursor === null
          ? { rows: [], count: 1, facets: {}, nextCursor: "opaque+/" }
          : { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
      case previewPath:
        previews.push(response(call));
        return previews[0];
      case "/api/tasks/move/scoped/confirm":
        throw new Error("Lost reply");
      case "/api/tasks/move/scoped/status":
        return {
          ...receipt,
          ...call.payload,
          state: "ready",
          receiver,
          chats: [{ chatId: "chat", adopted: true, epoch: "1" }],
        };
      default:
        throw new Error("Unexpected request");
    }
  });
  await screen.findByText("Release checklist bot pauses.");
  expect(
    screen.getByText(/It stops listening in Slack #releases/),
  ).toBeTruthy();
  expect(
    screen.getByText("This task’s sandboxes stay in Production."),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /Ravi gains access. All 5 people in Production keep access./,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /Staging/ })).toBeNull();
  const submit = screen.getByRole("button", { name: "Move to Default" });
  act(() => {
    fireEvent.click(submit);
    fireEvent.click(submit);
  });
  await opened;
  expect(sent.map((call) => call.path)).toEqual([
    "/api/tasks/scoped/list",
    "/api/tasks/scoped/list",
    previewPath,
    "/api/tasks/move/scoped/confirm",
    "/api/tasks/move/scoped/status",
  ]);
  expect(sent[1].payload).toEqual({
    cursor: "opaque+/",
    environmentId: fixture.source.environmentId,
    limit: 100,
  });
  const shown = previews[0];
  expect(shown.operation.actor).toEqual({
    personId: TEAM_TEST_VIEWER,
    seatId: "seat",
    actingAs: null,
  });
  expect(sent[3].payload).toEqual(shown);
  expect(sent[4].payload).toEqual({
    operationId: shown.operation.operationId,
    moveId: shown.moveId,
  });
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  expect(useTaskMoveDialogStore.getState().started).toMatchObject({
    moveId: shown.moveId,
    viewerId: TEAM_TEST_VIEWER,
  });
});

it.each(["source", "destination", "computer", "partial"] as const)(
  "refuses a named move without %s authority even for an Editor",
  async (missing) => {
    const page = directory();
    if (missing === "partial") page.nextCursor = "continuation";
    else if (missing === "source") page.authorized[0].capabilities = ["read"];
    else
      page.authorized[1].capabilities = [
        "read",
        missing === "destination" ? "useComputer" : "moveTaskIn",
      ];
    const server = vi.fn();
    const { placements } = await mount(page, server);
    expect(screen.getByRole("dialog").textContent).toContain(
      missing === "partial" ? "couldn't be checked" : "can't be moved",
    );
    expect(placements).not.toHaveBeenCalled();
    expect(server).not.toHaveBeenCalled();
  },
);

it("never sends a preview when only list is negotiated on the task server", async () => {
  const sent: ScopedTaskCall[] = [];
  await mount(directory(), (call) => {
    if (!call) return "scoped.epic.list@1.0";
    sent.push(call);
    return { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
  });
  await screen.findByText(/couldn't be checked/);
  expect(sent.map((call) => call.path)).toEqual(["/api/tasks/scoped/list"]);
  expect(
    screen
      .getByRole("button", { name: "Move to Default" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

it("does not confirm after the receiving computer registered again", async () => {
  const sent: ScopedTaskCall[] = [];
  const { placements } = await mount(directory(), (call) => {
    if (!call) return header;
    sent.push(call);
    if (call.method === "scoped.epic.move" && call.path === previewPath)
      return response(call);
    return { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
  });
  await screen.findByText("Release checklist bot pauses.");
  placements.mockReturnValue([{ ...receiver, registrationGen: 2 }]);
  fireEvent.click(screen.getByRole("button", { name: "Move to Default" }));
  await screen.findByText(/couldn't be checked/);
  expect(sent.map((call) => call.path)).toEqual([
    "/api/tasks/scoped/list",
    previewPath,
  ]);
});

it("keeps the task in place when status names a different receiving computer", async () => {
  const sent: ScopedTaskCall[] = [];
  const { key, queryClient } = await mount(directory(), (call) => {
    if (!call) return header;
    sent.push(call);
    if (call.method === "scoped.epic.list")
      return { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
    if (call.method !== "scoped.epic.move")
      throw new Error("Unexpected request");
    if (call.path === previewPath) return response(call);
    if (call.path === "/api/tasks/move/scoped/confirm")
      return {
        operationId: call.payload.operation.operationId,
        moveId: call.payload.moveId,
        state: "frozen",
      };
    return {
      ...receipt,
      ...call.payload,
      state: "ready",
      receiver: { ...receiver, hostId: "other" },
      chats: [{ chatId: "chat", adopted: true, epoch: "1" }],
    };
  });
  await screen.findByText("Release checklist bot pauses.");
  fireEvent.click(screen.getByRole("button", { name: "Move to Default" }));
  await screen.findByText(/couldn't be checked/);
  expect(sent.at(-1)?.path).toBe("/api/tasks/move/scoped/status");
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  expect(useTaskMoveDialogStore.getState().started).toBeNull();
});

it("drops a displayed preview as soon as the source loses Move authority", async () => {
  const sent: ScopedTaskCall[] = [];
  await mount(directory(), (call) => {
    if (!call) return header;
    sent.push(call);
    if (call.method === "scoped.epic.move" && call.path === previewPath)
      return response(call);
    return { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
  });
  await screen.findByText("Release checklist bot pauses.");
  const reduced = directory();
  reduced.authorized[0].capabilities = ["read"];
  act(() =>
    useAuthStore.setState((state) => ({
      contextMetadata: state.contextMetadata && {
        ...state.contextMetadata,
        directory: reduced,
      },
    })),
  );
  expect(screen.getByRole("dialog").textContent).toContain("can't be moved");
  expect(screen.queryByText(/Slack #releases/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Move to Default" })).toBeNull();
  expect(sent.map((call) => call.path)).toEqual([
    "/api/tasks/scoped/list",
    previewPath,
  ]);
});

it("refreshes a refused plan before confirming again and opens chats at rest after receiver retirement", async () => {
  const confirmed: TaskMove[] = [];
  const paths: string[] = [];
  const { opened, queryClient, key } = await mount(directory(), (call) => {
    if (!call) return header;
    if (call.method === "scoped.work.createTarget")
      throw new Error("Unexpected quote");
    paths.push(call.path);
    switch (call.path) {
      case "/api/tasks/scoped/list":
        return { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
      case previewPath:
        return {
          ...response(call),
          changedReaders: ["Ravi", "Mai"],
          lostReaders: ["Mai"],
          pausedBots: [],
          pausedChannels: [],
          channels: [],
          bots: [{ chatId: "chat", name: "Release checklist bot" }],
        };
      case "/api/tasks/move/scoped/confirm": {
        confirmed.push(call.payload);
        const ids = {
          operationId: call.payload.operation.operationId,
          moveId: call.payload.moveId,
        };
        return confirmed.length === 1
          ? { ...ids, state: "cancelled" }
          : {
              ...receipt,
              ...ids,
              state: "ready",
              receiver,
              chats: [{ chatId: "chat", adopted: false, epoch: "1" }],
            };
      }
      default:
        throw new Error("Unexpected status read");
    }
  });
  await screen.findByText(/Ravi gains access. Mai loses access./);
  expect(screen.getByText("Release checklist bot")).toBeTruthy();
  expect(confirmed).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Move to Default" }));
  await screen.findByText(
    "The move didn't start. Check it, then press Move again.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("Release checklist bot");
  fireEvent.click(screen.getByRole("button", { name: "Move to Default" }));
  await opened;
  const attempt = [
    "/api/tasks/scoped/list",
    previewPath,
    "/api/tasks/move/scoped/confirm",
  ];
  expect(paths).toEqual([...attempt, ...attempt]);
  expect(confirmed[1].operation.operationId).not.toBe(
    confirmed[0].operation.operationId,
  );
  expect(confirmed[1].moveId).not.toBe(confirmed[0].moveId);
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});

it("only writes on confirmation when the Admin reviews a move into their own Personal", async () => {
  const page = directory();
  const owner = { kind: "personal" as const, userId: TEAM_TEST_VIEWER };
  page.owners.push({
    owner,
    directoryRevision: fixture.operation.target.directoryRevision,
    seatId: null,
    total: 1,
    capabilities: [],
  });
  page.authorized[0].isDefault = true;
  page.authorized[0].name = "Default";
  page.authorized[1] = {
    ...page.authorized[1],
    owner,
    role: "owner",
    audience: "personal",
  };
  const sent: ScopedTaskCall[] = [];
  await mount(page, (call) => {
    if (!call) return header;
    sent.push(call);
    if (call.method === "scoped.epic.list")
      return { rows: [taskRow], count: 1, facets: {}, nextCursor: null };
    if (call.method !== "scoped.epic.move")
      throw new Error("Unexpected request");
    if (call.path === previewPath)
      return {
        ...response(call),
        transfer: "crossOwner",
        payerId: TEAM_TEST_VIEWER,
      };
    if (call.path !== "/api/tasks/move/scoped/confirm")
      throw new Error("Unexpected status read");
    return {
      state: "cancelled",
      operationId: call.payload.operation.operationId,
      moveId: call.payload.moveId,
    };
  });
  await screen.findByText("You pay.");
  expect(sent.map((call) => call.path)).toEqual([
    "/api/tasks/scoped/list",
    previewPath,
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Move to Default" }));
  await screen.findByText(/The move didn't start/);
  expect(sent.at(-1)).toMatchObject({
    path: "/api/tasks/move/scoped/confirm",
    payload: {
      operation: {
        actor: { personId: TEAM_TEST_VIEWER, seatId: null },
        target: { owner },
      },
    },
  });
});
