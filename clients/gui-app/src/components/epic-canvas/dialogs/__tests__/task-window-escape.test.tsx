import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubagentChatView } from "@/components/chat/subagent-chat-view";
import { TaskWindowFrame } from "@/components/epic-canvas/dialogs/task-window-frame";
import { TaskMoveSurfaceLayer } from "@/components/task-move/task-move-moving";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";

afterEach(cleanup);

const PROGRESS = (
  <>
    <DialogTitle>Task progress</DialogTitle>
    <DialogDescription>In progress</DialogDescription>
  </>
);

// The window a task shows while it migrates or moves covers that task alone, yet
// it is always the top dismissable layer: an Escape elsewhere is not its own.
describe("an Escape while a task shows its window", () => {
  it.each([
    {
      doing: "migrating",
      taskWindow: (
        <TaskWindowFrame tabId="task" open view="progress" onEscape={null}>
          {PROGRESS}
        </TaskWindowFrame>
      ),
    },
    {
      doing: "being moved",
      taskWindow: <TaskMoveSurfaceLayer>{PROGRESS}</TaskMoveSurfaceLayer>,
    },
  ])(
    "steps a chat beside the task back out of a subagent conversation, the task $doing",
    ({ taskWindow }) => {
      const close = vi.fn();
      render(
        <>
          {taskWindow}
          <SubagentChatView
            drillIn={{ openId: "a-subagent", open: vi.fn(), close }}
            messages={[]}
            bottomInset={0}
            scrollRef={createRef<HTMLDivElement>()}
            transcriptRef={createRef<HTMLElement>()}
          />
        </>,
      );
      const conversation = screen.getByTestId("subagent-chat-view");
      conversation.focus();

      fireEvent.keyDown(conversation, { key: "Escape" });

      expect(close).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      where: "from a button in it",
      takeFocus: () => screen.getByRole("button", { name: "Retry" }).focus(),
    },
    {
      where: "with nothing focused",
      takeFocus: () => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      },
    },
  ])("is the migration window's $where", ({ takeFocus }) => {
    const onEscape = vi.fn();
    render(
      <TaskWindowFrame tabId="task" open view={null} onEscape={onEscape}>
        {PROGRESS}
        <button type="button">Retry</button>
      </TaskWindowFrame>,
    );
    takeFocus();

    const wasLeftToOthers = fireEvent.keyDown(
      document.activeElement ?? document.body,
      { key: "Escape" },
    );

    expect(onEscape).toHaveBeenCalledOnce();
    expect(wasLeftToOthers).toBe(false);
  });
});
