import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import type { ConfirmDestructiveDialogProps } from "@/components/ui/confirm-destructive-dialog";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  setGivenPlaces,
  useListeningAgentsStore,
} from "@/stores/task-bots/listening-agents-store";
import { givenPlace } from "@/stores/task-bots/__tests__/given-place-fixture";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

const dialogRuntime = vi.hoisted(() => {
  const node = (id: string, type: "chat", parentId: string | null) => ({
    id,
    parentId,
    title: id,
    type,
    status: null,
    createdAt: 0,
    updatedAt: 0,
  });
  return {
    state: {
      chatRecordListAuthoritative: true,
      // "agent-root" is a thread of the bot Reviewer.
      chats: {
        allIds: [],
        byId: {
          "bot-reviewer": { id: "bot-reviewer", title: "Reviewer" },
          "agent-root": { id: "agent-root", threadOf: "bot-reviewer" },
        },
      },
      tree: {
        rootIds: ["agent-root"],
        childrenByParent: {
          "agent-root": ["nested-chat"],
          "nested-chat": ["nested-terminal"],
        },
        nodeById: {
          "agent-root": node("agent-root", "chat", null),
          "nested-chat": node("nested-chat", "chat", "agent-root"),
          "nested-terminal": node("nested-terminal", "chat", "nested-chat"),
        },
      },
    },
    blockedReason: null as string | null,
    errorAfterFailure:
      "Deleted 0 of 3 agents; stopped at “agent-root”: deletion failed.",
    failure: null as Error | null,
    deleteSubtree: vi.fn((_nodeId: string, _confirmedIds: readonly string[]) =>
      Promise.resolve(true),
    ),
  };
});

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: <T,>(
    selector: (
      state: Pick<OpenEpicState, "tree" | "chatRecordListAuthoritative">,
    ) => T,
  ): T => selector(dialogRuntime.state),
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  // A task with no bots in it: the nested delete records the bots it takes as
  // leaving, and takes none here.
  useOpenEpicHandle: () => ({
    epicId: "epic-1",
    store: {
      getState: () => ({
        ...dialogRuntime.state,
        chats: { allIds: [], byId: {} },
        artifacts: { allIds: [], byId: {} },
        deletedArtifacts: { allIds: [], byId: {} },
        chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
      }),
      subscribe: () => () => undefined,
    },
  }),
}));

vi.mock("@/hooks/epic/use-epic-delete-agent-subtree", () => ({
  useEpicDeleteAgentSubtree: () => {
    const [error, setError] = useState<Error | null>(null);
    return {
      deleteSubtree: async (
        nodeId: string,
        confirmedIds: readonly string[],
        _recheck: null,
      ) => {
        const deleted = await dialogRuntime.deleteSubtree(nodeId, confirmedIds);
        if (!deleted) {
          setError(
            dialogRuntime.failure ?? new Error(dialogRuntime.errorAfterFailure),
          );
        }
        return {
          complete: deleted,
          deletedIds: new Set(deleted ? confirmedIds : []),
        };
      },
      mutation: {
        isPending: false,
        error,
        reset: () => setError(null),
      },
    };
  },
}));

vi.mock("@/hooks/epic/use-agent-subtree-delete-blocker", () => ({
  useAgentSubtreeDeleteBlocker: () =>
    dialogRuntime.blockedReason ??
    (!dialogRuntime.state.chatRecordListAuthoritative
      ? "Nested agents are still loading."
      : null),
}));

function dialogProps(
  overrides: Partial<ConfirmDestructiveDialogProps> & {
    readonly nodeId?: string;
  },
): ConfirmDestructiveDialogProps & { readonly nodeId: string } {
  return {
    nodeId: "agent-root",
    open: true,
    onOpenChange: vi.fn(),
    title: "Delete agent?",
    description: "This action cannot be undone.",
    cascadeSummary: null,
    actionLabel: "Delete",
    isPending: false,
    blockedReason: null,
    onConfirm: vi.fn(),
    ...overrides,
  };
}

