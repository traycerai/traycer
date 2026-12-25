import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import type { ConfirmDestructiveDialogProps } from "@/components/ui/confirm-destructive-dialog";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  setGivenPlaces,
  useListeningAgentsStore,
} from "@/stores/task-bots/listening-agents-store";
import { givenPlace } from "@/stores/task-bots/__tests__/given-place-fixture";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  BOT_OWNER,
  createRulesServer,
  githubRule,
  IN_USE_LIST,
  receivedBinding,
  rulesQueryClient,
  webhookRule,
  type RulesServer,
} from "@/components/task-bots/__tests__/bot-rules-test-support";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";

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
      state: Pick<
        OpenEpicState,
        "tree" | "chatRecordListAuthoritative" | "chats" | "chatMigration"
      >,
    ) => T,
  ): T =>
    selector({
      ...dialogRuntime.state,
      chats: CHATS_SLICE,
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    }),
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

/** "agent-root" is a thread of the bot; the rows under it were started by it. */
const CHATS: ReadonlyArray<ChatProjection> = [
  chatProjection("bot", {
    title: "On-call",
    userId: BOT_OWNER,
    chatKind: "bot",
  }),
  chatProjection("agent-root", {
    title: "Triage",
    userId: BOT_OWNER,
    parentId: "bot",
    threadOf: "bot",
    chatKind: "thread",
  }),
  chatProjection("nested-chat", {
    title: "Notes",
    userId: BOT_OWNER,
    parentId: "agent-root",
  }),
  chatProjection("nested-terminal", {
    title: "Shell",
    userId: BOT_OWNER,
    parentId: "nested-chat",
  }),
];

const CHATS_SLICE: OpenEpicState["chats"] = {
  allIds: CHATS.map((row) => row.id),
  byId: Object.fromEntries(CHATS.map((row) => [row.id, row])),
};

let server: RulesServer;

/** The dialog under a fresh query client and the fake connector server. */
function render(dialog: ReactNode) {
  const queryClient = rulesQueryClient();
  return renderView(dialog, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <BotConnectorSettingsClientContext value={server.client}>
          {props.children}
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>
    ),
  });
}

