import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { extractUserMentionIds } from "@traycer/protocol/notifications/comment-notification-utils";
import { createAppQueryClient } from "@/lib/query-client";
import { CommentComposer } from "@/components/comments/comment-composer";
import {
  composerEditorAt,
  typeIntoEditor,
} from "./comment-submit-test-support";

vi.mock("@/hooks/comments/use-mention-collaborators", () => {
  const people = [
    { userId: "u-ada", displayName: "Ada Lee", email: "ada@example.test" },
    { userId: "u-bo", displayName: "Bo Kim", email: "bo@example.test" },
  ];
  return { useMentionCollaboratorsForClient: () => people };
});

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = createAppQueryClient();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function renderComposer(initialContent: JsonContent | null) {
  const onSubmit = vi.fn<(content: JsonContent) => Promise<void>>(() =>
    Promise.resolve(),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <CommentComposer
        epicId="epic-1"
        hostClient={null}
        initialContent={initialContent}
        placeholder="Write a comment"
        focusOnMount={false}
        submitLabel="Comment"
        isPending={false}
        onSubmit={onSubmit}
        onCancel={null}
        leadingActions={null}
        className={undefined}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Comment" });
  return onSubmit;
}

function submit(): void {
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
}

function savedComment(attrs: Record<string, string>): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "ask " },
          { type: "mention", attrs },
        ],
      },
    ],
  };
}

describe("<CommentComposer /> mentions", () => {
  it.each([
    {
      how: "the mouse",
      pick: (option: HTMLElement) => fireEvent.mouseDown(option),
    },
    {
      how: "Enter",
      pick: () =>
        fireEvent.keyDown(composerEditorAt(0).view.dom, { key: "Enter" }),
    },
  ])("names a person picked from the list with $how", async ({ pick }) => {
    const onSubmit = await renderComposer(null);
    // A pick moves the page's selection, which only a focused box has.
    act(() => composerEditorAt(0).view.focus());
    typeIntoEditor(composerEditorAt(0), "@ad");

    pick(await screen.findByRole("option", { name: /Ada Lee/ }));
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(extractUserMentionIds(onSubmit.mock.calls[0][0])).toEqual(["u-ada"]);
  });

  it("still names the person after a saved comment is edited", async () => {
    const onSubmit = await renderComposer(
      savedComment({ id: "u-ada", label: "Ada Lee", contextType: "user" }),
    );
    typeIntoEditor(composerEditorAt(0), "please ");
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(extractUserMentionIds(onSubmit.mock.calls[0][0])).toEqual(["u-ada"]);
  });

  it("keeps an older mention that says no kind, without naming anyone", async () => {
    const onSubmit = await renderComposer(
      savedComment({ id: "u-ada", label: "Ada Lee" }),
    );
    typeIntoEditor(composerEditorAt(0), "please ");
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const sent = onSubmit.mock.calls[0][0];
    expect(extractUserMentionIds(sent)).toEqual([]);
    expect(
      sent.content?.[0].content?.find((node) => node.type === "mention")?.attrs,
    ).toMatchObject({ id: "u-ada", label: "Ada Lee" });
  });

  it("names nobody for a name typed out without picking it", async () => {
    const onSubmit = await renderComposer(null);
    typeIntoEditor(composerEditorAt(0), "@Ada Lee");
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(extractUserMentionIds(onSubmit.mock.calls[0][0])).toEqual([]);
  });
});
