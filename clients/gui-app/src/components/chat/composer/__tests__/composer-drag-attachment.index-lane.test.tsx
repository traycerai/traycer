/** A task row dragged into a composer is mentioned from the row its tab's sidebar draws, where the task is read through the index lane. */
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SORT_BY_NAME,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import {
  publishSidebarIndexSource,
  withdrawSidebarIndexSource,
} from "@/components/epic-canvas/dnd/sidebar-index-reparent";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";
import { TASK_ROOT } from "@/stores/epics/artifact-index/artifact-index-tree";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  mentionAttachmentFromDragSource,
  type ComposerMentionDropBox,
} from "../composer-drag-attachment";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const BOX: ComposerMentionDropBox = {
  hostId: "host-test",
  chatId: null,
  mentionRoots: [],
};

function rowSource(nodeId: string): EpicCanvasDragSourceData {
  return {
    kind: SIDEBAR_NODE_DND_TYPE,
    epicId: TASK_EPIC_ID,
    viewTabId: "tab-index-lane",
    hostId: "host-test",
    nodeId,
    ownerUserId: null,
    chatRow: false,
    rowKind: null,
    title: null,
    mentionOnly: false,
  };
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("mentionAttachmentFromDragSource through the index lane", () => {
  it("mentions a dragged row from the row its tab's sidebar draws, holding no pin, and nothing for a row it does not draw", async () => {
    indexLaneWith([entryOf("doc", { kind: "spec", title: "Drawn spec" })]);
    render(<InIndexLaneTask>{null}</InIndexLaneTask>);
    await waitFor(() =>
      expect(
        getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
      ).not.toBeNull(),
    );
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    const tree = renderHook(() =>
      useArtifactIndexTree(
        session,
        {
          sort: SORT_BY_NAME,
          expanded: new Set<string>(),
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
    );
    act(() => tree.result.current.setWindow({ start: 0, end: 10 }));
    await waitFor(() => expect(tree.result.current.count).toBe(1));

    expect(mentionAttachmentFromDragSource(rowSource("doc"), BOX)).toBeNull();

    publishSidebarIndexSource("tab-index-lane", {
      owner: "test-sidebar",
      session,
      layout: tree.result.current.layout,
    });
    expect(
      mentionAttachmentFromDragSource(rowSource("doc"), BOX),
    ).toMatchObject({
      contextType: "spec",
      path: `spec:${TASK_EPIC_ID}/doc`,
      artifactId: "doc",
      label: "Drawn spec",
    });
    expect(mentionAttachmentFromDragSource(rowSource("other"), BOX)).toBeNull();
    withdrawSidebarIndexSource("tab-index-lane", "test-sidebar");
  });
});
