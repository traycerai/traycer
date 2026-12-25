import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createElement } from "react";
import { render } from "@testing-library/react";
import { HOSTED_TILE_INSTANCE_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { AttachmentImageLoading } from "../segments/attachment-image";
import {
  currentWindowCanProveRow,
  currentWindowCanProveUnavailable,
} from "../chat-follow-window-proof";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  renderedRowStamp,
  renderedTailIsCurrent,
} from "../chat-rendered-tail-proof";

function fixture() {
  const node = document.createElement("div");
  document.body.appendChild(node);
  const rows = [
    { key: "old", kind: "placeholder" },
    { key: "reader", kind: "hydrated" },
    { key: "tail", kind: "hydrated" },
  ];
  const elements = rows.map(() => {
    const element = document.createElement("div");
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 100),
    );
    node.appendChild(element);
    return element;
  });
  const sizes = [100, 100, 100];
  const list = {
    getScrollableNode: () => node,
    getState: () => ({
      data: rows,
      indexByKey: (key: string) => {
        const index = rows.findIndex((row) => row.key === key);
        return index < 0 ? undefined : index;
      },
      keyAtIndex: (index: number) => rows[index]?.key ?? "",
      elementAtIndex: (index: number) => elements[index],
      sizeAtIndex: (index: number) => sizes[index],
    }),
  };
  return { node, rows, elements, sizes, list };
}

