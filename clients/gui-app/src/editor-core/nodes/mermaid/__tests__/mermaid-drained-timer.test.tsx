import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, EditorContext } from "@tiptap/react";
import { EditorView } from "@uiw/react-codemirror";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";
import { readArtifactDocument } from "@/editor-core/read-artifact-document";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";

import { renderMermaidSvg, subscribeMermaidTheme } from "../mermaid-service";

vi.mock("@/editor-core/nodes/mermaid/mermaid-service", () => ({
  deriveMermaidAriaLabel: () => "Diagram",
  deriveMermaidErrorMessage: () => "Error",
  ensureMermaidReady: () => Promise.resolve(),
  parseMermaid: () => Promise.resolve(),
  renderMermaidSvg: vi.fn(() => Promise.resolve({ svg: "<svg/>" })),
  subscribeMermaidTheme: vi.fn(() => () => {}),
}));

function body(codes: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(
    0,
    codes.map((code) => {
      const element = new Y.XmlElement("mermaidBlock");
      element.setAttribute("code", code);
      return element;
    }),
  );
  if (codes.length === 0) {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("Synthetic replacement paragraph")]);
    fragment.insert(0, [paragraph]);
  }
  return { doc, fragment, awareness: new Awareness(doc) };
}

async function mount(first: CollaborationBinding, clock: "real" | "fake") {
  const user = { name: "Synthetic", color: "#112233" };
  const handoff: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    handoff.current = value;
    return () => {
      handoff.current = null;
    };
  };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...first,
      editable: true,
      user,
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
      registerHandoff,
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null || handoff.current === null)
    throw new Error("Missing editor");
  if (clock === "fake")
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
      ],
    });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>
    </QueryClientProvider>,
  );
  if (clock === "fake") await act(() => vi.advanceTimersByTimeAsync(0));
  return { hook, editor, view, handoff: handoff.current };
}

async function open(first: CollaborationBinding) {
  const { hook, editor, view, handoff } = await mount(first, "real");
  const trigger = await view.findByRole("button", { name: "Edit source" });
  fireEvent.click(trigger);
  const content = await waitFor(() => {
    const content = view.container.querySelector(".cm-content");
    if (!(content instanceof HTMLElement)) throw new Error("Missing source");
    return content;
  });
  const source = EditorView.findFromDOM(content);
  if (source === null) throw new Error("Missing source view");
  return { hook, editor, source, view, handoff };
}

it("cancels an already drained source timer when ordinary reconciliation reuses the node view", async () => {
  const first = body(["graph OLD"]);
  const next = body(["graph NEW", "graph OLD!"]);
  const { hook, source, editor, handoff, view } = await open(first);
  try {
    vi.useFakeTimers();
    act(() => {
      source.dispatch({
        changes: { from: source.state.doc.length, insert: "!" },
      });
    });
    expect(first.fragment.toJSON()).not.toContain("OLD!");
    const changes: Uint8Array[] = [];
    let outgoingAfterDrain = "";
    let writesAfterInstall = -1;
    next.doc.on("update", (update) => changes.push(update));
    act(() => {
      expect(handoff.drain()).toBe(true);
      expect(first.fragment.toJSON()).toContain("OLD!");
      outgoingAfterDrain = first.fragment.toJSON();
      const proposal = handoff.prepareInstall(next);
      if (proposal === null) throw new Error("Missing preparation");
      proposal.install();
      writesAfterInstall = changes.length;
      expect(source.contentDOM.isConnected).toBe(true);
      expect(editor.state.doc.firstChild?.attrs.code).toBe("graph NEW");
      vi.advanceTimersByTime(400);
    });
    const codes = [];
    for (const child of next.fragment.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === "mermaidBlock")
        codes.push(child.getAttribute("code"));
    }
    expect({ writes: changes.length, codes }).toEqual({
      writes: 1,
      codes: ["graph NEW", "graph OLD!"],
    });
    expect(writesAfterInstall).toBe(1);
    expect(first.fragment.toJSON()).toBe(outgoingAfterDrain);
    expect(
      editor.state.doc.eq(
        readArtifactDocument(next.fragment, editor.schema, {
          omitElements: new Set(),
          trackNode: undefined,
        }),
      ),
    ).toBe(true);
  } finally {
    view.unmount();
    hook.unmount();
    vi.useRealTimers();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it.each([
  ["picture", "after the edit"],
  ["parse error", "after the edit"],
  ["picture", "in the same update"],
  ["parse error", "in the same update"],
])(
  "discards a saved diagram's %s when it settles %s",
  async (outcome, timing) => {
    const first = body(["graph TD; A-->B"]);
    const node = first.fragment.get(0);
    if (!(node instanceof Y.XmlElement)) throw new Error("Missing graph");
    const draw = vi.mocked(renderMermaidSvg);
    draw.mockReset();
    const pending = Promise.withResolvers<{ svg: string }>();
    draw
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ svg: "<svg><text>latest</text></svg>" });
    const { hook, view } = await mount(first, "fake");
    try {
      await act(() => vi.advanceTimersByTimeAsync(16));
      expect(draw).toHaveBeenCalledWith("graph TD; A-->B");
      const edit = () => node.setAttribute("code", "graph TD; B-->C");
      if (timing === "after the edit") {
        await act(async () => {
          edit();
          await vi.advanceTimersByTimeAsync(0);
        });
      }
      await act(async () => {
        if (outcome === "picture")
          pending.resolve({ svg: "<svg><text>stale</text></svg>" });
        else pending.reject(new Error("Invalid diagram"));
        if (timing === "in the same update") {
          // Stage the result, then edit before React commits it.
          await pending.promise.catch(() => {});
          edit();
        }
      });
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(view.queryByText("stale")).toBeNull();
      expect(view.queryByText("Mermaid parse error")).toBeNull();
      act(() => node.setAttribute("code", "graph TD; B-->D"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(499);
      });
      expect(draw).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(draw).toHaveBeenLastCalledWith("graph TD; B-->D");
      expect(view.queryByText("latest")).not.toBeNull();
    } finally {
      view.unmount();
      hook.unmount();
      vi.useRealTimers();
      first.doc.destroy();
    }
  },
);

