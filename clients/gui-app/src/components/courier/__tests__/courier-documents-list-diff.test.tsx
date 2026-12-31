import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { courierDocumentsLayout } from "@/components/courier/courier-documents-rows";
import { CourierDocumentsList } from "@/components/courier/courier-documents-list";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
} from "@/components/chat/chat-diff-target";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { courierDocumentChange } from "./courier-document-test-support";
import { DocumentTaskContext } from "./courier-documents-list-test-context";
import {
  documentArtifact,
  openDocumentTask,
} from "./courier-documents-list-test-data";

vi.mock("@/components/chat/segments/snapshot-hash-inline-diff", () => ({
  SnapshotHashInlineDiff: (props: {
    readonly beforeHash: string | null;
    readonly afterHash: string | null;
  }) => (
    <div
      data-testid="courier-inline-diff"
      data-before={props.beforeHash}
      data-after={props.afterHash}
    />
  ),
}));

const DOCUMENT = courierDocumentChange({
  artifactId: "edited-doc",
  artifactKind: "ticket",
  title: "Document edited",
  change: "edited",
  changes: 2,
  changedAt: 100,
  diff: { beforeHash: "before-hash", afterHash: "after-hash" },
});

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("document list diffs", () => {
  it("shows the exact captured hashes inline and opens the same pair in the full diff", async () => {
    const onClick = vi.fn();
    const hash = vi.fn(() => ({
      onClick,
      onDoubleClick: vi.fn(),
      dragData: null,
    }));
    const opener: ChatSnapshotDiffOpener = {
      segment: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      cumulative: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      text: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      hash,
    };
    const session = openDocumentTask([
      documentArtifact("edited-doc", "ticket", "Document edited"),
    ]);
    render(
      <ChatDiffTargetContext.Provider value={opener}>
        <DocumentTaskContext session={session}>
          <CourierDocumentsList
            id="document-list"
            lineId="diff-line"
            list={courierDocumentsLayout([DOCUMENT]).list}
          />
        </DocumentTaskContext>
      </ChatDiffTargetContext.Provider>,
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "View diff: Document edited" }),
    );
    expect(
      screen.getByTestId("courier-inline-diff").getAttribute("data-before"),
    ).toBe("before-hash");
    expect(
      screen.getByTestId("courier-inline-diff").getAttribute("data-after"),
    ).toBe("after-hash");
    await user.click(
      screen.getByRole("button", { name: "Open full diff: Document edited" }),
    );
    expect(hash).toHaveBeenCalledWith({
      filePath: "index.md",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: "Document edited",
    });
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("removes every diff affordance when a later change is uncaptured", async () => {
    const opener: ChatSnapshotDiffOpener = {
      segment: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      cumulative: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      text: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      hash: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
    };
    const session = openDocumentTask([
      documentArtifact("edited-doc", "ticket", "Document edited"),
    ]);
    const { rerender } = render(
      <ChatDiffTargetContext.Provider value={opener}>
        <DocumentTaskContext session={session}>
          <CourierDocumentsList
            id="document-list"
            lineId="diff-line"
            list={courierDocumentsLayout([DOCUMENT]).list}
          />
        </DocumentTaskContext>
      </ChatDiffTargetContext.Provider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^View diff/ }));
    expect(screen.getByTestId("courier-inline-diff")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /^Open full diff/,
      }),
    ).toBeTruthy();
    rerender(
      <ChatDiffTargetContext.Provider value={opener}>
        <DocumentTaskContext session={session}>
          <CourierDocumentsList
            id="document-list"
            lineId="diff-line"
            list={
              courierDocumentsLayout([
                {
                  ...DOCUMENT,
                  changes: 2,
                  changedAt: 101,
                  diff: { beforeHash: "before-hash", afterHash: null },
                },
              ]).list
            }
          />
        </DocumentTaskContext>
      </ChatDiffTargetContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: /^View diff/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Hide diff/ })).toBeNull();
    expect(screen.queryByTestId("courier-inline-diff")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Open full diff/ }),
    ).toBeNull();
  });

  it("keeps each open full-diff control inside its own row and opens its hashes", async () => {
    const onClick = vi.fn();
    const hash = vi.fn(() => ({
      onClick,
      onDoubleClick: vi.fn(),
      dragData: null,
    }));
    const opener: ChatSnapshotDiffOpener = {
      segment: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      cumulative: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      text: () => ({
        onClick: vi.fn(),
        onDoubleClick: vi.fn(),
        dragData: null,
      }),
      hash,
    };
    const session = openDocumentTask([
      documentArtifact("edited-doc", "ticket", "Document edited"),
      documentArtifact("second-doc", "ticket", "Second document"),
    ]);
    const second = {
      ...DOCUMENT,
      artifactId: "second-doc",
      title: "Second document",
      diff: { beforeHash: "second-before", afterHash: "second-after" },
    };
    render(
      <ChatDiffTargetContext.Provider value={opener}>
        <DocumentTaskContext session={session}>
          <CourierDocumentsList
            id="document-list"
            lineId="two-diffs"
            list={courierDocumentsLayout([DOCUMENT, second]).list}
          />
        </DocumentTaskContext>
      </ChatDiffTargetContext.Provider>,
    );
    const user = userEvent.setup();
    const toggles = screen.getAllByRole("button", { name: /^View diff/ });
    expect(toggles).toHaveLength(2);
    await user.click(toggles[0]);
    await user.click(toggles[1]);
    const controls = screen.getAllByRole("button", {
      name: /^Open full diff/,
    });
    expect(controls).toHaveLength(2);
    const firstControl = controls[0];
    const secondControl = controls[1];
    const firstRow = firstControl.closest("li");
    const secondRow = secondControl.closest("li");
    const firstToggle = screen.getByRole("button", {
      name: "Hide diff: Document edited",
    });
    const secondToggle = screen.getByRole("button", {
      name: "Hide diff: Second document",
    });
    const firstHeader = firstRow?.firstElementChild;
    const secondHeader = secondRow?.firstElementChild;
    expect(firstRow).toBeTruthy();
    expect(secondRow).toBeTruthy();
    expect(firstHeader).toBeTruthy();
    expect(secondHeader).toBeTruthy();
    expect(firstRow).not.toBe(secondRow);
    expect(firstHeader).not.toBe(secondHeader);
    expect(firstRow?.contains(firstControl)).toBe(true);
    expect(secondRow?.contains(secondControl)).toBe(true);
    expect(firstHeader?.contains(firstControl)).toBe(true);
    expect(firstHeader?.contains(firstToggle)).toBe(true);
    expect(secondHeader?.contains(secondControl)).toBe(true);
    expect(secondHeader?.contains(secondToggle)).toBe(true);
    await user.click(firstControl);
    expect(hash).toHaveBeenCalledWith({
      filePath: "index.md",
      beforeHash: "before-hash",
      afterHash: "after-hash",
      title: "Document edited",
    });
    await user.click(secondControl);
    expect(hash).toHaveBeenCalledWith({
      filePath: "index.md",
      beforeHash: "second-before",
      afterHash: "second-after",
      title: "Second document",
    });
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("omits diff and open controls outside a task session", () => {
    render(
      <CourierDocumentsList
        id="document-list"
        lineId="diff-line"
        list={courierDocumentsLayout([DOCUMENT]).list}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /^(View|Hide) diff/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open Document edited" }),
    ).toBeNull();
    expect(screen.getByText("Document edited")).toBeTruthy();
  });
});
