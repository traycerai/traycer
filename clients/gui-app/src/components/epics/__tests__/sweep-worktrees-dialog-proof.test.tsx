import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type { WorktreeHostEntryV14 } from "@traycer/protocol/host/index";
import type { EpicSweepWorktreeRow } from "@/hooks/epic/use-epic-sweep-worktree-candidates-query";
import type {
  SweepWorktreesResult,
  SweepWorktreesVariables,
} from "@/hooks/epic/use-epic-sweep-worktrees-mutation";
import { useSweepSessionStore } from "@/stores/epics/sweep-session-store";

/**
 * The Remove click's own contract: it re-proves before anything destructive,
 * and the proof outlives the dialog rather than being cancelled by it.
 *
 * These cases drive the REAL dialog against a fully-controlled candidates
 * hook, so `prove()` can be resolved, rejected, or held open on cue - the
 * thing `sweep-worktrees-dialog-force-delete.test.tsx` and
 * `sweep-worktrees-dialog-refresh.test.tsx` do not need to do, because none
 * of their cases care about the gap between the click and the proof landing.
 */

const HOLDERS: readonly WorktreeBusyHolder[] = [
  {
    ownerRef: {
      epicId: "epic-1",
      ownerKind: "terminal-agent",
      ownerId: "tui-1",
    },
    holdKind: "terminal-agent-pty",
    activity: "working",
    label: "Claude Code agent polite-ocelot is working",
    holderId: "epic-1:terminal-agent:tui-1",
  },
];

/** A `prove()` held open until the test says so - the gap the cases below are about. */
function deferredProve(): {
  readonly promise: Promise<ReadonlyArray<EpicSweepWorktreeRow>>;
  readonly resolve: (rows: ReadonlyArray<EpicSweepWorktreeRow>) => void;
} {
  let resolve: (rows: ReadonlyArray<EpicSweepWorktreeRow>) => void = () =>
    undefined;
  const promise = new Promise<ReadonlyArray<EpicSweepWorktreeRow>>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const testState = vi.hoisted(() => ({
  hostId: "host-1",
  rows: [] as EpicSweepWorktreeRow[],
  isPending: false,
  prove: vi.fn((): Promise<ReadonlyArray<EpicSweepWorktreeRow>> =>
    Promise.resolve([]),
  ),
  mutate:
    vi.fn<
      (variables: SweepWorktreesVariables) => Promise<SweepWorktreesResult>
    >(),
  navigate: vi.fn(),
  activateTabIntent: vi.fn(() => true),
  openEpicFromListIntent: vi.fn((input: { readonly epicId: string }) => input),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => testState.navigate,
}));

vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: testState.activateTabIntent,
  openEpicFromListIntent: testState.openEpicFromListIntent,
}));

vi.mock("@/hooks/epic/use-epic-sweep-worktree-candidates-query", () => ({
  useEpicSweepWorktreeCandidatesForClient: () => ({
    hostId: testState.hostId,
    rows: testState.rows,
    isPending: testState.isPending,
    isError: false,
    checkedAt: Date.now(),
    canRefresh: true,
    refresh: () => Promise.resolve(testState.rows),
    prove: testState.prove,
  }),
}));

vi.mock("@/hooks/epic/use-epic-sweep-worktrees-mutation", () => ({
  useEpicSweepWorktrees: () => useMutation({ mutationFn: testState.mutate }),
  useSweepingWorktreePaths: () => new Set<string>(),
}));

vi.mock("@/components/worktree/worktree-pr-metadata", () => ({
  WorktreePrPills: () => null,
}));

vi.mock("@/lib/worktree/teardown-agent-names", () => ({
  useTeardownAgentNames: () => new Map<string, string>(),
}));

vi.mock("@/components/settings/panels/use-worktree-task-titles", () => ({
  useWorktreeTaskTitles: () => new Map<string, string>(),
}));

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

import { SweepWorktreesDialog } from "@/components/epics/sweep-worktrees-dialog";

function worktreeEntry(
  over: Partial<WorktreeHostEntryV14> & { readonly worktreePath: string },
): WorktreeHostEntryV14 {
  return {
    worktreePath: over.worktreePath,
    branch: over.branch ?? "feat-proof",
    repoLabel: "traycerai/traycer",
    repoIdentifier: { owner: "traycerai", repo: "traycer" },
    inUse: over.inUse ?? false,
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
    atBaseCommit: over.atBaseCommit ?? false,
    resolvedAt: Date.now(),
  };
}

