import { foldUnicodeCi } from "@traycer/protocol/common/mysql-unicode-ci";
import type {
  TaskMovePlan,
  TaskMovePreviewResponse,
} from "@traycer/protocol/host/epic/task-move-cloud";
import type { TaskMovePreviewRead } from "@/hooks/task-move/use-task-move-calls";
import type { MoveChat } from "@/lib/task-move/task-move-facts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
  type MoveInputs,
} from "@/lib/task-move/task-move-facts";
import {
  INPUTS,
  MINI,
  LAPTOP,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  harness,
  mount,
  openReview,
  queryClient,
  startMove,
} from "./task-move-dialog-rig";

// These inventories have at most one worker level. Match options before
// checking visibility, then check identities of the chats that would move.
function clashPreview(
  chats: readonly MoveChat[],
  plan: TaskMovePlan,
  held: ReadonlySet<string>,
): TaskMovePreviewResponse {
  const base = INPUTS.preview;
  if (!base) throw new Error("expected preview");
  const key = (id: string) => foldUnicodeCi(id, "collapse");
  const rows = chats.filter(
    (chat) => chat.ownerUserId !== INPUTS.environmentId,
  );
  const options = [
    ...plan.privateChatIds,
    ...plan.leaveChatIds,
    ...plan.cloudCopyChatIds,
  ];
  const clash = (chatId: string) => ({
    chatId,
    reason: "owner-clash" as const,
  });
  const ambiguous = options.filter(
    (id) => rows.filter((row) => key(row.chatId) === key(id)).length > 1,
  );
  if (ambiguous.length) return { ...base, blockingChats: ambiguous.map(clash) };
  const destinationIds = chats
    .filter((row) => row.ownerUserId === INPUTS.environmentId)
    .map((row) => row.chatId);
  const taken = new Set([...held, ...destinationIds].map(key));
  const ticked = new Set(plan.privateChatIds.map(key));
  const left = new Set(plan.leaveChatIds.map(key));
  const moving = new Set<string>();
  const blockingChats = [];
  for (const chat of rows) {
    const root =
      rows.find(
        (row) =>
          row.ownerUserId === chat.ownerUserId &&
          chat.parentChatId !== null &&
          key(row.chatId) === key(chat.parentChatId),
      ) ?? chat;
    const tickable = root.isPrivate && root.ownerUserId === INPUTS.viewerUserId;
    const moves =
      !left.has(key(root.chatId)) &&
      (!root.isPrivate || (tickable && ticked.has(key(root.chatId))));
    const id = key(chat.chatId);
    if (((moves || tickable) && taken.has(id)) || (moves && moving.has(id)))
      blockingChats.push(clash(chat.chatId));
    if (moves) moving.add(id);
  }
  return { ...base, blockingChats };
}

