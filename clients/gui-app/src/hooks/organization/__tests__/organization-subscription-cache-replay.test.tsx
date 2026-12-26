import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { ownTaskLabel } from "@/__tests__/organization-label-fixtures";
import { useTaskOrganization } from "@/hooks/organization/organization-context";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * The organization subscription for a set of open tasks runs through the
 * real query hook here, so what it accepts is what TanStack hands it: on a
 * remount of a task set it has seen before, that is the cached answer of the
 * earlier mount, served before the mandatory refetch returns.
 */
const state = vi.hoisted(() => {
  const identity = { hostId: "host-1", userId: "user-1" };
  const hostView: { current: OrganizationView | null } = { current: null };
  const refreshes: string[][] = [];
  const client = {
    getActiveHostId: () => identity.hostId,
    getRequestContextUserId: () => identity.userId,
    onChange: () => () => undefined,
    requestWithSignal: (
      method: string,
      params: { readonly taskIds: readonly string[] },
    ): Promise<OrganizationView> => {
      if (method !== "organization.refresh")
        return Promise.reject(new Error(`unexpected request ${method}`));
      refreshes.push([...params.taskIds]);
      // A null host view is the host refusing the refresh.
      if (hostView.current === null)
        return Promise.reject(new Error("organization refresh unavailable"));
      const ids = new Set(params.taskIds);
      const view = structuredClone(hostView.current);
      return Promise.resolve({
        ...view,
        appearances: view.appearances.filter((row) => ids.has(row.taskId)),
      });
    },
  };
  return { client, identity, hostView, refreshes };
});

vi.mock("@/lib/host", () => ({
  useHostClient: () => state.client,
  useAuthService: () => ({
    revalidateCurrentContextAfterInvalidation: () => Promise.resolve(null),
  }),
}));

// The no-pool plan's answer: the surface client itself. These suites test the
// organization projection, not the serving tier.
vi.mock("@/hooks/host/use-pool-tier", () => ({
  usePoolTierHostClient: <T,>(client: T): T => client,
  useRoutedStreamClient: <T,>(
    _method: string,
    peerHostId: string | null,
    client: T,
  ) => ({ client, peerHostId }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: state.identity.hostId,
    requestContextUserId: state.identity.userId,
    canExecute: true,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
  useHostSupportsMethod: () => true,
}));

vi.mock("@/stores/auth/auth-store", () => {
  const snapshot = {
    status: "signed-in",
    contextMetadata: { userId: "user-1" },
  };
  return {
    authorizesCloudCapability: () => true,
    useAuthStore: Object.assign(
      <T,>(selector: (auth: typeof snapshot) => T): T => selector(snapshot),
      { getState: () => snapshot, subscribe: () => () => {} },
    ),
  };
});

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));

vi.mock("@/hooks/host/use-host-query", async (load) => {
  const actual = await load<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostMutation: () => ({
      mutateAsync: vi.fn(() =>
        Promise.resolve({
          commandId: "command-1",
          disposition: "durably-accepted",
        }),
      ),
    }),
  };
});

vi.mock("@/components/organization/organization-dialogs", () => ({
  OrganizationDialogHost: () => null,
}));

vi.mock("@/lib/epic-selectors", async (load) => {
  const actual = await load<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useRegisteredEpicLocalHome: () => false };
});

const APPEARANCES: OrganizationView["appearances"] = [
  { taskId: "task-a", version: "0", color: null, icon: null },
  { taskId: "task-b", version: "0", color: null, icon: null },
];

function viewWithTaskLabels(names: readonly string[]): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: APPEARANCES,
    taskLabels: {
      "task-a": {
        labels: names.map((name) => ownTaskLabel(name, "#8ab4f8")),
        removed: [],
      },
    },
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
}

/** Shows task-a's labels, and keeps every answer it has drawn. */
function TaskLabelsProbe(props: { readonly drawn: string[] }) {
  const organization = useTaskOrganization("task-a", undefined);
  const names =
    organization === undefined
      ? "hidden"
      : organization.labels.map((label) => label.name).join(",") || "none";
  const { drawn } = props;
  useEffect(() => {
    drawn.push(names);
  }, [drawn, names]);
  return <output data-testid="task-a-labels">{names}</output>;
}

function refreshesFor(taskIds: readonly string[]): number {
  return state.refreshes.filter(
    (ids) =>
      ids.length === taskIds.length && ids.every((id, i) => id === taskIds[i]),
  ).length;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  state.hostView.current = viewWithTaskLabels(["Tracy"]);
  state.refreshes.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("organization subscription remount", () => {
  it.each([
    { refetch: "succeeds", hostAnswers: true },
    // A failed refetch counts as fetched after mount while the cached answer
    // stays in `data`; it must be rejected the same way.
    { refetch: "fails", hostAnswers: false },
  ])(
    "never draws an earlier mount's cached view over the host's current one when the remount refetch $refetch",
    async ({ hostAnswers }) => {
      useEpicCanvasStore.getState().openEpicTab("task-a", "task-a");
      const drawn: string[] = [];
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>
            <TaskLabelsProbe drawn={drawn} />
          </OrganizationProvider>
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(screen.getByTestId("task-a-labels").textContent).toBe("Tracy"),
      );

      // The label is removed on the host. Opening another task changes the
      // subscribed set, so the new set's refresh carries the current view.
      state.hostView.current = viewWithTaskLabels([]);
      let tabB = "";
      act(() => {
        tabB = useEpicCanvasStore.getState().openEpicTab("task-b", "task-b");
      });
      await waitFor(() =>
        expect(screen.getByTestId("task-a-labels").textContent).toBe("none"),
      );

      // Closing it again remounts the subscription for the first set, whose
      // earlier answer still held the label.
      drawn.length = 0;
      const refreshesBefore = refreshesFor(["task-a"]);
      if (!hostAnswers) state.hostView.current = null;
      const refetchSettled = new Promise<void>((resolve) => {
        const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
          if (
            event.type === "updated" &&
            (event.action.type === "success" ||
              event.action.type === "error") &&
            event.query.queryHash.includes("organization.refresh")
          ) {
            unsubscribe();
            resolve();
          }
        });
      });
      act(() => useEpicCanvasStore.getState().closeTab(tabB));
      await act(async () => {
        await refetchSettled;
        // The settled result reaches the observers on TanStack's zero-delay
        // notify tick, queued as it settled and so ahead of this one.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(refreshesFor(["task-a"])).toBe(refreshesBefore + 1);
      expect(screen.getByTestId("task-a-labels").textContent).toBe("none");
      expect(drawn).not.toContain("Tracy");
    },
  );
});
