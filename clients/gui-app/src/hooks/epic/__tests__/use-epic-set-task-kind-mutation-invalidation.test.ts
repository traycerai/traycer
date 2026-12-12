import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import {
  invalidateTaskListsAfterKindChange,
  useEpicSetTaskKind,
} from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { landFactory } from "@/components/task-bots/factory-landing";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  heldRead,
  recordPublications,
} from "@/lib/test-support/held-query-reads";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const dispatch = vi.hoisted(() => ({
  viewerId: "user-kind",
  requestStarted: null as (() => void) | null,
  release: null as (() => void) | null,
  request: vi.fn(),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostBinding: () => null,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostBinding: () => null,
  getHostBindingSnapshot: () => null,
}));
vi.mock("@/lib/host/binding-host-client", () => ({
  resolveNamedHostClient: () => ({
    getRequestContextUserId: () => dispatch.viewerId,
    request: dispatch.request,
  }),
}));

const USER_A = "user-kind";
const USER_B = "user-b";
const HOST_A = "host-a";
const HOST_B = "host-b";
const TASK_ID = "task-kind";
const PROFILE_A = { userId: USER_A, userName: "A", email: "a@example.com" };
const CONTEXT_A = { userId: USER_A, username: "A" };

interface TaskKeys {
  readonly listA: readonly unknown[];
  readonly listAOtherHost: readonly unknown[];
  readonly listB: readonly unknown[];
  readonly batchA: readonly unknown[];
  readonly openReadA: readonly unknown[];
  readonly batchB: readonly unknown[];
  readonly otherTaskA: readonly unknown[];
}

function keysForTask(taskId: string): TaskKeys {
  return {
    listA: cloudEpicTasksQueryKey(HOST_A, USER_A, LIST_CLOUD_TASKS_REQUEST),
    listAOtherHost: cloudEpicTasksQueryKey(
      HOST_B,
      USER_A,
      LIST_CLOUD_TASKS_REQUEST,
    ),
    listB: cloudEpicTasksQueryKey(HOST_A, USER_B, LIST_CLOUD_TASKS_REQUEST),
    batchA: hostQueryKeys.epicTaskContexts(HOST_A, USER_A, [taskId]),
    openReadA: openTaskContextReadKey(HOST_B, USER_A, taskId),
    batchB: hostQueryKeys.epicTaskContexts(HOST_A, USER_B, [taskId]),
    otherTaskA: hostQueryKeys.epicTaskContexts(HOST_A, USER_A, ["task-other"]),
  };
}

function seedKeys(client: QueryClient, keys: TaskKeys): void {
  for (const key of Object.values(keys)) client.setQueryData(key, {});
}

function expectOnlyViewerAInvalidated(
  client: QueryClient,
  keys: TaskKeys,
): void {
  for (const key of [
    keys.listA,
    keys.listAOtherHost,
    keys.batchA,
    keys.openReadA,
  ]) {
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  }
  for (const key of [keys.listB, keys.batchB, keys.otherTaskA]) {
    expect(client.getQueryState(key)?.isInvalidated).not.toBe(true);
  }
}

