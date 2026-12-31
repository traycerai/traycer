import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import {
  CommentMentionPortal,
  MentionSuggestionList,
} from "../collaborator-mention-suggestion";

function MountedMentionPortal(props: { readonly inert: boolean }) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: "<p>Comment text</p>",
    editorProps: {
      attributes: { "data-testid": "comment-editor" },
    },
  });

  return (
    <>
      <EditorContent editor={editor} />
      <CommentMentionPortal
        editor={editor}
        inert={props.inert}
        items={[{ userId: "u1", displayName: "Alice", email: "a@x.io" }]}
        command={() => undefined}
        getReferenceClientRect={() => new DOMRect(0, 0, 0, 0)}
      />
    </>
  );
}

afterEach(() => cleanup());

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("CommentMentionPortal pane routing (HIGH3)", () => {
  // Exercise the production portal owner with an attached Tiptap view. The
  // presentational list alone does not install the editor attachment or pane
  // portal context used by a real comment composer. The mention list is
  // wrapped so the composer can make it inert while interaction is blocked.
  it("stays under the pane portal host and follows the interaction-blocked state", async () => {
    const queryClient = new QueryClient();
    const pane = (inert: boolean) => (
      <SurfacePresentationBoundary visible focused>
        <QueryClientProvider client={queryClient}>
          <MountedMentionPortal inert={inert} />
        </QueryClientProvider>
      </SurfacePresentationBoundary>
    );
    const view = render(pane(false));
    const editorContent = await screen.findByTestId("comment-editor");
    expect(editorContent.isConnected).toBe(true);

    const panePortalHost = document.querySelector(
      "[data-slot='pane-portal-host']",
    );
    if (!(panePortalHost instanceof HTMLElement))
      throw new Error("Pane portal host is missing");
    const paneQueries = within(panePortalHost);
    const list = await paneQueries.findByRole("listbox");
    await waitFor(() =>
      expect(list.closest("[data-slot='pane-portal-host']")).toBe(
        panePortalHost,
      ),
    );
    const inertBoundary = list.parentElement;
    expect(inertBoundary).not.toBeNull();
    expect(inertBoundary).not.toBe(panePortalHost);
    expect(inertBoundary?.parentElement).toBe(panePortalHost);
    expect(inertBoundary?.hasAttribute("inert")).toBe(false);

    view.rerender(pane(true));
    await waitFor(() =>
      expect(inertBoundary?.hasAttribute("inert")).toBe(true),
    );
    expect(await paneQueries.findByRole("listbox")).toBe(list);

    view.rerender(pane(false));
    await waitFor(() =>
      expect(inertBoundary?.hasAttribute("inert")).toBe(false),
    );
    expect(await paneQueries.findByRole("listbox")).toBe(list);
  });
});

describe("MentionSuggestionList", () => {
  it("inserts a suggestion only for the primary mouse button", async () => {
    const command = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MentionSuggestionList
          items={[{ userId: "u1", displayName: "Alice", email: "a@x.io" }]}
          command={command}
          getReferenceClientRect={null}
        />
      </QueryClientProvider>,
    );
    const suggestion = await screen.findByRole("option", { name: /Alice/ });

    fireEvent.mouseDown(suggestion, { button: 2 });
    fireEvent.mouseDown(suggestion, { button: 1 });
    expect(command).not.toHaveBeenCalled();
    fireEvent.mouseDown(suggestion, { button: 0 });
    expect(command).toHaveBeenCalledExactlyOnceWith({
      id: "u1",
      label: "Alice",
    });
  });

  it("renders the empty state instead of crashing when items is empty", async () => {
    // Regression: the scroll-into-view effect indexed itemRefs with a
    // `=== null` guard, but an empty `items` array never populates any
    // itemRefs slot, so the ref there is `undefined` - `undefined` !==
    // `null`, so the guard didn't catch it and `undefined.scrollIntoView`
    // threw during commit, crashing before the empty state could render.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MentionSuggestionList
          items={[]}
          command={vi.fn()}
          getReferenceClientRect={null}
        />
      </QueryClientProvider>,
    );
    await flush();

    expect(screen.getByText("No matching collaborators")).toBeTruthy();
  });
});
