/** A task row dragged into a composer is mentioned from a held pin's live row, where the task is read through the index lane. */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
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

const BOX: ComposerMentionDropBox = { hostId: "host-test", chatId: null };

function rowSource(nodeId: string): EpicCanvasDragSourceData {
  return {
    kind: SIDEBAR_NODE_DND_TYPE,
    epicId: TASK_EPIC_ID,
    viewTabId: "view-1",
    hostId: "host-test",
    nodeId,
    ownerUserId: null,
    chatRow: false,
    mentionOnly: false,
  };
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("mentionAttachmentFromDragSource through the index lane", () => {
  it("mentions a dragged row from the live row of a pin something holds, and nothing for a row no pin holds", async () => {
    indexLaneWith([entryOf("doc", { kind: "spec", title: "Pinned spec" })]);
    render(<InIndexLaneTask>{null}</InIndexLaneTask>);
    await waitFor(() =>
      expect(
        getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
      ).not.toBeNull(),
    );
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");

    expect(mentionAttachmentFromDragSource(rowSource("doc"), BOX)).toBeNull();

    const release = session.acquirePin("doc", "row");
    await waitFor(() =>
      expect(
        mentionAttachmentFromDragSource(rowSource("doc"), BOX),
      ).toMatchObject({
        contextType: "spec",
        path: `spec:${TASK_EPIC_ID}/doc`,
        artifactId: "doc",
        label: "Pinned spec",
      }),
    );
    act(release);
  });
});