/** Completion signal for either account's first matching list invalidation. */
function whenEitherViewerListIsInvalidated(
  client: QueryClient,
  listA: readonly unknown[],
  listB: readonly unknown[],
): Promise<void> {
  const completed = Promise.withResolvers<void>();
  const ready = (): boolean =>
    client.getQueryState(listA)?.isInvalidated === true ||
    client.getQueryState(listB)?.isInvalidated === true;
  if (ready()) {
    completed.resolve();
    return completed.promise;
  }
  let unsubscribe: () => void = () => undefined;
  unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || !ready()) return;
    unsubscribe();
    completed.resolve();
  });
  return completed.promise;
}

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("a kind change while a task's first read is out", () => {
  beforeEach(() => {
    queryClient.clear();
    dispatch.viewerId = USER_A;
    dispatch.requestStarted = null;
    dispatch.release = null;
    dispatch.request.mockReset();
    dispatch.request.mockImplementation(
      () =>
        new Promise((resolve) => {
          dispatch.requestStarted?.();
          dispatch.release = () => resolve({});
        }),
    );
    useAuthStore.getState().setSignedIn(PROFILE_A, CONTEXT_A, []);
  });

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
    queryClient.clear();
    dispatch.requestStarted = null;
    dispatch.release = null;
  });

  it("replaces the task context read on every host of the account with the new request", async () => {
    const recorder = recordPublications(queryClient);
    const keys = {
      hostA: openTaskContextReadKey(HOST_A, USER_A, TASK_ID),
      hostB: openTaskContextReadKey(HOST_B, USER_A, TASK_ID),
      otherTask: openTaskContextReadKey(HOST_A, USER_A, "task-other"),
      otherAccount: openTaskContextReadKey(HOST_A, USER_B, TASK_ID),
    };
    const reads = {
      hostA: heldRead<GetTaskContextsResponse>(queryClient, keys.hostA),
      hostB: heldRead<GetTaskContextsResponse>(queryClient, keys.hostB),
      otherTask: heldRead<GetTaskContextsResponse>(queryClient, keys.otherTask),
      otherAccount: heldRead<GetTaskContextsResponse>(
        queryClient,
        keys.otherAccount,
      ),
    };
    await Promise.all(Object.values(reads).map((read) => read.sent(1)));

    invalidateTaskListsAfterKindChange(queryClient, TASK_ID, USER_A);
    await reads.hostA.sent(2);
    await reads.hostB.sent(2);
    expect(reads.otherTask.asked).toHaveLength(1);
    expect(reads.otherAccount.asked).toHaveLength(1);

    reads.hostA.asked[0]?.({
      tasks: { before: { status: "confirmed-absent" } },
    });
    reads.hostB.asked[0]?.({
      tasks: { before: { status: "confirmed-absent" } },
    });
    reads.hostA.asked[1]?.({
      tasks: { after: { status: "confirmed-absent" } },
    });
    reads.hostB.asked[1]?.({
      tasks: { after: { status: "confirmed-absent" } },
    });
    reads.otherTask.asked[0]?.({
      tasks: { other: { status: "confirmed-absent" } },
    });
    reads.otherAccount.asked[0]?.({
      tasks: { account: { status: "confirmed-absent" } },
    });
    await recorder.published(keys.otherTask, 1);
    await recorder.published(keys.otherAccount, 1);
    await recorder.published(keys.hostA, 1);
    await recorder.published(keys.hostB, 1);
    recorder.unsubscribe();

    const named = (key: readonly unknown[]): string[] =>
      recorder
        .dataFor<GetTaskContextsResponse>(key)
        .map((answer) => Object.keys(answer.tasks).join(","));
    expect(named(keys.hostA)).toEqual(["after"]);
    expect(named(keys.hostB)).toEqual(["after"]);
    expect(named(keys.otherTask)).toEqual(["other"]);
    expect(named(keys.otherAccount)).toEqual(["account"]);
    for (const read of Object.values(reads)) read.stop();
  });

  it("keeps a held setTaskKind success scoped to its dispatch viewer after A switches to B", async () => {
    const keys = keysForTask(TASK_ID);
    seedKeys(queryClient, keys);
    const requestStarted = Promise.withResolvers<void>();
    dispatch.requestStarted = () => requestStarted.resolve();
    const { result } = renderHook(() => useEpicSetTaskKind(), { wrapper });

    await act(async () => {
      const mutation = result.current.mutateAsync({
        hostId: HOST_A,
        epicId: TASK_ID,
        kind: "factory",
        appearance: null,
      });
      await requestStarted.promise;

      dispatch.viewerId = USER_B;
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: USER_B, userName: "B", email: "b@example.com" },
          { userId: USER_B, username: "B" },
          [],
        );
      dispatch.release?.();
      await mutation;
    });

    expectOnlyViewerAInvalidated(queryClient, keys);
  });

  it("keeps a held factory landing success scoped to its dispatch viewer after A switches to B", async () => {
    const keys = keysForTask("factory-landed");
    seedKeys(queryClient, keys);
    const requestStarted = Promise.withResolvers<void>();
    dispatch.requestStarted = () => requestStarted.resolve();
    const invalidated = whenEitherViewerListIsInvalidated(
      queryClient,
      keys.listA,
      keys.listB,
    );

    landFactory({ hostId: HOST_A, epicId: "factory-landed", badgeColor: null });
    await requestStarted.promise;

    dispatch.viewerId = USER_B;
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_B, userName: "B", email: "b@example.com" },
        { userId: USER_B, username: "B" },
        [],
      );
    dispatch.release?.();
    await invalidated;

    expectOnlyViewerAInvalidated(queryClient, keys);
  });

  it("does not invalidate a task read when nobody is signed in", async () => {
    useAuthStore.getState().setSignedOut();
    const read = heldRead<GetTaskContextsResponse>(
      queryClient,
      openTaskContextReadKey(HOST_A, USER_A, TASK_ID),
    );
    await read.sent(1);

    invalidateTaskListsAfterKindChange(queryClient, TASK_ID, null);

    expect(queryClient.isFetching()).toBe(1);
    expect(read.asked).toHaveLength(1);
    read.stop();
  });
});
