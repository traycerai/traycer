import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { WorktreeHostEntryV16 } from "@traycer/protocol/host/index";
import type { WorktreeDeleteBatchStreamCallbacks } from "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createEndablePressBinding,
  type EndablePressBinding,
} from "@/hooks/epic/__tests__/endable-press-binding";

const mocks = vi.hoisted(() => ({
  openOneShotStreamTransport: vi.fn(() => ({
    wsStreamClient: {},
    close: () => undefined,
  })),
  batchCallbacks: [] as WorktreeDeleteBatchStreamCallbacks[],
  perPathStreams: [] as string[],
}));
const bound = vi.hoisted(
  (): { binding: { readonly auth: EndablePressBinding["auth"] } | null } => ({
    binding: null,
  }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/lib/host/one-shot-stream-transport", () => ({
  openOneShotStreamTransport: mocks.openOneShotStreamTransport,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostDirectory: () => ({ findById: () => ({ hostId: "host-1" }) }),
  useHostClient: () => ({
    getRequestContextUserId: (): string => "user-a",
    getRequestContext: () => ({ credentials: "token-a" }),
  }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    authnBaseUrl: "https://authn.invalid",
    hostTokens: {},
  }),
}));
vi.mock(
  "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client",
  () => ({
    WorktreeDeleteBatchStreamClient: class {
      constructor(options: {
        readonly callbacks: WorktreeDeleteBatchStreamCallbacks;
      }) {
        mocks.batchCallbacks.push(options.callbacks);
      }
      close(): void {}
    },
  }),
);
vi.mock(
  "@traycer-clients/shared/host-transport/worktree-delete-stream-client",
  () => ({
    WorktreeDeleteStreamClient: class {
      constructor(options: { readonly worktreePath: string }) {
        mocks.perPathStreams.push(options.worktreePath);
      }
      close(): void {}
    },
  }),
);

import {
  __resetWorktreeDeleteRunForTests,
  useWorktreeDeleteRun,
} from "@/components/settings/panels/use-worktree-delete-run";
import { useWorktreeDeleteStreamTransportFactory } from "@/lib/host/use-worktree-delete-stream-transport";

const ENDED_MESSAGE =
  "The sign-in ended before this delete was sent. Delete it again.";

const TARGET: WorktreeHostEntryV16 = {
  worktreePath: "/wt/a",
  branch: "feature/a",
  repoLabel: "acme/app",
  repoIdentifier: { owner: "acme", repo: "app" },
  inUse: false,
  uncommittedCount: 0,
  gitRemovable: true,
  scripts: null,
  owners: [],
  lastActivityAt: null,
  branchStatus: null,
  createdAt: null,
  prState: null,
  prNumber: null,
  prUrl: null,
  mergedHeadShaMatches: false,
  submodules: [],
  atBaseCommit: false,
  resolvedAt: 1,
  presence: "present",
  gitUnreadable: false,
};

function useRun() {
  return useWorktreeDeleteRun(
    "host-1",
    useWorktreeDeleteStreamTransportFactory(),
    () => undefined,
  );
}

function pressedBatch() {
  const presser = renderHook(() => useRun());
  const observer = renderHook(() => useRun());
  act(() => presser.result.current.startBatchBackgrounded([TARGET], new Map()));
  return { presser, observer };
}

/** The batch command's open succeeded, so the host reports the method unsupported. */
function reportUnsupported(): void {
  const callbacks = mocks.batchCallbacks.at(0);
  if (callbacks === undefined) throw new Error("no batch command opened");
  act(() => callbacks.onUnsupported());
}

beforeEach(() => {
  mocks.batchCallbacks.length = 0;
  mocks.perPathStreams.length = 0;
  mocks.openOneShotStreamTransport.mockClear();
});

afterEach(() => {
  cleanup();
  __resetWorktreeDeleteRunForTests();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
});

describe("a Settings delete whose press's sign-in ended before its queued fallback opened", () => {
  it("fails the record as not sent where the notice shows, and dials nothing for it", () => {
    const held = createEndablePressBinding();
    bound.binding = held;
    const { observer } = pressedBatch();
    expect(mocks.openOneShotStreamTransport).toHaveBeenCalledTimes(1);

    act(() => held.endOnSameAccount());
    reportUnsupported();

    expect(observer.result.current.runs.map((record) => record.run)).toEqual([
      expect.objectContaining({ status: "failed", error: ENDED_MESSAGE }),
    ]);
    expect(mocks.openOneShotStreamTransport).toHaveBeenCalledTimes(1);
    expect(mocks.perPathStreams).toEqual([]);
  });

  it("clears the record with nothing said where the notice is hidden", () => {
    const held = createEndablePressBinding();
    bound.binding = held;
    const { observer } = pressedBatch();

    act(() => held.endOnAnotherAccount());
    reportUnsupported();

    expect(observer.result.current.runs).toEqual([]);
    expect(mocks.openOneShotStreamTransport).toHaveBeenCalledTimes(1);
    expect(mocks.perPathStreams).toEqual([]);
  });

  it("clears the refused record when its notice's page closes", () => {
    const held = createEndablePressBinding();
    bound.binding = held;
    const { presser, observer } = pressedBatch();
    act(() => held.endOnSameAccount());
    reportUnsupported();
    expect(observer.result.current.runs).toHaveLength(1);

    presser.unmount();

    expect(observer.result.current.runs).toEqual([]);
  });

  it("clears only that refusal when its page closes: a later delete of the same worktree stays", () => {
    const held = createEndablePressBinding();
    bound.binding = held;
    const { presser, observer } = pressedBatch();
    act(() => held.endOnSameAccount());
    reportUnsupported();
    expect(observer.result.current.runs).toHaveLength(1);
    act(() =>
      observer.result.current.startBatchBackgrounded([TARGET], new Map()),
    );
    const again = observer.result.current.runs.at(0)?.run;
    expect(again?.status).toBe("queued");

    presser.unmount();

    expect(observer.result.current.runs.map((record) => record.run)).toEqual([
      again,
    ]);
  });
});