describe("AgentDeleteConfirmDialog", () => {
  afterEach(() => {
    cleanup();
    signOut();
    useListeningAgentsStore.setState({ given: new Map() });
  });

  beforeEach(() => {
    signIn(BOT_OWNER);
    server = createRulesServer([
      webhookRule("r1", "Alerts"),
      webhookRule("r2", "Deploys"),
      webhookRule("r3", "Other"),
      webhookRule("r4", "Own"),
      githubRule("r5", "Pushes"),
    ]);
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
      said: "On-call gets everything in #sentry-alerts, 214 posts in 24 h.",
    },
    {
      place: { name: "#eng", level: "mentions", posts: null },
      said: "On-call gets mentions in #eng.",
    },
  ])("says first what the bot takes back: $said", ({ place, said }) => {
    setGivenPlaces("bot", "slack", [givenPlace("agent-root", place)]);
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);

    expect(
      screen.getByText(`${said} This action cannot be undone.`),
    ).not.toBeNull();
  });

  it.each([
    ["group", "Launch team", "Reviewer gets everything in Launch team."],
    ["direct", "Priya Shah", "Reviewer gets everything in private chats."],
  ] as const)(
    "says what the bot takes back of a Telegram %s place",
    (kind, name, said) => {
      const given = givenPlace("agent-root", {
        name,
        level: "everything",
        posts: null,
      });
      setGivenPlaces("bot-reviewer", "telegram", [
        { ...given, provider: "telegram", place: { ...given.place, kind } },
      ]);
      render(<AgentDeleteConfirmDialog {...dialogProps({})} />);

      expect(
        screen.getByText(`${said} This action cannot be undone.`),
      ).not.toBeNull();
    },
  );

  it("adds what a nested agent hears only once nested agents are deleted too", () => {
    setGivenPlaces("bot", "slack", [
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
        "On-call gets mentions in #eng. This will delete 1 agent and 2 nested agents. This action cannot be undone.",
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

  const ALONE = "This action cannot be undone.";

  function descriptionText(): string {
    return (
      screen
        .getByTestId("confirm-destructive-dialog")
        .querySelector('[data-slot="dialog-description"]')?.textContent ?? ""
    );
  }

  async function expectDescription(text: string): Promise<void> {
    await waitFor(() => expect(descriptionText()).toBe(text));
  }

  async function bindingsRead(): Promise<void> {
    await waitFor(() => expect(server.count("bindings.list")).toBe(1));
    await act(() => Promise.resolve());
  }

  it("says where a thread's one webhook goes, naming no rule that stays put", async () => {
    server.bindings = [
      receivedBinding("r1", "agent-root"),
      receivedBinding("r3", "another-thread"),
      receivedBinding("r4", undefined),
      receivedBinding("r2", null),
    ];
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await expectDescription(
      `${ALONE} Its webhook Alerts goes back to On-call.`,
    );
  });

  it("says what the bot hears again before it, and where its webhook goes after", async () => {
    setGivenPlaces("bot", "slack", [
      givenPlace("agent-root", {
        name: "#eng",
        level: "mentions",
        posts: null,
      }),
    ]);
    server.bindings = [receivedBinding("r1", "agent-root")];
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await expectDescription(
      `On-call gets mentions in #eng. ${ALONE} Its webhook Alerts goes back to On-call.`,
    );
  });

  it("names two webhooks together", async () => {
    server.bindings = [
      receivedBinding("r1", "agent-root"),
      receivedBinding("r2", "agent-root"),
    ];
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await expectDescription(
      `${ALONE} Its webhooks Alerts and Deploys go back to On-call.`,
    );
  });

  it("says triggers once a GitHub rule is among them", async () => {
    server.bindings = [
      receivedBinding("r1", "agent-root"),
      receivedBinding("r5", "agent-root"),
    ];
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await expectDescription(
      `${ALONE} Its triggers Alerts and Pushes go back to On-call.`,
    );
  });

  it("says nothing extra while the deleted chats receive no rule", async () => {
    server.bindings = [
      receivedBinding("r3", "another-thread"),
      receivedBinding("r4", "bot"),
    ];
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await bindingsRead();
    expect(descriptionText()).toBe(ALONE);
    expect(server.count(IN_USE_LIST)).toBe(0);
  });

  it.each([
    { read: "bindings.list", failing: "bindingsFailure" as const },
    { read: IN_USE_LIST, failing: "inUseFailure" as const },
  ])("says nothing extra when $read fails", async ({ read, failing }) => {
    server.bindings = [receivedBinding("r1", "agent-root")];
    server[failing] = { kind: "not_found" };
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await waitFor(() => expect(server.count(read)).toBe(1));
    await act(() => Promise.resolve());
    expect(descriptionText()).toBe(ALONE);
  });

  it("names a nested worker's rule with Their once nested agents are included", async () => {
    server.bindings = [receivedBinding("r1", "nested-terminal")];
    render(<AgentDeleteConfirmDialog {...dialogProps({})} />);
    await bindingsRead();
    expect(descriptionText()).toBe(ALONE);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Also delete all 2 nested agents" }),
    );
    await expectDescription(
      `This will delete 1 agent and 2 nested agents. ${ALONE} Their webhook Alerts goes back to On-call.`,
    );
  });

  it("reads who receives the rules again when the confirm is reopened", async () => {
    server.bindings = [receivedBinding("r1", "agent-root")];
    const props = dialogProps({});
    const { rerender } = render(<AgentDeleteConfirmDialog {...props} />);
    await expectDescription(
      `${ALONE} Its webhook Alerts goes back to On-call.`,
    );
    rerender(<AgentDeleteConfirmDialog {...props} open={false} />);
    server.bindings = [
      receivedBinding("r1", "agent-root"),
      receivedBinding("r2", "agent-root"),
    ];
    rerender(<AgentDeleteConfirmDialog {...props} open />);
    await expectDescription(
      `${ALONE} Its webhooks Alerts and Deploys go back to On-call.`,
    );
  });
});
