/**
 * A pool pin whose press's sign-in ended: whether it rolls back or stays
 * unknown, and who is told. Ending the sign-in leaves the page open to the
 * same account (its notice shows) or to another one (its notice is hidden).
 *
 * Real: the hook, `useHostMutation`'s request boundary, the write press and
 * its notice, the cache patches. Faked at their boundaries: the pool client
 * (each request held until the test answers it), the sign-in, sonner and the
 * unknown-outcome toast.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import {
  createEndablePressBinding,
  type EndablePressBinding,
} from "@/hooks/epic/__tests__/endable-press-binding";

interface HeldRequest {
  readonly resolve: (response: { readonly pinned: boolean }) => void;
  readonly reject: (error: Error) => void;
}

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastIndeterminateHostWrite: vi.fn(),
}));

const pool = vi.hoisted(() => {
  const state: { held: HeldRequest[] } = { held: [] };
  const client = {
    getActiveHostId: (): string => "pool",
    getRequestContextUserId: (): string => "user-a",
    getRequestContext: () => ({ credentials: "token-a" }),
    resolveHostById: () => null,
    request: (): Promise<{ readonly pinned: boolean }> =>
      new Promise((resolve, reject) => {
        state.held.push({ resolve, reject });
      }),
  };
  return { state, client };
});

const bound = vi.hoisted((): { auth: EndablePressBinding["auth"] | null } => ({
  auth: null,
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    dismiss: () => undefined,
    getToasts: () => [],
  },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => pool.client,
  useHostBinding: () => ({
    hostId: "pool",
    hostClient: { ...pool.client, createRequesterForHostId: () => pool.client },
    auth: bound.auth,
  }),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => pool.client,
  useHostBinding: () => ({
    hostId: "pool",
    hostClient: { ...pool.client, createRequesterForHostId: () => pool.client },
    auth: bound.auth,
  }),
}));
vi.mock("@/lib/owner-host-write-error-toast", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/owner-host-write-error-toast")
  >()),
  toastIndeterminateHostWrite: mocks.toastIndeterminateHostWrite,
}));

import { useEpicSetPinned } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";

const PIN_FAILED = "Couldn't update pinned task.";

const SCENARIOS = [
  {
    name: "tells it where its notice shows",
    end: (held: EndablePressBinding) => held.endOnSameAccount(),
    told: 1,
  },
  {
    name: "says nothing where its notice is hidden",
    end: (held: EndablePressBinding) => held.endOnAnotherAccount(),
    told: 0,
  },
];

function epicTask(pinned: boolean): ListTaskLight {
  return {
    epic: {
      light: {
        id: "epic-1",
        title: "Epic",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "in_progress",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user-a",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned,
  };
}

function pinnedBit(
  response: ListTasksResponse | undefined,
): boolean | undefined {
  return response?.tasks[0]?.pinned;
}

function forbidden(): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    { code: "FORBIDDEN", message: "Not yours." },
    "pool-pin-forbidden",
    "epic.setPinned",
  );
  markTargetAnswer(error);
  return error;
}

function abortedAfterDispatch(): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "aborted",
    requestId: "abort-1",
    method: "epic.setPinned",
    mayHaveDispatched: true,
  });
}

function pressPin() {
  const held = createEndablePressBinding();
  bound.auth = held.auth;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const key = cloudEpicTasksQueryKey(
    POOL_HOST_ID,
    "user-a",
    LIST_CLOUD_TASKS_REQUEST,
  );
  queryClient.setQueryData(key, { tasks: [epicTask(false)], hasMore: false });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const { result } = renderHook(() => useEpicSetPinned(), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  });
  return { held, queryClient, key, invalidate, result };
}

const POOL_PIN = {
  epicId: "epic-1",
  pinned: true,
  isLocalHome: false,
  hostId: POOL_HOST_ID,
};

beforeEach(() => {
  pool.state.held.length = 0;
  mocks.toastError.mockClear();
  mocks.toastIndeterminateHostWrite.mockClear();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  bound.auth = null;
  useAuthStore.getState().setSignedOut();
});

describe("a pool pin whose sign-in ended", () => {
  it.each(SCENARIOS)(
    "before it was sent rolls back, and $name",
    async (scenario) => {
      const pressed = pressPin();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-a", userName: "U", email: "u@example.com" },
          { userId: "user-a", username: "user-a" },
          [],
        );
      onlineManager.setOnline(false);
      const settled = pressed.result.current.mutateAsync(POOL_PIN).then(
        () => null,
        (error: unknown) => error,
      );
      await waitFor(() =>
        expect(
          pressed.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
        ).toBe(true),
      );
      act(() => scenario.end(pressed.held));
      onlineManager.setOnline(true);
      await settled;

      expect(pool.state.held).toEqual([]);
      expect(pinnedBit(pressed.queryClient.getQueryData(pressed.key))).toBe(
        false,
      );
      expect(mocks.toastError).toHaveBeenCalledTimes(scenario.told);
      if (scenario.told > 0)
        expect(mocks.toastError).toHaveBeenCalledWith(PIN_FAILED);
      expect(mocks.toastIndeterminateHostWrite).not.toHaveBeenCalled();
    },
  );

  it.each(SCENARIOS)(
    "after the host refused it rolls back, and $name",
    async (scenario) => {
      const pressed = pressPin();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-a", userName: "U", email: "u@example.com" },
          { userId: "user-a", username: "user-a" },
          [],
        );
      const settled = pressed.result.current.mutateAsync(POOL_PIN).then(
        () => null,
        (error: unknown) => error,
      );
      await waitFor(() => expect(pool.state.held).toHaveLength(1));

      act(() => scenario.end(pressed.held));
      pool.state.held[0]?.reject(forbidden());
      await settled;

      expect(pinnedBit(pressed.queryClient.getQueryData(pressed.key))).toBe(
        false,
      );
      expect(mocks.toastError).toHaveBeenCalledTimes(scenario.told);
      if (scenario.told > 0)
        expect(mocks.toastError).toHaveBeenCalledWith(PIN_FAILED);
      expect(mocks.toastIndeterminateHostWrite).not.toHaveBeenCalled();
    },
  );

  it.each(SCENARIOS)(
    "after it may have been sent stays unknown and reconciles, and $name",
    async (scenario) => {
      const pressed = pressPin();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-a", userName: "U", email: "u@example.com" },
          { userId: "user-a", username: "user-a" },
          [],
        );
      const settled = pressed.result.current.mutateAsync(POOL_PIN).then(
        () => null,
        (error: unknown) => error,
      );
      await waitFor(() => expect(pool.state.held).toHaveLength(1));

      act(() => scenario.end(pressed.held));
      pool.state.held[0]?.reject(abortedAfterDispatch());
      await settled;

      // Reconciling drops the inactive page to be read again; a rollback
      // would have put the old `false` bit back.
      await waitFor(() =>
        expect(pressed.queryClient.getQueryData(pressed.key)).toBeUndefined(),
      );
      expect(mocks.toastIndeterminateHostWrite).toHaveBeenCalledTimes(
        scenario.told,
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
    },
  );
});
