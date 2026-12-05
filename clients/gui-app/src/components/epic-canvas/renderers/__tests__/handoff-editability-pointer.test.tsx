import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { EditorContent } from "@tiptap/react";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { ArtifactToolbar } from "@/editor-core/toolbar/artifact-toolbar";

function paragraph(value: string) {
  const block = new Y.XmlElement("paragraph");
  if (value !== "") block.insert(0, [new Y.XmlText(value)]);
  return block;
}
function body(...values: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, values.map(paragraph));
  return { doc, fragment, awareness: new Awareness(doc) };
}
async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  const registration: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    registration.current = value;
    return () => {
      registration.current = null;
    };
  };
  const user = { name: "Synthetic", color: "#112233" };
  const hook = renderHook(
    ({ binding }) =>
      useCollabTileEditor({
        ...binding,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
        registerHandoff,
      }),
    { initialProps: { binding: first } },
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null || registration.current === null)
    throw new Error("Missing editor");
  return { hook, editor, registration, handoff: registration.current };
}

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContext } from "@tiptap/react";
import { ThreadAnchorHoverPopover } from "@/components/comments/thread-anchor-hover-popover";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";

function event(name: string, props: Record<string, unknown>) {
  const event = new Event(name, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(props))
    Object.defineProperty(event, key, { value });
  return event;
}

it("cancels an in-progress wireframe preview resize on an identical handoff", async () => {
  const initial = body();
  const next = body();
  for (const binding of [initial, next]) {
    const wireframe = new Y.XmlElement("uiPreviewBlock");
    wireframe.setAttribute("title", "Synthetic preview");
    wireframe.setAttribute("htmlContent", "<p>Synthetic text</p>");
    binding.fragment.insert(0, [wireframe]);
  }
  const { hook, editor, handoff } = await open(initial);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>
    </QueryClientProvider>,
  );
  try {
    const slider = await view.findByRole("slider", { name: "Resize preview" });
    const host = slider.parentElement;
    if (host === null || host.querySelector("iframe") === null)
      throw new Error("Missing synthetic frame");
    fireEvent(
      slider,
      event("pointerdown", { pointerId: 1, button: 0, clientY: 300 }),
    );
    fireEvent(slider, event("pointermove", { pointerId: 1, clientY: 350 }));
    expect(slider.getAttribute("data-dragging")).toBe("true");
    expect(slider.getAttribute("aria-valuenow")).toBe("290");
    expect(handoff.drain()).toBe(true);
    const proposal = handoff.prepareInstall(next);
    if (proposal === null) throw new Error("Missing proposal");
    act(() => proposal.install());
    expect(view.getByRole("slider", { name: "Resize preview" })).toBe(slider);
    fireEvent(slider, event("pointermove", { pointerId: 1, clientY: 400 }));
    expect([
      slider.getAttribute("data-dragging"),
      slider.getAttribute("aria-valuenow"),
    ]).toEqual(["false", "240"]);
  } finally {
    view.unmount();
    hook.unmount();
    initial.doc.destroy();
    next.doc.destroy();
  }
});

it.each(["pending", "open"] as const)(
  "clears a %s comment hover using the shared handoff",
  async (phase) => {
    const initial = body("Synthetic anchor");
    const next = body("Synthetic anchor");
    const epicId = "synthetic-review-epic";
    const artifactId = "synthetic-review-artifact";
    const threadId = "synthetic-review-thread";
    for (const binding of [initial, next]) {
      const block = binding.fragment.get(0);
      if (!(block instanceof Y.XmlElement)) throw new Error("Missing block");
      const text = block.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
      text.format(0, text.length, { threadAnchor: { threadId } });
    }
    const { hook, editor, handoff } = await open(initial);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContent editor={editor} />
        <ThreadAnchorHoverPopover
          hostClient={null}
          epicId={epicId}
          artifactId={artifactId}
          artifactType="spec"
          laneThreads={[
            {
              threadId,
              resolved: false,
              createdAt: 1,
              comments: [],
              data: {
                createdByUserId: "synthetic",
                quotedText: "Synthetic anchor",
              },
            },
          ]}
          laneDroppedAt={null}
          editor={editor}
          resolvedThreadIds={new Set()}
          onActivateThread={() => undefined}
        />
      </QueryClientProvider>,
    );
    try {
      const anchor = editor.view.dom.querySelector("[data-thread-id]");
      if (!(anchor instanceof HTMLElement))
        throw new Error("Missing synthetic mark");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      fireEvent(anchor, event("pointerover", { pointerType: "mouse" }));
      if (phase === "open") {
        act(() => {
          vi.advanceTimersByTime(301);
        });
        expect(useCommentThreadsStore.getState().hoverByEpicId[epicId]).toBe(
          threadId,
        );
      } else {
        expect(
          useCommentThreadsStore.getState().hoverByEpicId[epicId] ?? null,
        ).toBeNull();
      }
      expect(handoff.drain()).toBe(true);
      const proposal = handoff.prepareInstall(next);
      if (proposal === null) throw new Error("Missing proposal");
      act(() => proposal.install());
      expect(editor.view.dom.contains(anchor)).toBe(true);
      act(() => {
        vi.advanceTimersByTime(301);
      });
      expect(
        useCommentThreadsStore.getState().hoverByEpicId[epicId] ?? null,
      ).toBeNull();
    } finally {
      vi.useRealTimers();
      view.unmount();
      hook.unmount();
      initial.doc.destroy();
      next.doc.destroy();
    }
  },
);

it("retires formatting buttons on a real editable-to-viewer flip and prevents local Yjs writes", async () => {
  const first = body("Alpha target");
  const quoteAction = { onStart: () => undefined };
  function Fixture({ editable }: { editable: boolean }) {
    const editor = useCollabTileEditor({
      ...first,
      editable,
      user: { name: "Synthetic", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    });
    return editor === null ? null : (
      <>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={null}
          quoteAction={quoteAction}
          suppressBubbleMenu={false}
        />
        <button
          onClick={() => {
            editor.view.focus();
            editor.commands.setTextSelection({ from: 1, to: 6 });
          }}
        >
          Select synthetic text
        </button>
      </>
    );
  }
  const view = render(<Fixture editable />);
  try {
    const select = await view.findByRole("button", {
      name: "Select synthetic text",
    });
    fireEvent.click(select);
    const bold = await view.findByRole("button", { name: "Bold" });
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    const before = first.fragment.toJSON();
    view.rerender(<Fixture editable={false} />);
    const pm = view.container.querySelector(".ProseMirror");
    expect(pm?.getAttribute("contenteditable")).toBe("false");
    if (bold.isConnected) fireEvent.click(bold);
    expect({
      buttonConnected: bold.isConnected,
      body: first.fragment.toJSON(),
    }).toEqual({ buttonConnected: false, body: before });
  } finally {
    view.unmount();
    first.doc.destroy();
  }
});
