/** Host-backed row-action hooks for suites that only render task lists. */
import { vi } from "vitest";
import "@/components/epics/__tests__/stub-sweep-dialog-host-hooks";

// One stable value per hook: every row keys its render against these results.
const rowActionValues = vi.hoisted(() => ({
  batchDelete: { isPending: false, mutate: vi.fn() },
  deleteCandidates: { candidates: [], isError: false, isFetching: false },
  titleUpdate: {
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  },
  setPinned: { mutate: vi.fn() },
  pendingPinnedIds: new Set<string>(),
}));

vi.mock(
  "@/hooks/epic/use-epic-batch-delete-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-batch-delete-mutation")
    >()),
    useEpicBatchDelete: () => rowActionValues.batchDelete,
  }),
);

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => rowActionValues.deleteCandidates,
}));

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => rowActionValues.titleUpdate,
}));

vi.mock(
  "@/hooks/epic/use-epic-set-pinned-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >()),
    useEpicSetPinned: () => rowActionValues.setPinned,
    usePendingSetPinnedEpicIds: () => rowActionValues.pendingPinnedIds,
  }),
);