describe("AgentDeleteConfirmDialog", () => {
  afterEach(() => {
    cleanup();
    useListeningAgentsStore.setState({ given: new Map() });
  });

  beforeEach(() => {
    dialogRuntime.state.chatRecordListAuthoritative = true;
    dialogRuntime.blockedReason = null;
    dialogRuntime.failure = null;
    dialogRuntime.deleteSubtree.mockReset();
    dialogRuntime.deleteSubtree.mockResolvedValue(true);
  });

  it("defaults to the existing single-agent delete and resets the choice after closing", () => {
    const props = dialogProps({});
    const { rerender } = render(<AgentDeleteConfirmDialog {...props} />);
    const checkbox = screen.getByRole("checkbox", {
      name: "Also delete all 2 nested agents",
    });

    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("true");

    rerender(<AgentDeleteConfirmDialog {...props} open={false} />);
    rerender(<AgentDeleteConfirmDialog {...props} open />);

    expect(
      screen
        .getByRole("checkbox", { name: "Also delete all 2 nested agents" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(props.onConfirm).toHaveBeenCalledOnce();
    expect(dialogRuntime.deleteSubtree).not.toHaveBeenCalled();
  });

  it.each<{
    readonly place: Parameters<typeof givenPlace>[1];
    readonly said: string;
  }>([
    {
      place: {
        name: "#sentry-alerts",
        level: "everything",
        posts: { count: 214, more: false },
      },
      said: "Reviewer gets everything in #sentry-alerts, 214 posts in 24 h.",
    },
    {
      place: { name: "#eng", level: "mentions", posts: null },
      said: "Reviewer gets mentions in #eng.",
    },
  ])("says first what the bot takes back: $said", ({ place, said }) => {
    setGivenPlaces("bot-reviewer", "slack", [givenPlace("agent-root", place)]);
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);

    expect(
      screen.getByText(`${said} This action cannot be undone.`),
    ).not.toBeNull();
  });

  it("adds what a nested agent hears only once nested agents are deleted too", () => {
    setGivenPlaces("bot-reviewer", "slack", [
      givenPlace("nested-chat", {
        name: "#eng",
        level: "mentions",
        posts: null,
      }),
    ]);
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    expect(screen.getByText("This action cannot be undone.")).not.toBeNull();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Also delete all 2 nested agents" }),
    );

    expect(
      screen.getByText(
        "Reviewer gets mentions in #eng. This will delete 1 agent and 2 nested agents. This action cannot be undone.",
      ),
    ).not.toBeNull();
  });

  it("uses the confirmed subtree snapshot only when the checkbox is checked", async () => {
    const props = dialogProps({});
    render(<AgentDeleteConfirmDialog {...props} />);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Also delete all 2 nested agents" }),
    );

    expect(
      screen.getByText(
        "This will delete 1 agent and 2 nested agents. This action cannot be undone.",
      ),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete 3 agents" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete 3 agents" }));

    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
    expect(dialogRuntime.deleteSubtree).toHaveBeenCalledWith("agent-root", [
      "nested-terminal",
      "nested-chat",
      "agent-root",
    ]);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and shows the mutation error when subtree deletion fails", async () => {
    dialogRuntime.deleteSubtree.mockResolvedValue(false);
    const props = dialogProps({});
    render(<AgentDeleteConfirmDialog {...props} />);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Also delete all 2 nested agents" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete 3 agents" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      dialogRuntime.errorAfterFailure,
    );
    expect(props.onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("shows no error for a deletion whose sign-in ended once another account is signed in", async () => {
    dialogRuntime.deleteSubtree.mockResolvedValue(false);
    dialogRuntime.failure = new SettingsSaveSignInEndedError(
      "epic.deleteChat",
      { shows: () => false, hold: () => undefined },
      "Couldn't confirm deletion.",
      null,
    );
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Also delete all 2 nested agents" }),
    );
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Delete 3 agents" }));
      return Promise.resolve();
    });

    expect(dialogRuntime.deleteSubtree).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not claim a descendant count while the chat record list is still unknown", () => {
    dialogRuntime.state.chatRecordListAuthoritative = false;
    const props = dialogProps({});
    render(<AgentDeleteConfirmDialog {...props} />);

    expect(
      screen
        .getByRole("checkbox", { name: "Also delete all nested agents" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText("Nested agents are still loading.")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("disables the subtree option and names the busy descendant while keeping single delete available", () => {
    dialogRuntime.blockedReason =
      "“nested-terminal” is working. Stop it first.";
    const props = dialogProps({});
    render(<AgentDeleteConfirmDialog {...props} />);

    expect(
      screen
        .getByRole("checkbox", { name: "Also delete all 2 nested agents" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByTestId("agent-subtree-blocked-reason").textContent).toBe(
      dialogRuntime.blockedReason,
    );
    expect(
      screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled"),
    ).toBe(false);
  });
});
