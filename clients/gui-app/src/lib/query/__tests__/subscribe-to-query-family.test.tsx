import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePersonHasTeamTask } from "@/hooks/epics/use-epic-owning-team";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { taskLight } from "@/lib/view-replica/__tests__/replica-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    shareableTeams: [],
  });
});

it("delivers a family change after another family query is built during render", async () => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "viewer" },
    shareableTeams: [],
  });
  const client = new QueryClient();
  const key = cloudEpicTasksQueryKey(
    "host",
    "user-1",
    LIST_CLOUD_TASKS_REQUEST,
  );
  const childKey = cloudEpicTasksQueryKey("host", "user-1", {
    ...LIST_CLOUD_TASKS_REQUEST,
    limit: LIST_CLOUD_TASKS_REQUEST.limit + 1,
  });
  client.setQueryData(key, { tasks: [], hasMore: false });
  const cache = client.getQueryCache();
  const subscribe = cache.subscribe.bind(cache);
  let suppress = false;
  vi.spyOn(cache, "subscribe").mockImplementation((listener) =>
    subscribe((event) => {
      if (!suppress) listener(event);
    }),
  );
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let showChild!: () => void;
  let renders = 0;
  let current = false;
  function NewQuery() {
    useQuery(
      queryOptions({
        queryKey: childKey,
        queryFn: () => Promise.resolve(null),
        enabled: false,
      }),
    );
    return null;
  }
  function Child() {
    const [show, setShow] = useState(false);
    showChild = () => setShow(true);
    return show ? <NewQuery /> : null;
  }
  function Parent() {
    renders++;
    current = usePersonHasTeamTask("team-1");
    return <Child />;
  }
  render(
    <QueryClientProvider client={client}>
      <Parent />
    </QueryClientProvider>,
  );
  expect(current).toBe(false);
  expect(renders).toBe(1);
  suppress = true;
  client.setQueryData(key, {
    tasks: [taskLight("epic-1", "team-1")],
    hasMore: false,
  });
  suppress = false;
  act(() => showChild());
  expect(errors.mock.calls.flat().join(" ")).not.toContain(
    "Cannot update a component",
  );
  expect(renders).toBe(1);
  await act(async () => {
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  expect(current).toBe(true);
  expect(renders).toBe(2);
});