function safeRow(worktreePath: string, branch: string): EpicSweepWorktreeRow {
  return {
    entry: worktreeEntry({ worktreePath, branch, atBaseCommit: true }),
    tier: "at-base-commit",
    defaultChecked: true,
    disabled: false,
    note: null,
    holders: [],
    holdersStatus: "none",
  };
}

function inUseRow(worktreePath: string, branch: string): EpicSweepWorktreeRow {
  return {
    entry: worktreeEntry({ worktreePath, branch, inUse: true }),
    tier: "in-use",
    defaultChecked: false,
    disabled: false,
    note: "in-use",
    holders: HOLDERS,
    holdersStatus: "ready",
  };
}

function withUnknownFacts(row: EpicSweepWorktreeRow): EpicSweepWorktreeRow {
  return { ...row, entry: { ...row.entry, resolvedAt: null } };
}

function renderDialog(
  epicIds: ReadonlyArray<string> | null,
  onOpenChange: (open: boolean) => void,
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SweepWorktreesDialog
        epicIds={epicIds}
        hostClient={null}
        hostChoice={null}
        fleetPending={false}
        taskTitle="Task"
        onOpenChange={onOpenChange}
      />
    </QueryClientProvider>,
  );
}

describe("SweepWorktreesDialog Remove-click proof", () => {
  beforeEach(() => {
    useSweepSessionStore.getState().reset();
    testState.hostId = "host-1";
    testState.rows = [];
    testState.isPending = false;
    testState.prove.mockReset();
    testState.prove.mockImplementation(() => Promise.resolve([]));
    testState.mutate.mockReset().mockResolvedValue({
      hostId: testState.hostId,
      removed: [],
      failed: [],
      uncertain: [],
    });
    testState.navigate.mockReset();
    testState.activateTabIntent.mockReset();
    testState.activateTabIntent.mockReturnValue(true);
    testState.openEpicFromListIntent.mockReset();
    testState.openEpicFromListIntent.mockImplementation(
      (input: { readonly epicId: string }) => input,
    );
    vi.mocked(toast.info).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  afterEach(() => {
    cleanup();
    useSweepSessionStore.getState().reset();
  });

  it("calls prove before mutate, and mutates with the fresh row", async () => {
    testState.rows = [safeRow("/wt/a", "stale-branch")];
    testState.prove.mockImplementation(() =>
      Promise.resolve([safeRow("/wt/a", "fresh-branch")]),
    );
    renderDialog(["epic-1"], vi.fn());

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

    expect(testState.prove).toHaveBeenCalledTimes(1);
    // Nothing destructive has happened yet - the proof has not landed.
    expect(testState.mutate).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(testState.mutate).toHaveBeenCalledTimes(1);
    });
    const variables = testState.mutate.mock.calls[0][0];
    expect(variables.worktrees[0]?.branch).toBe("fresh-branch");
  });

  it("merges both path outcomes from overlapping sweeps through the shared observer", async () => {
    testState.rows = [safeRow("/wt/a", "feat-a"), safeRow("/wt/b", "feat-b")];
    testState.prove.mockImplementation(() => Promise.resolve(testState.rows));
    const first = Promise.withResolvers<SweepWorktreesResult>();
    const second = Promise.withResolvers<SweepWorktreesResult>();
    testState.mutate
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderDialog(["epic-1"], vi.fn());

    const [a, b] = screen.getAllByTestId("sweep-worktrees-checkbox");
    fireEvent.click(b);
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(1));
    fireEvent.click(a);
    fireEvent.click(b);
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));

    expect(
      testState.mutate.mock.calls.map(([request]) =>
        request.worktrees.map((target) => target.worktreePath),
      ),
    ).toEqual([["/wt/a"], ["/wt/b"]]);
    await act(async () => {
      second.resolve({
        hostId: "host-1",
        removed: ["/wt/b"],
        uncertain: [],
        failed: [],
      });
      first.resolve({
        hostId: "host-1",
        removed: [],
        uncertain: [],
        failed: [{ worktreePath: "/wt/a", reason: "Could not remove." }],
      });
      await Promise.all([first.promise, second.promise]);
    });

    await waitFor(() =>
      expect(
        screen.getByTestId("sweep-worktrees-row-outcome").textContent,
      ).toContain("Couldn't be removed"),
    );
  });

  it("opens the review at the click, and checks and removes only after Confirm closes the dialog", async () => {
    testState.rows = [inUseRow("/wt/a", "feat-a")];
    const deferred = deferredProve();
    testState.prove.mockImplementation(() => deferred.promise);
    const onOpenChange = vi.fn();
    renderDialog(["epic-1"], onOpenChange);
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

    expect(screen.getByText("Review this sweep")).toBeTruthy();
    expect(testState.prove).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      "Sweeping 1 worktree in the background…",
    );
    expect(testState.mutate).not.toHaveBeenCalled();

    deferred.resolve([inUseRow("/wt/a", "feat-a")]);
    await waitFor(() => {
      expect(testState.mutate).toHaveBeenCalledTimes(1);
    });
    // Landing the removal must not close a dialog reopened in the meantime.
    expect(onOpenChange).toHaveBeenCalledTimes(1);
  });

  it("shows a reopened dialog's rows as sweeping while they are still being checked", async () => {
    testState.rows = [safeRow("/wt/a", "feat-a")];
    const deferred = deferredProve();
    testState.prove.mockImplementation(() => deferred.promise);
    const view = renderDialog(["epic-1"], vi.fn());
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    view.unmount();

    renderDialog(["epic-1"], vi.fn());

    expect(screen.getByText("Sweeping…")).toBeTruthy();
    expect(
      screen.getByTestId("sweep-worktrees-confirm").hasAttribute("disabled"),
    ).toBe(true);
    deferred.resolve([safeRow("/wt/a", "feat-a")]);
    await waitFor(() => {
      expect(testState.mutate).toHaveBeenCalledTimes(1);
    });
  });

  it("removes nothing and stays on Choose when the proof resolves empty", async () => {
    testState.rows = [safeRow("/wt/a", "feat-a")];
    testState.prove.mockImplementation(() => Promise.resolve([]));
    renderDialog(["epic-1"], vi.fn());

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

    await waitFor(() => {
      expect(testState.prove).toHaveBeenCalledTimes(1);
    });
    expect(testState.mutate).not.toHaveBeenCalled();
    expect(screen.queryByText("Review this sweep")).toBeNull();
    await waitFor(() => {
      expect(toast.info).toHaveBeenLastCalledWith(
        "Nothing was removed — the selected worktrees changed while they were being checked.",
      );
    });
  });

  it("removes nothing and stays on Choose when the proof rejects", async () => {
    testState.rows = [safeRow("/wt/a", "feat-a")];
    testState.prove.mockImplementation(() =>
      Promise.reject(new Error("network down")),
    );
    renderDialog(["epic-1"], vi.fn());

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

    expect(testState.prove).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(
        screen.getByTestId("sweep-worktrees-confirm").hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(testState.mutate).not.toHaveBeenCalled();
    expect(screen.queryByText("Review this sweep")).toBeNull();
  });

  it.each([
    [
      "an idle",
      { ...safeRow("/wt/b", "feat-b"), disabled: true, note: "checking" },
    ],
    ["an in-use", withUnknownFacts(inUseRow("/wt/b", "feat-b"))],
  ] satisfies ReadonlyArray<readonly [string, EpicSweepWorktreeRow]>)(
    "removes nothing when the check could not settle %s selected worktree",
    async (_label, unsettled) => {
      testState.rows = [safeRow("/wt/a", "feat-a"), safeRow("/wt/b", "feat-b")];
      testState.prove.mockImplementation(() =>
        Promise.resolve([safeRow("/wt/a", "feat-a"), unsettled]),
      );
      renderDialog(["epic-1"], vi.fn());

      fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          "Nothing was removed — the selected worktrees couldn't be checked.",
        );
      });
      expect(testState.mutate).not.toHaveBeenCalled();
    },
  );

  it("never blocks on the dialog: an all-safe proof still mutates after unmount", async () => {
    testState.rows = [safeRow("/wt/a", "feat-a")];
    const deferred = deferredProve();
    testState.prove.mockImplementation(() => deferred.promise);
    const view = renderDialog(["epic-1"], vi.fn());

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(testState.prove).toHaveBeenCalledTimes(1);

    view.unmount();
    deferred.resolve([safeRow("/wt/a", "feat-a")]);

    await waitFor(() => {
      expect(testState.mutate).toHaveBeenCalledTimes(1);
    });
  });

  it("asks again, removing nothing, when the check finds a consequence that was not agreed to", async () => {
    testState.rows = [safeRow("/wt/a", "feat-a")];
    const view = renderDialog(["epic-1"], vi.fn());
    const deferred = deferredProve();
    testState.prove.mockImplementation(() => deferred.promise);

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    view.unmount();
    deferred.resolve([inUseRow("/wt/a", "feat-a")]);

    await waitFor(() => {
      expect(toast.info).toHaveBeenLastCalledWith(
        "Sweep needs your confirmation.",
        expect.anything(),
      );
    });
    expect(testState.mutate).not.toHaveBeenCalled();
    expect(useSweepSessionStore.getState().parked.size).toBe(1);

    // Re-opened on the SAME session (same host, same Task set): the parked
    // review is picked up rather than left for a toast nobody will see twice.
    renderDialog(["epic-1"], vi.fn());

    await waitFor(() => {
      expect(screen.getByTestId("sweep-worktrees-confirm").textContent).toBe(
        "Confirm and remove 1 worktree",
      );
    });
    expect(screen.getByTestId("sweep-inventory-changed")).toBeTruthy();
    expect(useSweepSessionStore.getState().parked.size).toBe(0);
  });

  it("keeps a failure from an earlier sweep that settles during the check", async () => {
    const outcome = Promise.withResolvers<SweepWorktreesResult>();
    testState.mutate.mockReturnValueOnce(outcome.promise);
    testState.rows = [safeRow("/wt/a", "feat-a"), safeRow("/wt/b", "feat-b")];
    testState.prove.mockImplementation(() => Promise.resolve(testState.rows));
    renderDialog(["epic-1"], vi.fn());
    const [boxA, boxB] = screen.getAllByRole("checkbox", { name: /feat-/ });
    fireEvent.click(boxB);
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    await waitFor(() => {
      expect(testState.mutate).toHaveBeenCalledTimes(1);
    });
    const deferred = deferredProve();
    testState.prove.mockImplementation(() => deferred.promise);
    fireEvent.click(boxA);
    fireEvent.click(boxB);
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    await act(async () => {
      outcome.resolve({
        hostId: "host-1",
        removed: [],
        uncertain: [],
        failed: [{ worktreePath: "/wt/a", reason: "Removing it failed." }],
      });
      await outcome.promise;
    });
    deferred.resolve([safeRow("/wt/a", "feat-a"), inUseRow("/wt/b", "feat-b")]);

    expect(
      (await screen.findByTestId("sweep-review-failed")).textContent,
    ).toContain("feat-a");
  });

  it("toast action activates the first Task but parks the full original target on the proven host", async () => {
    const epicIds = ["epic-1", "epic-2"] as const;
    testState.hostId = "host-a";
    testState.rows = [safeRow("/wt/a", "feat-a")];
    const view = renderDialog(epicIds, vi.fn());
    const deferred = deferredProve();
    testState.prove.mockImplementation(() => deferred.promise);

    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    view.unmount();
    deferred.resolve([inUseRow("/wt/a", "feat-a")]);

    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(2));
    testState.hostId = "host-b";
    const options = vi.mocked(toast.info).mock.calls[1]?.[1];
    if (
      options === undefined ||
      !("action" in options) ||
      typeof options.action !== "object" ||
      options.action === null ||
      !("onClick" in options.action) ||
      typeof options.action.onClick !== "function"
    ) {
      throw new Error("Sweep toast did not include a Review sweep action");
    }
    render(<button onClick={options.action.onClick}>Review sweep</button>);
    expect(screen.getByRole("button", { name: "Review sweep" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review sweep" }));

    expect(testState.activateTabIntent).toHaveBeenCalledTimes(1);
    expect(testState.openEpicFromListIntent).toHaveBeenCalledWith({
      epicId: "epic-1",
      focus: undefined,
      name: "Task",
      replaceEmptyDraftId: null,
    });
    expect(useSweepSessionStore.getState().reviewTarget).toEqual({
      sessionKey: "host:host-a\nepic-1,epic-2",
      hostId: "host-a",
      epicIds,
      taskTitle: "Task",
    });

    // A duplicate click while the first review is active must leave its
    // target intact and must not activate or navigate to another Task.
    const activeTarget = useSweepSessionStore.getState().reviewTarget;
    fireEvent.click(screen.getByRole("button", { name: "Review sweep" }));
    expect(testState.activateTabIntent).toHaveBeenCalledTimes(1);
    expect(testState.openEpicFromListIntent).toHaveBeenCalledTimes(1);
    expect(testState.navigate).not.toHaveBeenCalled();
    expect(useSweepSessionStore.getState().reviewTarget).toBe(activeTarget);

    // Once the shell has opened and then closed the review, a stale toast
    // click must not revive it while the session is still marked open.
    useSweepSessionStore.getState().closeReview();
    useSweepSessionStore.getState().setOpen("host:host-a\nepic-1,epic-2", true);
    fireEvent.click(screen.getByRole("button", { name: "Review sweep" }));
    expect(testState.activateTabIntent).toHaveBeenCalledTimes(1);
    expect(useSweepSessionStore.getState().reviewTarget).toBeNull();
  });
});
