/**
 * The Type filter's flat results for a task that reads its own artifact
 * records, through the real `useArtifactTypeResults` and the real left-panel
 * store's type filter. The task has no index session, so the hook filters and
 * pages the open task's projected records itself and asks the computer
 * nothing. Only the open task's store is stood in for, by a record state with
 * the legacy arm installed.
 */
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { cleanup, renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
  useTypeResultsView,
} from "../test-support/artifact-type-filter-fixture";

const EPIC_ID = "epic-type-projected";
const OTHER_EPIC_ID = "epic-type-projected-other";
const TAB_ID = "tab-type-projected";
const PAGE_SIZE = 50;

interface ProjectedRecord {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly parentId: string | null;
  readonly relativePath: string | null;
  readonly status: number | null;
}

function recordOf(
  id: string,
  kind: EpicArtifactKind,
  fields: {
    readonly title: string;
    readonly parentId: string | null;
    readonly relativePath: string | null;
  },
): ProjectedRecord {
  return { id, kind, status: null, ...fields };
}

const projection = vi.hoisted(() => ({
  epicId: "",
  records: [] as Array<{
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly parentId: string | null;
    readonly relativePath: string | null;
    readonly status: number | null;
  }>,
}));

vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: (selector: (state: unknown) => unknown) =>
    selector({
      epicId: projection.epicId,
      installedArm: "legacy",
      artifactRecordMode: WHOLE_LIST_MODE,
      artifacts: {
        allIds: projection.records.map((record) => record.id),
        byId: Object.fromEntries(
          projection.records.map((record) => [record.id, record]),
        ),
      },
    }),
  useEpicStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => rig.questions.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

let rig: IndexLaneRig;

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return <rig.Wrapper>{props.children}</rig.Wrapper>;
}

function mount(epicId: string) {
  return renderHook(useTypeResultsView, {
    wrapper: Wrapper,
    initialProps: epicId,
  });
}

const toggle = toggleArtifactKindInAct;

function seed(records: readonly ProjectedRecord[]): void {
  projection.epicId = EPIC_ID;
  projection.records = [...records];
}

function specs(count: number): ProjectedRecord[] {
  return Array.from({ length: count }, (_, index) =>
    recordOf(`spec-${String(index)}`, "spec", {
      title: `Spec ${String(index)}`,
      parentId: null,
      relativePath: null,
    }),
  );
}

describe("the Type filter's results of a task that reads its own artifacts", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    projection.records = [];
    projection.epicId = EPIC_ID;
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
  });

  afterEach(() => {
    cleanup();
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
    disposeIndexLaneRig();
  });

  it("is idle, asking the computer nothing, while no kind is chosen", () => {
    seed(specs(3));

    const view = mount(EPIC_ID);

    expect(view.result.current.results.state).toBe("idle");
    expect(view.result.current.results.results).toEqual([]);
    expect(rig.questions.allRequests()).toEqual([]);
  });

  it("lists the chosen kinds' records from the projection, in its order, each with the path of its parent artifacts and folders, and asks the computer nothing", async () => {
    seed([
      recordOf("parent", "spec", {
        title: "Parent",
        parentId: null,
        relativePath: null,
      }),
      recordOf("child", "ticket", {
        title: "Child",
        parentId: "parent",
        relativePath: null,
      }),
      recordOf("capture", "file", {
        title: "data.txt",
        parentId: "child",
        relativePath: "notes/deep/data.txt",
      }),
      recordOf("other", "story", {
        title: "Not chosen",
        parentId: null,
        relativePath: null,
      }),
    ]);
    toggle(EPIC_ID, "ticket");
    toggle(EPIC_ID, "file");
    toggle(EPIC_ID, "spec");

    const view = mount(EPIC_ID);
    await waitFor(() => {
      expect(view.result.current.results.state).toBe("ready");
    });

    expect(
      view.result.current.results.results.map((hit) => [
        hit.artifactId,
        hit.breadcrumb,
        hit.ancestors,
      ]),
    ).toEqual([
      ["parent", [], null],
      ["child", ["Parent"], null],
      ["capture", ["Parent", "Child", "notes", "deep"], null],
    ]);
    expect(rig.questions.allRequests()).toEqual([]);
  });

  it("pages the matches locally, 50 at a time, with no page past either end", async () => {
    seed([
      ...specs(120),
      recordOf("ticket-0", "ticket", {
        title: "Ticket",
        parentId: null,
        relativePath: null,
      }),
    ]);
    toggle(EPIC_ID, "spec");

    const view = mount(EPIC_ID);
    await waitFor(() => {
      expect(view.result.current.results.state).toBe("ready");
    });
    const idsOnPage = () =>
      view.result.current.results.results.map((hit) => hit.artifactId);
    expect(idsOnPage()).toHaveLength(PAGE_SIZE);
    expect(idsOnPage()[0]).toBe("spec-0");
    expect(view.result.current.results.hasPreviousPage).toBe(false);
    expect(view.result.current.results.hasNextPage).toBe(true);

    act(() => {
      view.result.current.results.nextPage();
    });
    expect(idsOnPage()[0]).toBe("spec-50");
    act(() => {
      view.result.current.results.nextPage();
    });
    expect(idsOnPage()).toHaveLength(20);
    expect(idsOnPage().at(-1)).toBe("spec-119");
    expect(view.result.current.results.hasNextPage).toBe(false);
    expect(view.result.current.results.hasPreviousPage).toBe(true);

    act(() => {
      view.result.current.results.previousPage();
    });
    expect(idsOnPage()[0]).toBe("spec-50");
    expect(rig.questions.allRequests()).toEqual([]);
  });

  it("returns to the first page when the chosen kinds change", async () => {
    seed([
      ...specs(120),
      recordOf("ticket-0", "ticket", {
        title: "Ticket",
        parentId: null,
        relativePath: null,
      }),
    ]);
    toggle(EPIC_ID, "spec");
    const view = mount(EPIC_ID);
    await waitFor(() => {
      expect(view.result.current.results.state).toBe("ready");
    });
    act(() => {
      view.result.current.results.nextPage();
    });
    expect(view.result.current.results.results[0].artifactId).toBe("spec-50");

    toggle(EPIC_ID, "ticket");

    expect(view.result.current.results.results[0].artifactId).toBe("spec-0");
    expect(view.result.current.results.hasPreviousPage).toBe(false);
  });

  it("shows none of another task's records, and asks nothing, for a task the open one is not", async () => {
    seed(specs(3));
    toggle(EPIC_ID, "spec");
    toggle(OTHER_EPIC_ID, "spec");
    const view = mount(EPIC_ID);
    await waitFor(() => {
      expect(view.result.current.results.state).toBe("ready");
    });

    view.rerender(OTHER_EPIC_ID);

    expect(view.result.current.results.state).not.toBe("ready");
    expect(view.result.current.results.results).toEqual([]);
    expect(rig.questions.allRequests()).toEqual([]);
  });
});