describe("task move bot clashes and private choices", () => {
  const clashCases = [
    // Kind, inventory order, initial answer
    ["root", "mine-first", null],
    ["root", "other-first", null],
    ["root", "other-first", "sync"],
    ["root", "mine-first", "leave"],
    ["worker", "mine-first", null],
    ["worker", "other-first", "sync"],
    ["hidden", "mine-first", null],
    ["held private", "mine-first", null],
    ["at target", "mine-first", null],
    ["at target leftover tick", "mine-first", null],
    ["private worker", "other-first", null],
  ] as const;

  function clashAnswer(
    inputs: MoveInputs,
    mine: MoveChat,
    answer: "sync" | "leave" | null,
  ): MoveChoices["offline"] {
    if (!answer) return {};
    if (answer === "leave") return { [mine.chatId]: answer };
    const original = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).trees.find(
      (t) =>
        t.root.chatId === mine.chatId &&
        t.root.ownerUserId === mine.ownerUserId,
    );
    if (!original) throw new Error("Missing root");
    return { [mine.chatId]: { copyKey: original.copyKey } };
  }

  function mountClash(
    kind: (typeof clashCases)[number][0] | "late twin",
    order: string,
    answer: "leave" | "sync" | null,
  ) {
    const workers = kind === "worker" || kind === "private worker";
    const mine = {
      ...INPUTS.chats[0],
      chatId: "CHAT-TWIN",
      title: "My bot",
      hostId: MINI,
      isPrivate: kind === "held private" || kind === "private worker",
    };
    const other = {
      ...INPUTS.chats[1],
      title: "Other bot",
      hostId: LAPTOP,
      ownerUserId: kind.startsWith("at target")
        ? INPUTS.environmentId
        : "user-priya",
      chatId: workers || kind === "held private" ? "other-root" : "chat-twin",
      isPrivate: kind === "hidden" || kind === "late twin",
    };
    const roots = order === "mine-first" ? [mine, other] : [other, mine];
    const chats = workers
      ? roots.flatMap((root) => [
          root,
          {
            ...root,
            chatId: root === mine ? "WORKER" : "worker",
            title: root.title + " helper",
            parentChatId: root.chatId,
            chatKind: "agent" as const,
          },
        ])
      : roots;
    const hidden: MoveChat[] = kind === "hidden" ? [other] : [];
    const extra = other.isPrivate ? [INPUTS.chats[3]] : [];
    harness.inputs = {
      ...INPUTS,
      chats: [
        ...chats.filter((chat) => chat !== other || !other.isPrivate),
        ...extra,
      ],
    };
    const held = new Set(kind === "held private" ? ["chat-twin"] : []);
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview" && harness.inputs) {
        const preview = clashPreview(
          [...harness.inputs.chats, ...hidden],
          call.body.plan,
          held,
        );
        return Promise.resolve({ kind: "preview", preview });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const privateTicked = new Set<string>();
    if (mine.isPrivate || kind === "at target leftover tick")
      privateTicked.add(mine.chatId);
    if (kind === "hidden") privateTicked.add(INPUTS.chats[3].chatId);
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", INPUTS.environmentId), {
        ...INITIAL_MOVE_CHOICES,
        privateTicked,
        offline: clashAnswer(harness.inputs, mine, answer),
      });
    mount();
    return { mine, other, hidden, held };
  }

  function reopenAfterMakingPrivate(mine: MoveChat) {
    if (!harness.inputs) throw new Error("missing inputs");
    harness.inputs = {
      ...harness.inputs,
      chats: harness.inputs.chats.map((chat) =>
        chat === mine ? { ...chat, isPrivate: true } : chat,
      ),
    };
    openReview();
  }

  it.each([
    "clean preview",
    "failed check",
    "different task",
    "different team",
  ])("offers Leave for a new destination clash after a %s", async (step) => {
    const user = userEvent.setup();
    const { mine, hidden, held } = mountClash("hidden", "mine-first", null);
    const check = async () => {
      await user.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    };
    await user.click(
      await screen.findByRole("radio", { name: /Leave with me/ }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Take it back" }),
    );
    await screen.findByText("Make yours private");
    const twins = hidden.splice(0);
    if (step === "failed check") {
      harness.refreshDestinationSetup.mockResolvedValueOnce(false);
      await check();
      await screen.findByText("We couldn’t check this move");
      hidden.push(...twins);
      await check();
      await screen.findByText("Make yours private");
      hidden.length = 0;
    }
    if (step === "different task" || step === "different team") {
      act(() =>
        useTaskMoveDialogStore.getState().openOverview({
          taskId: step === "different task" ? "task-2" : "task-1",
          taskTitle: "Another move",
          environmentId:
            step === "different team" ? "env-other" : INPUTS.environmentId,
          teamName: "Test team",
        }),
      );
      held.add(mine.chatId);
      act(openReview);
    } else {
      await check();
      await screen.findByRole("radio", { name: /Leave with me/ });
      held.add(mine.chatId);
      await user.click(screen.getByRole("button", { name: /Stays/ }));
      const group = screen.getByRole("group", { name: "Mac mini" });
      await user.click(
        within(group).getByRole("button", { name: "Check again" }),
      );
    }
    await screen.findAllByText(/Another bot has the same ID/);
    await user.click(screen.getByRole("radio", { name: /Leave with me/ }));
    expect(await startMove(user)).toMatchObject({
      leaveChatIds: [mine.chatId],
      privateChatIds: ["c-scratch"],
      cloudCopyChatIds: [],
    });
  });

  it.each(clashCases)(
    "%s clash, %s, answer %s has a way out",
    async (kind, order, answer) => {
      const user = userEvent.setup();
      const { mine } = mountClash(kind, order, answer);
      if ((kind === "root" && answer) || kind === "hidden") {
        if (kind === "hidden") {
          await user.click(
            await screen.findByRole("radio", { name: /Leave with me/ }),
          );
        }
        const takeBack = await screen.findByRole("button", {
          name: "Take it back",
        });
        if (kind === "hidden")
          expect
            .soft(screen.getByRole("dialog").textContent)
            .not.toMatch(/Other bot|two bots/);
        await user.click(takeBack);
      }
      if (kind === "root" || kind === "hidden") {
        await screen.findByText("Make yours private");
        expect(screen.queryByRole("radio")).toBeNull();
        if (kind === "hidden")
          expect(screen.getByRole("dialog").textContent).not.toMatch(
            /Other bot|two bots/,
          );
        await user.click(screen.getByRole("button", { name: "Open bot" }));
        reopenAfterMakingPrivate(mine);
      } else {
        await screen.findAllByText(/Another bot has the same ID/);
        expect(
          screen.getByRole("radio", { name: /Move My bot/ }),
        ).toHaveProperty("disabled", true);
        if (kind === "private worker") {
          await user.click(
            screen.getByRole("button", { name: /Add private bots/ }),
          );
          await user.click(screen.getByRole("checkbox", { name: /My bot/ }));
        } else
          await user.click(
            screen.getByRole("radio", { name: /Leave with me/ }),
          );
      }
      if (kind === "at target leftover tick") {
        const draft = useTaskMoveDialogStore
          .getState()
          .draftsByKey.get(moveDraftKey("task-1", INPUTS.environmentId));
        expect(draft?.privateTicked.has(mine.chatId)).toBe(false);
      }
      expect(await startMove(user)).toMatchObject({
        leaveChatIds: [
          "worker",
          "at target",
          "at target leftover tick",
        ].includes(kind)
          ? [mine.chatId]
          : [],
        privateChatIds: [],
        cloudCopyChatIds: [],
      });
    },
  );

  function controlPreviews() {
    const respond = harness.taskMove.getMockImplementation();
    if (!respond) throw new Error("missing move handler");
    const plans: TaskMovePlan[] = [];
    const queue: Promise<TaskMovePreviewRead>[] = [];
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview") return respond(call);
      plans.push(call.body.plan);
      return queue.shift() ?? respond(call);
    });
    const hold = () => {
      const reply = Promise.withResolvers<TaskMovePreviewRead>();
      queue.push(reply.promise);
      return reply;
    };
    return { plans, hold };
  }

  it("checks the plan again after Take it back even with an earlier clean preview pending", async () => {
    const user = userEvent.setup();
    const { hidden, other } = mountClash("late twin", "mine-first", null);
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const { plans, hold } = controlPreviews();
    const clean = hold();
    if (!INPUTS.preview) throw new Error("expected a clean preview");
    const preview = INPUTS.preview;
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    await waitFor(() =>
      expect(plans[0]?.privateChatIds).toEqual(["c-scratch"]),
    );
    hidden.push(other);
    await user.click(screen.getByRole("radio", { name: /Leave with me/ }));
    await user.click(
      await screen.findByRole("button", { name: "Take it back" }),
    );
    await waitFor(() => expect(plans.slice(1)).toContainEqual(plans[0]), {
      timeout: 2000,
    });
    await screen.findByText("Make yours private");
    await act(async () => {
      clean.resolve({ kind: "preview", preview });
      await clean.promise;
    });
    expect(screen.getByText("Make yours private")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toContain("Other bot");
  });

  it("keeps the review visible across rapid choices and rechecks a completed plan", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (!inputs?.preview) throw new Error("expected loaded move inputs");
    const scratch = inputs.chats[3];
    harness.inputs = {
      ...inputs,
      chats: [
        inputs.chats[0],
        scratch,
        { ...scratch, chatId: "draft", title: "Draft notes" },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const start = () => screen.getByTestId("task-move-start");
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    const toggle = async (name: RegExp) => {
      await user.click(screen.getByRole("checkbox", { name }));
      expect(screen.getByRole("combobox", { name: "Computer" })).toBeTruthy();
      expect(screen.queryByTestId("task-move-blocker")).toBeNull();
      expect(start()).toHaveProperty("disabled", true);
    };
    const { plans, hold } = controlPreviews();
    const first = hold();
    await toggle(/Flame graph scratch/);
    const second = hold();
    await toggle(/Draft notes/);
    const last = hold();
    await toggle(/Draft notes/);
    expect(plans.map((plan) => plan.privateChatIds)).toEqual([
      ["c-scratch"],
      ["c-scratch", "draft"],
      ["c-scratch"],
    ]);
    last.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await act(async () => {
      first.resolve({ kind: "refused", code: "FEATURE_OFF" });
      second.resolve({ kind: "refused", code: "NOT_OWNER" });
      await Promise.all([first.promise, second.promise]);
    });
    expect(start()).toHaveProperty("disabled", false);
    const back = hold();
    await toggle(/Flame graph scratch/);
    expect(plans.at(-1)?.privateChatIds).toEqual([]);
    back.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  });

  it("lets a selected private bot be unticked after the preview blocks it and its worker", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded inputs");
    const root = inputs.chats[3];
    harness.inputs = {
      ...inputs,
      chats: [
        inputs.chats[0],
        root,
        {
          ...root,
          chatId: "c-worker",
          parentChatId: root.chatId,
          title: "Private worker",
          chatKind: "agent",
        },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const start = () => screen.getByTestId("task-move-start");
    const checkbox = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));

    // The next preview reports a conflict on the root and a size limit on its worker.
    harness.inputs = {
      ...harness.inputs,
      preview: {
        ...inputs.preview,
        blockingChats: [
          { chatId: root.chatId, reason: "owner-clash" },
          {
            chatId: "c-worker",
            reason: "too-large",
            historyBytes: 214_000_000,
          },
        ],
      },
    };
    await user.click(checkbox());
    expect(
      await screen.findByRole("checkbox", {
        name: /Flame graph scratch.*Another bot has the same ID/,
      }),
    ).toBeTruthy();

    expect(start()).toHaveProperty("disabled", true);
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(checkbox()).toHaveProperty("disabled", false);
    const previewsBeforeRepair = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(checkbox());
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBeforeRepair),
    );
  });

  it("explains an ineligible private bot in Stays and offers only the eligible one", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded inputs");
    harness.inputs = {
      ...inputs,
      chats: [
        ...inputs.chats,
        { ...inputs.chats[3], chatId: "other", title: "Other private bot" },
      ],
      preview: {
        ...inputs.preview,
        blockingChats: [{ chatId: "c-scratch", reason: "owner-clash" }],
      },
    };
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    expect(
      screen.queryByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: /Other private bot/ }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Stays/ }));
    expect(screen.getByText("Another bot has the same ID.")).toBeTruthy();
  });
});
