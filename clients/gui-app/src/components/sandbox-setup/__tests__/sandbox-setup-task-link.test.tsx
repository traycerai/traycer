import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  sandboxSetupOfferCards,
  sandboxSetupRepository,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SandboxSetupTaskLink } from "../sandbox-setup-task-link";

const state = vi.hoisted(() => ({
  effectiveHostId: "effective-host-before",
  clientHostLookups: [] as Array<string | null>,
  tasksById: new Map<
    string,
    { readonly epic: { readonly light: { readonly title: string } } }
  >(),
  opened: [] as Array<{
    readonly taskId: string;
    readonly currentPathname: string;
    readonly title: string | undefined;
    readonly source: string;
    readonly tracyOrigin: unknown;
  }>,
  received: [] as Array<{
    readonly clientHostId: string | null;
    readonly taskIds: readonly string[];
    readonly userId: string | null;
    readonly enabled: boolean;
  }>,
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: (
    client: unknown,
    taskIds: readonly string[],
    userId: string | null,
    options: { readonly enabled: boolean },
  ) => {
    const clientHostId =
      typeof client === "object" &&
      client !== null &&
      "hostId" in client &&
      typeof client.hostId === "string"
        ? client.hostId
        : null;
    state.received.push({
      clientHostId,
      taskIds,
      userId,
      enabled: options.enabled,
    });
    return { tasksById: state.tasksById };
  },
}));

vi.mock("@/lib/host/runtime", () => ({
  useOptionalHostClient: () => ({
    hostId: state.effectiveHostId,
    getActiveHostId: () => state.effectiveHostId,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    const resolvedHostId = hostId ?? state.effectiveHostId;
    state.clientHostLookups.push(resolvedHostId);
    return { hostId: resolvedHostId };
  },
}));

vi.mock("@/lib/commands/actions/open-epic-from-list", () => ({
  openEpicFromList: (
    _navigate: unknown,
    taskId: string,
    currentPathname: string,
    options: {
      readonly title: string | undefined;
      readonly source: string;
      readonly tracyOrigin: unknown;
    },
  ) => {
    state.opened.push({ taskId, currentPathname, ...options });
  },
}));

beforeEach(() => {
  state.effectiveHostId = "effective-host-before";
  state.clientHostLookups.length = 0;
  state.tasksById.clear();
  state.opened.length = 0;
  state.received.length = 0;
  useTaskLossRegister.setState({ byUserId: {} });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer-1", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer-1", username: "Viewer" },
      [],
    );
});

afterEach(() => {
  cleanup();
  useTaskLossRegister.setState({ byUserId: {} });
  useAuthStore.getState().setSignedOut();
});

function taskLinkTree() {
  return (
    <TestRouterProvider>
      <TabHostContext.Provider value="tab-fixed-host">
        <SandboxSetupTaskLink
          setupEpicIds={sandboxSetupOfferCards.linked.setupEpicIds}
          repository={sandboxSetupRepository}
        >
          <button type="button">Original offer</button>
        </SandboxSetupTaskLink>
      </TabHostContext.Provider>
    </TestRouterProvider>
  );
}

function renderTaskLink() {
  return render(taskLinkTree());
}

describe("SandboxSetupTaskLink", () => {
  it("opens the latest permitted setup task and uses its ListTaskLight title", async () => {
    const [olderId, latestId] = sandboxSetupOfferCards.linked.setupEpicIds;
    state.tasksById.set(olderId, {
      epic: { light: { title: "Older denied setup" } },
    });
    state.tasksById.set(latestId, {
      epic: { light: { title: "Latest setup" } },
    });
    recordTaskLoss(
      { hostId: "tab-fixed-host", userId: "viewer-1" },
      [olderId],
      "denied",
    );
    const { rerender } = renderTaskLink();
    const initialReadCount = state.received.length;
    act(() => {
      state.effectiveHostId = "effective-host-after";
      recordTaskLoss(
        { hostId: state.effectiveHostId, userId: "viewer-1" },
        [latestId],
        "gone",
      );
      rerender(taskLinkTree());
    });

    expect(
      await screen.findByRole("button", { name: "Open task" }),
    ).toBeTruthy();
    expect(state.received.length).toBeGreaterThan(initialReadCount);
    expect(
      state.received.every((read) => read.clientHostId === "tab-fixed-host"),
    ).toBe(true);
    expect(
      state.clientHostLookups.every((hostId) => hostId === "tab-fixed-host"),
    ).toBe(true);

    fireEvent.click(await screen.findByRole("button", { name: "Open task" }));

    expect(state.received).toContainEqual({
      clientHostId: "tab-fixed-host",
      taskIds: sandboxSetupOfferCards.linked.setupEpicIds,
      userId: "viewer-1",
      enabled: true,
    });
    expect(state.opened).toEqual([
      {
        taskId: latestId,
        currentPathname: "/",
        title: "Latest setup",
        source: "message_task_chip",
        tracyOrigin: null,
      },
    ]);
  });

  it("opens the newer task when both linked tasks are permitted", async () => {
    const [olderId, latestId] = sandboxSetupOfferCards.linked.setupEpicIds;
    state.tasksById.set(olderId, {
      epic: { light: { title: "Older setup" } },
    });
    state.tasksById.set(latestId, {
      epic: { light: { title: "Latest setup" } },
    });
    renderTaskLink();

    fireEvent.click(await screen.findByRole("button", { name: "Open task" }));

    expect(state.opened).toEqual([
      {
        taskId: latestId,
        currentPathname: "/",
        title: "Latest setup",
        source: "message_task_chip",
        tracyOrigin: null,
      },
    ]);
  });

  it("keeps the ordinary offer when no linked task is permitted", async () => {
    const [olderId, latestId] = sandboxSetupOfferCards.linked.setupEpicIds;
    state.tasksById.set(olderId, {
      epic: { light: { title: "Older setup" } },
    });
    state.tasksById.set(latestId, {
      epic: { light: { title: "Latest setup" } },
    });
    recordTaskLoss(
      { hostId: "tab-fixed-host", userId: "viewer-1" },
      [olderId, latestId],
      "gone",
    );
    renderTaskLink();

    expect(
      await screen.findByRole("button", { name: "Original offer" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open task" })).toBeNull();
    expect(state.opened).toEqual([]);
  });
});
