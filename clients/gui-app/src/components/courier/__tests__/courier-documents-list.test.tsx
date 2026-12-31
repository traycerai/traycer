import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import type { CourierDocumentChange } from "@/components/courier/courier-documents";
import {
  CHAT_ARTIFACT_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  courierDocumentChange,
  courierDocumentScene,
} from "./courier-document-test-support";
import { DocumentTaskContext } from "./courier-documents-list-test-context";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import {
  addDeletedArtifactRecord,
  DOCUMENT_HOST_ID,
  DOCUMENT_TASK_ID,
  documentArtifact,
  openDocumentTask,
  type DocumentTaskSession,
} from "./courier-documents-list-test-data";

const BASE = new Date(2026, 11, 17, 10).getTime();

vi.mock("@/components/chat/segments/snapshot-hash-inline-diff", () => ({
  SnapshotHashInlineDiff: () => <div data-testid="inline-document-diff" />,
}));

function sceneDocuments() {
  return courierDocumentScene(BASE);
}

function liveSceneArtifacts() {
  return [
    documentArtifact("db1", "ticket", "DB1"),
    documentArtifact("db4", "ticket", "DB4"),
    documentArtifact("db5", "ticket", "DB5"),
    documentArtifact("cloud", "ticket", "Cloud"),
    documentArtifact("db3", "ticket", "DB3"),
  ];
}