it("debounces a new empty diagram even though the editor seeds a placeholder", async () => {
  const first = body([""]);
  const draw = vi.mocked(renderMermaidSvg);
  draw.mockClear();
  const { hook, view } = await mount(first, "fake");
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(draw).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(draw).toHaveBeenCalledWith("graph TD\n  A --> B");
  } finally {
    view.unmount();
    hook.unmount();
    vi.useRealTimers();
    first.doc.destroy();
  }
});

it("starts one saved diagram per frame and removes a superseded draw before its first frame", async () => {
  const first = body(["graph TD; A-->B", "graph TD; C-->D", "graph TD; E-->F"]);
  const middle = first.fragment.get(1);
  if (!(middle instanceof Y.XmlElement)) throw new Error("Missing graph");
  const draw = vi.mocked(renderMermaidSvg);
  draw.mockClear();
  const { hook, view } = await mount(first, "fake");
  try {
    act(() => middle.setAttribute("code", "graph TD; C-->X"));
    await act(() => vi.advanceTimersByTimeAsync(16));
    expect(draw).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(16));
    // The editor can mount the other two portals in either order.
    expect(draw.mock.calls.map(([code]) => code).sort()).toEqual([
      "graph TD; A-->B",
      "graph TD; E-->F",
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(draw).toHaveBeenLastCalledWith("graph TD; C-->X");
  } finally {
    view.unmount();
    hook.unmount();
    vi.useRealTimers();
    first.doc.destroy();
  }
});

it("keeps a finished picture through the debounce and shows the spinner while redrawing", async () => {
  const first = body(["graph TD; A-->B"]);
  const node = first.fragment.get(0);
  if (!(node instanceof Y.XmlElement)) throw new Error("Missing graph");
  const pending = Promise.withResolvers<{ svg: string }>();
  const draw = vi.mocked(renderMermaidSvg);
  draw
    .mockResolvedValueOnce({ svg: "<svg><text>first</text></svg>" })
    .mockReturnValueOnce(pending.promise);
  const { hook, view } = await mount(first, "fake");
  try {
    await act(() => vi.advanceTimersByTimeAsync(16));
    const picture = view.getByText("first");
    const download = () => view.getByRole("button", { name: "Download PNG" });
    expect(download().hasAttribute("disabled")).toBe(false);
    act(() => node.setAttribute("code", "graph TD; A-->C"));
    await act(() => vi.advanceTimersByTimeAsync(499));
    expect(view.queryByText("first")).toBe(picture);
    expect(download().hasAttribute("disabled")).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(draw).toHaveBeenLastCalledWith("graph TD; A-->C");
    expect(view.queryByText("first")).toBeNull();
    expect(
      view.container.querySelector(".tc-node-block__skeleton"),
    ).not.toBeNull();
    await act(async () => {
      pending.resolve({ svg: "<svg><text>second</text></svg>" });
      await pending.promise;
    });
    expect(view.queryByText("second")).not.toBeNull();
    expect(download().hasAttribute("disabled")).toBe(false);
  } finally {
    view.unmount();
    hook.unmount();
    vi.useRealTimers();
    first.doc.destroy();
  }
});

it("keeps the spinner and disables Download when the theme changes in the same update as a completed draw", async () => {
  const first = body(["graph TD; A-->B"]);
  const old = Promise.withResolvers<{ svg: string }>();
  const next = Promise.withResolvers<{ svg: string }>();
  const draw = vi.mocked(renderMermaidSvg);
  draw
    .mockClear()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(next.promise);
  const { hook, view } = await mount(first, "fake");
  try {
    await act(() => vi.advanceTimersByTimeAsync(16));
    expect(draw).toHaveBeenCalledTimes(1);
    const changeTheme = vi.mocked(subscribeMermaidTheme).mock.lastCall?.[0];
    if (!changeTheme) throw new Error("Missing theme listener");
    await act(async () => {
      old.resolve({ svg: "<svg><text>old theme</text></svg>" });
      await old.promise;
      changeTheme();
    });
    expect(draw).toHaveBeenCalledTimes(2);
    expect(view.queryByText("old theme")).toBeNull();
    expect(
      view.container.querySelector(".tc-node-block__skeleton"),
    ).not.toBeNull();
    const download = view.getByRole("button", { name: "Download PNG" });
    expect(download.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      next.resolve({ svg: "<svg><text>new theme</text></svg>" });
      await next.promise;
    });
    expect(view.queryByText("new theme")).not.toBeNull();
    expect(download.hasAttribute("disabled")).toBe(false);
  } finally {
    view.unmount();
    hook.unmount();
    vi.useRealTimers();
    first.doc.destroy();
  }
});