describe("rendered tail proof", () => {
  it.each([
    { reader: 0, tail: 2, count: 3, proven: false },
    { reader: 0, tail: 1, count: 3, proven: false },
    { reader: 1, tail: 1, count: 2, proven: true },
    { reader: 1, tail: null, count: 2, proven: true },
    { reader: null, tail: 2, count: 3, proven: false },
  ])(
    "accounts for the indexed suffix with reader $reader and tail $tail",
    ({ reader, tail, count, proven }) => {
      const { list, rows, node } = fixture();
      onTestFinished(() => node.remove());
      const positions = [0, reader, tail];
      const positioned = rows.map((row, index) => ({
        ...row,
        ordinal: positions[index],
      }));
      const mounted = {
        ...list,
        getState: () => ({ ...list.getState(), data: positioned }),
      };
      expect(
        renderedTailIsCurrent(mounted, positioned, "reader", {
          indexedRowCount: count,
          isCurrent: () => true,
        }),
      ).toBe(proven);
    },
  );

  it("proves no tail in a hidden chat, whose rows compute as visible", () => {
    const { list, rows, node } = fixture();
    onTestFinished(() => node.remove());
    node.setAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE, "chat-1");
    const proven = () =>
      renderedTailIsCurrent(list, rows, "reader", () => true);
    node.setAttribute("aria-hidden", "false");
    expect(proven()).toBe(true);
    node.setAttribute("aria-hidden", "true");
    expect(proven()).toBe(false);
  });

  it("proves a measured unavailable tail projected from the current window", () => {
    const base = windowOf({
      rowCount: 2,
      spans: [span(0, ["reader"])],
      skeleton: [skeletonEntry("reader"), skeletonEntry("tail")],
      skeletonComplete: true,
      invalidated: false,
    });
    const declared = {
      ...base,
      unavailableRowOrdinals: [1],
      unavailableRowIds: ["tail"],
    };
    const project = (window: typeof declared) =>
      transcriptListRows({
        splitLongTurns: false,
        oldHistory: null,
        window,
        rendered: [model("reader")],
      });
    const rows = project(declared);
    expect(rows[1]).toMatchObject({
      kind: "placeholder",
      key: "tail",
      unavailable: true,
    });
    const node = document.createElement("div");
    document.body.appendChild(node);
    const elements = rows.map(() => {
      const element = document.createElement("div");
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 400, 100),
      );
      node.appendChild(element);
      return element;
    });
    let renderedRows = rows;
    const list = {
      getScrollableNode: () => node,
      getState: () => ({
        data: renderedRows,
        indexByKey: (key: string) =>
          renderedRows.findIndex((row) => row.key === key),
        keyAtIndex: (index: number) => renderedRows[index].key,
        elementAtIndex: (index: number) => elements[index],
        sizeAtIndex: () => 100,
      }),
    };
    const current = (row: (typeof rows)[number]) =>
      row.kind === "hydrated"
        ? currentWindowCanProveRow(declared, declared, row)
        : row.kind === "placeholder" &&
          row.unavailable === true &&
          currentWindowCanProveUnavailable(declared, declared, row);
    expect(
      renderedTailIsCurrent(list, rows, "reader", {
        indexedRowCount: declared.rowCount,
        isCurrent: current,
      }),
    ).toBe(true);
    const invalidated = { ...declared, invalidated: true };
    expect(
      currentWindowCanProveUnavailable(invalidated, invalidated, {
        key: "tail",
        ordinal: 1,
      }),
    ).toBe(false);
    expect(
      currentWindowCanProveUnavailable(declared, declared, {
        key: "tail",
        ordinal: 0,
      }),
    ).toBe(false);
    const pendingWindow = {
      ...declared,
      unavailableRowIds: [],
      unavailableRowOrdinals: [],
    };
    const pending = project(pendingWindow);
    expect(pending[1]).not.toHaveProperty("unavailable", true);
    renderedRows = pending;
    expect(
      renderedTailIsCurrent(list, pending, "reader", {
        indexedRowCount: declared.rowCount,
        isCurrent: (row) =>
          row.kind === "hydrated" &&
          currentWindowCanProveRow(pendingWindow, pendingWindow, row),
      }),
    ).toBe(false);
    node.remove();
  });
  it("distinguishes replacement bodies even when their geometry is unchanged", () => {
    const original = { text: "same-size" };
    const replacement = { text: "same-size" };
    expect(renderedRowStamp(original)).toBe(renderedRowStamp(original));
    expect(renderedRowStamp(original)).not.toBe(renderedRowStamp(replacement));
  });
  it("checks only the mounted reading-to-tail range", () => {
    const { rows, list } = fixture();
    const isCurrent = vi.fn(() => true);
    expect(renderedTailIsCurrent(list, rows, "reader", isCurrent)).toBe(true);
    expect(isCurrent.mock.calls).toHaveLength(2);
  });

  it("accepts a measured host-declared unavailable tail while rejecting a pending placeholder", () => {
    const { rows, list } = fixture();
    rows[2].kind = "placeholder";
    Object.assign(rows[2], { unavailable: true });
    const unavailable = new Set(["tail"]);
    const isCurrent = (row: {
      readonly key: string;
      readonly kind: string;
    }): boolean => row.kind === "hydrated" || unavailable.has(row.key);
    expect(renderedTailIsCurrent(list, rows, "reader", isCurrent)).toBe(true);
    unavailable.clear();
    expect(renderedTailIsCurrent(list, rows, "reader", isCurrent)).toBe(false);
  });

  it("fails closed on a placeholder, stale row, unmounted tail or changed measurement", () => {
    const { rows, list, elements, sizes } = fixture();
    rows[2].kind = "placeholder";
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
    rows[2].kind = "hydrated";
    expect(
      renderedTailIsCurrent(list, rows, "reader", (row) => row.key !== "tail"),
    ).toBe(false);
    elements[2].remove();
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
    elements[1].parentElement?.appendChild(elements[2]);
    sizes[2] = 99;
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
  });

  it("rejects list data from a different commit even when keys and sizes agree", () => {
    const { rows, list } = fixture();
    const staleList = {
      ...list,
      getState: () => ({
        ...list.getState(),
        data: rows.map((row) => ({ ...row })),
      }),
    };
    expect(renderedTailIsCurrent(staleList, rows, "reader", () => true)).toBe(
      false,
    );
  });

  it("rejects hidden and zero-height rows even if their cached size agrees", () => {
    const { rows, list, elements, sizes } = fixture();
    elements[2].style.visibility = "hidden";
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
    elements[2].style.visibility = "visible";
    vi.spyOn(elements[2], "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 0),
    );
    sizes[2] = 0;
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
  });

  it("rejects an unresolved image without reserved dimensions", () => {
    const { rows, list, elements } = fixture();
    const image = document.createElement("img");
    const complete = vi.spyOn(image, "complete", "get").mockReturnValue(false);
    elements[2].appendChild(image);
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
    image.width = 20;
    image.height = 20;
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(true);
    image.setAttribute("data-chat-image-unreserved", "");
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
    complete.mockReturnValue(true);
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(true);
  });

  it("rejects the actual syncing image placeholder when its dimensions are unknown", () => {
    const { rows, list, elements } = fixture();
    const loading = render(
      createElement(AttachmentImageLoading, {
        label: "Waiting for image sync",
        fullWidth: false,
        width: null,
        height: null,
      }),
      { container: elements[2] },
    );
    onTestFinished(loading.unmount);
    expect(loading.getByRole("status").textContent).toBe(
      "Waiting for image sync",
    );
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(false);
    loading.rerender(
      createElement(AttachmentImageLoading, {
        label: "Waiting for image sync",
        fullWidth: false,
        width: 400,
        height: 200,
      }),
    );
    expect(renderedTailIsCurrent(list, rows, "reader", () => true)).toBe(true);
  });
});
