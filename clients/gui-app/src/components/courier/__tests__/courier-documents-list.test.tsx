import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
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
  documentArtifact,
  openDocumentTask,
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