function openIds(tabId: string): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task canvas");
  return Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
    tile === undefined ? [] : [tile.id],
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the Focused document list", () => {
  it("opens in scene order from the line, closes again, and opens by Enter", async () => {
    const session = openDocumentTask(liveSceneArtifacts());
    render(
      <DocumentTaskContext session={session}>
        <CourierDocumentsLine
          lineId="scene-line"
          documents={{ documents: sceneDocuments() }}
        />
      </DocumentTaskContext>,
    );
    const user = userEvent.setup();
    const lineButton = screen.getByRole("button", {
      name: "Show these 5 documents",
    });
    expect(lineButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list", { name: "Documents" })).toBeNull();

    await user.tab();
    expect(document.activeElement).toBe(lineButton);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("list", { name: "Documents" })).toBeTruthy();
    expect(lineButton.getAttribute("aria-expanded")).toBe("true");
    await user.click(lineButton);
    expect(screen.queryByRole("list", { name: "Documents" })).toBeNull();

    await user.click(lineButton);
    const list = screen.getByRole("list", { name: "Documents" });
    expect(lineButton.getAttribute("aria-expanded")).toBe("true");
    expect(lineButton.getAttribute("aria-controls")).toBe(list.id);
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.textContent)).toEqual([
      "CloudNew",
      "DB53 edits",
      "DB3Edited",
      "DB4Edited",
      "DB1Edited",
    ]);

    await user.click(lineButton);
    expect(screen.queryByRole("list", { name: "Documents" })).toBeNull();
    expect(lineButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("lets a created name open its tile without opening the list", async () => {
    const session = openDocumentTask(liveSceneArtifacts());
    render(
      <DocumentTaskContext session={session}>
        <CourierDocumentsLine
          lineId="scene-line"
          documents={{ documents: sceneDocuments() }}
        />
      </DocumentTaskContext>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Cloud" }));
    expect(openIds(session.tabId)).toContain("cloud");
    expect(
      screen
        .getByRole("button", { name: "Show these 5 documents" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByRole("list", { name: "Documents" })).toBeNull();
  });

  it("shows a deleted record's title in the list without an Open button", async () => {
    const session = openDocumentTask([
      documentArtifact("deleted-doc", "ticket", "Live title"),
    ]);
    addDeletedArtifactRecord(session, "deleted-doc", "Renamed");
    render(
      <DocumentTaskContext session={session}>
        <CourierDocumentsLine
          lineId="deleted-title-line"
          documents={{
            documents: [
              courierDocumentChange({
                artifactId: "deleted-doc",
                artifactKind: "ticket",
                title: null,
                change: "deleted",
                changes: 1,
                changedAt: BASE + 1,
                diff: null,
              }),
            ],
          }}
        />
      </DocumentTaskContext>,
    );

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show this document" }),
    );
    const list = screen.getByRole("list", { name: "Documents" });
    const title = within(list).getByText("Renamed", { exact: true });
    expect(title.classList.contains("line-through")).toBe(true);
    expect(screen.queryByRole("button", { name: "Open Renamed" })).toBeNull();
  });

  it("shows deleted plain text outside a button and keeps the list toggle available", async () => {
    const session = openDocumentTask([
      documentArtifact("deleted-doc", "ticket", "Live title"),
    ]);
    addDeletedArtifactRecord(session, "deleted-doc", "Renamed");
    const documents = [
      courierDocumentChange({
        artifactId: "deleted-doc",
        artifactKind: "ticket",
        title: null,
        change: "deleted",
        changes: 1,
        changedAt: BASE + 1,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "new-a",
        artifactKind: "ticket",
        title: "A",
        change: "created",
        changes: 1,
        changedAt: BASE + 2,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "new-b",
        artifactKind: "ticket",
        title: "B",
        change: "created",
        changes: 1,
        changedAt: BASE + 3,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "new-c",
        artifactKind: "ticket",
        title: "C",
        change: "created",
        changes: 1,
        changedAt: BASE + 4,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "new-d",
        artifactKind: "ticket",
        title: "D",
        change: "created",
        changes: 1,
        changedAt: BASE + 5,
        diff: null,
      }),
    ];
    render(
      <DocumentTaskContext session={session}>
        <CourierDocumentsLine lineId="scene-line" documents={{ documents }} />
      </DocumentTaskContext>,
    );
    const user = userEvent.setup();

    expect(
      screen.getByText("Renamed", { exact: true }).closest("button"),
    ).toBeNull();
    expect(screen.getByText("and 2 others", { exact: true })).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Show these 5 documents" }),
    );
    expect(screen.getByRole("list", { name: "Documents" })).toBeTruthy();
  });

  it("restores line and row diff disclosures from the same activity store after remount", async () => {
    const session = openDocumentTask([
      documentArtifact("db1", "ticket", "DB1"),
    ]);
    const store = createActivityGroupOpenStore(null);
    const documents = [
      courierDocumentChange({
        artifactId: "db1",
        artifactKind: "ticket",
        title: "DB1",
        change: "edited",
        changes: 1,
        changedAt: BASE + 1,
        diff: { beforeHash: "old-db1", afterHash: "new-db1" },
      }),
    ];
    const renderDisclosure = () =>
      render(
        <ActivityGroupOpenStoreProvider store={store}>
          <DocumentTaskContext session={session}>
            <CourierDocumentsLine
              lineId="persistent-line"
              documents={{ documents }}
            />
          </DocumentTaskContext>
        </ActivityGroupOpenStoreProvider>,
      );
    const user = userEvent.setup();
    const first = renderDisclosure();
    await user.click(
      screen.getByRole("button", { name: "Show this document" }),
    );
    await user.click(screen.getByRole("button", { name: /^View diff/ }));
    expect(screen.getByRole("button", { name: /^Hide diff/ })).toBeTruthy();
    first.unmount();

    const second = renderDisclosure();
    expect(screen.getByRole("list", { name: "Documents" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Hide diff/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Hide diff/ }));
    await user.click(
      screen.getByRole("button", { name: "Show this document" }),
    );
    second.unmount();

    renderDisclosure();
    expect(screen.queryByRole("list", { name: "Documents" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Show this document" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

describe("dragging a document's name", () => {
  /**
   * One created page, named in the line, and one edited ticket. Their recorded
   * titles are stale, so what a drag carries can only be the task's own.
   */
  const DRAGGED_DOCUMENTS = [
    courierDocumentChange({
      artifactId: "report",
      artifactKind: "html",
      title: "Report draft",
      change: "created",
      changes: 1,
      changedAt: BASE + 1,
      diff: null,
    }),
    courierDocumentChange({
      artifactId: "db1",
      artifactKind: "ticket",
      title: "DB1 draft",
      change: "edited",
      changes: 1,
      changedAt: BASE + 2,
      diff: null,
    }),
  ];

  function openDraggedDocumentsTask(): DocumentTaskSession {
    return openDocumentTask([
      documentArtifact("report", "html", "Report"),
      documentArtifact("db1", "ticket", "DB1"),
    ]);
  }

  function renderDraggableLine(
    session: DocumentTaskSession,
    documents: ReadonlyArray<CourierDocumentChange>,
  ) {
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    render(
      <DragSurface onDrag={onDrag}>
        <DocumentTaskContext session={session}>
          <CourierDocumentsLine lineId="drag-line" documents={{ documents }} />
        </DocumentTaskContext>
      </DragSurface>,
    );
    return onDrag;
  }

  function lineToggle(): HTMLElement {
    return screen.getByRole("button", { name: "Show these 2 documents" });
  }

  async function openList(): Promise<HTMLElement> {
    await userEvent.setup().click(lineToggle());
    return screen.getByRole("list", { name: "Documents" });
  }

  it.each([
    {
      where: "in the line",
      name: "Open Report",
      listed: false,
      artifact: { id: "report", type: "html", name: "Report" },
    },
    {
      where: "in the list",
      name: "Open DB1",
      listed: true,
      artifact: { id: "db1", type: "ticket", name: "DB1" },
    },
  ])(
    "carries its own document from a name $where",
    async ({ name, listed, artifact }) => {
      const session = openDraggedDocumentsTask();
      const onDrag = renderDraggableLine(session, DRAGGED_DOCUMENTS);
      const names = listed ? within(await openList()) : screen;
      const button = names.getByRole("button", { name });
      expect(button.classList).toContain("cursor-grab");

      dragWithMouse(button, document.body);

      // Exact: a version, even `null`, would move an open tile off the one its
      // reader picked.
      expect(onDrag.mock.calls).toEqual([
        [
          {
            kind: CHAT_ARTIFACT_DND_TYPE,
            epicId: DOCUMENT_TASK_ID,
            viewTabId: session.tabId,
            artifact: { ...artifact, hostId: DOCUMENT_HOST_ID },
          },
        ],
      ]);
    },
  );

  it.each(["[Enter]", "[Space]"])(
    "opens the document on %s instead of starting a drag",
    async (key) => {
      const session = openDraggedDocumentsTask();
      const onDrag = renderDraggableLine(session, DRAGGED_DOCUMENTS);
      act(() => screen.getByRole("button", { name: "Open Report" }).focus());

      await userEvent.setup().keyboard(key);

      expect(onDrag).not.toHaveBeenCalled();
      expect(openIds(session.tabId)).toEqual(["report"]);
    },
  );

  it.each([
    { from: "the line", listed: false },
    { from: "the list", listed: true },
  ])(
    "neither opens nor folds when a name from $from is released on the line, and still opens on a click",
    async ({ listed }) => {
      const session = openDraggedDocumentsTask();
      const onDrag = renderDraggableLine(session, DRAGGED_DOCUMENTS);
      const names = listed ? within(await openList()) : screen;
      const button = names.getByRole("button", { name: "Open Report" });

      dragWithMouse(button, lineToggle());

      expect(onDrag).toHaveBeenCalledOnce();
      expect(openIds(session.tabId)).toEqual([]);
      expect(lineToggle().getAttribute("aria-expanded")).toBe(String(listed));

      await userEvent.setup().click(button);

      expect(openIds(session.tabId)).toEqual(["report"]);
    },
  );

  it("offers no drag on a name that cannot open", async () => {
    // "gone" keeps a live record beside its deleted one, so only its being
    // deleted stops it; "elsewhere" is not among the task's documents.
    const session = openDocumentTask([
      documentArtifact("gone", "ticket", "Live title"),
    ]);
    addDeletedArtifactRecord(session, "gone", "Renamed");
    const onDrag = renderDraggableLine(session, [
      courierDocumentChange({
        artifactId: "gone",
        artifactKind: "ticket",
        title: null,
        change: "deleted",
        changes: 1,
        changedAt: BASE + 1,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "elsewhere",
        artifactKind: "ticket",
        title: "Elsewhere",
        change: "edited",
        changes: 1,
        changedAt: BASE + 2,
        diff: null,
      }),
    ]);
    await openList();
    // Each is named twice: in the line and in the list.
    const names = [
      ...screen.getAllByText("Renamed", { exact: true }),
      ...screen.getAllByText("Elsewhere", { exact: true }),
    ];
    expect(names).toHaveLength(4);

    for (const name of names) {
      dragWithMouse(name, document.body);
      expect(name.closest(".cursor-grab")).toBeNull();
    }

    expect(onDrag).not.toHaveBeenCalled();
  });
});
