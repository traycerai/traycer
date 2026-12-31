import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";

const sessions = vi.hoisted(
  (): {
    binding: FakeSandboxBinding | null;
    ready: boolean;
    listeners: Set<() => void>;
  } => ({ binding: null, ready: false, listeners: new Set() }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sessions.binding,
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    hasReadyRemoteSession: () => sessions.ready,
    subscribeRemoteSessionReadiness: (listener: () => void) => {
      sessions.listeners.add(listener);
      return () => {
        sessions.listeners.delete(listener);
      };
    },
  }),
);

import { MobileStatusBarTap } from "../../../../../mobile/src/status-bar-tap";
import type { IStatusBarTapHost } from "@traycer-clients/shared/platform/runner-host";
import { useSandboxUploadGate } from "@/hooks/sandboxes/use-sandbox-upload-gate";
import { createAppQueryClient } from "@/lib/query-client";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST = "host-sbx";

function row(state: SandboxSummary["state"]): SandboxSummary {
  return sandboxSummaryFixture({ hostId: HOST, state });
}

/**
 * The app's auth is a class instance that holds its shell's objects, and the
 * list's query key holds the auth.
 */
class BoundAuth {
  constructor(readonly statusBarTap: IStatusBarTapHost | null) {}
}

async function gateFor(
  hostId: string,
  rows: SandboxSummary[],
  statusBarTap: IStatusBarTapHost | null,
) {
  const fake = createFakeSandboxBinding();
  const binding = {
    ...fake,
    auth: Object.assign(new BoundAuth(statusBarTap), fake.auth),
  };
  sessions.binding = binding;
  binding.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: rows },
  });
  const queryClient = createAppQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(() => useSandboxUploadGate(hostId), { wrapper });
  await waitFor(() =>
    expect(
      queryClient.getQueriesData({
        queryKey: sandboxQueryKeys.listAll(),
      })[0][1],
    ).toEqual({ sandboxes: rows }),
  );
  const listAnswers = async (next: SandboxSummary[]): Promise<void> => {
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: next },
    });
    await act(() =>
      queryClient.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
    );
  };
  return { ...rendered, listAnswers };
}

beforeEach(() => {
  sessions.ready = false;
  sessions.listeners.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "Viewer" },
  });
});

afterEach(() => {
  cleanup();
  sessions.binding = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useSandboxUploadGate", () => {
  it.each([
    { state: "suspended", session: false, answer: "shut" },
    { state: "resuming", session: false, answer: "shut" },
    { state: "awake", session: false, answer: "shut" },
    { state: "awake", session: true, answer: "open" },
    { state: "destroyed", session: false, answer: "gone" },
  ] as const)(
    "reads $answer for a $state sandbox, session ready: $session",
    async ({ state, session, answer }) => {
      sessions.ready = session;
      const { result } = await gateFor(HOST, [row(state)], null);

      await waitFor(() => expect(result.current?.read()).toBe(answer));
    },
  );

  it("reads open on a phone whose auth holds the status bar tap", async () => {
    sessions.ready = true;
    const { result } = await gateFor(
      HOST,
      [row("awake")],
      new MobileStatusBarTap(window),
    );

    await waitFor(() => expect(result.current?.read()).toBe("open"));
  });

  it("is no gate for a computer that is not a sandbox", async () => {
    const { result } = await gateFor("host-laptop", [row("suspended")], null);

    expect(result.current).toBeUndefined();
  });

  it("keeps telling an upload what happens after the surface that took it is gone", async () => {
    const { result, unmount, listAnswers } = await gateFor(
      HOST,
      [row("suspended")],
      null,
    );
    await waitFor(() => expect(result.current).toBeDefined());
    const gate = result.current;
    if (gate === undefined) throw new Error("expected a gate");
    const heard: string[] = [];
    const stop = gate.subscribe(() => heard.push(gate.read()));
    unmount();

    await listAnswers([row("awake")]);
    act(() => {
      sessions.ready = true;
      for (const listener of sessions.listeners) listener();
    });
    await listAnswers([]);

    await waitFor(() => expect(heard.at(-1)).toBe("gone"));
    expect(heard).toContain("shut");
    expect(heard).toContain("open");
    stop();
    expect(sessions.listeners.size).toBe(0);
  });
});
