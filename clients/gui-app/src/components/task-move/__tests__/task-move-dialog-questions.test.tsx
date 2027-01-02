import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
} from "@/lib/task-move/task-move-facts";
import {
  INPUTS,
  LARGE_MOVE,
  surroundingsOf,
  baseMove,
  MINI,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  TaskMoveEnd,
  TaskMoveSurfaceLayer,
  harness,
  mount,
  queryClient,
  startMove,
  continueMove,
  controlPreviews,
} from "./task-move-dialog-rig";

describe("task move questions", () => {
  it("never shares a kept private bot after Same for all and a reconnect", async () => {
    const user = userEvent.setup();
    const shared = INPUTS.chats[2];
    const chats = [shared, { ...INPUTS.chats[3], hostId: shared.hostId }];
    harness.inputs = { ...INPUTS, chats };
    mount();
    await user.click(
      await screen.findByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    await user.click(await screen.findByRole("radio", { name: /Keep Flame/ }));
    await user.click(screen.getByRole("button", { name: "Same for all" }));
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    harness.inputs = { ...INPUTS, chats, sources: [] };
    await user.click(screen.getByRole("button", { name: "Check again" }));
    const start = await screen.findByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: { plan: { privateChatIds: [], leaveChatIds: [] } },
      }),
    );
  });

  it.each([2, 3])(
    "previews every forced stay when %i bots fill successive blocker lists",
    async (count) => {
      const user = userEvent.setup();
      const preview = INPUTS.preview;
      if (!preview) throw new Error("Expected preview");
      const bots = INPUTS.chats
        .slice(0, count)
        .map((chat) => ({ ...chat, hostId: MINI }));
      harness.inputs = { ...INPUTS, chats: bots };
      const respond = harness.taskMove.getMockImplementation();
      if (!respond) throw new Error("Expected handler");
      const asked: string[][] = [];
      harness.taskMove.mockImplementation((call) => {
        if (call.op !== "preview") return respond(call);
        const left = call.body.plan.leaveChatIds;
        asked.push([...left]);
        const missing = (harness.inputs?.chats ?? [])
          .filter((chat) => !left.includes(chat.parentChatId ?? chat.chatId))
          .slice(0, 1000);
        return Promise.resolve({
          kind: "preview",
          preview: {
            ...preview,
            blockingChats: missing.map(({ chatId }) => ({
              chatId,
              reason: "no-synced-copy" as const,
            })),
          },
        });
      });
      mount();
      await screen.findAllByText(/No saved copy/);
      await continueMove(user);
      await waitFor(() =>
        expect(screen.getByTestId("task-move-start")).toHaveProperty(
          "disabled",
          false,
        ),
      );
      asked.length = 0;
      harness.inputs = {
        ...INPUTS,
        chats: bots.flatMap((bot, i) =>
          i === count - 1
            ? [bot]
            : [
                bot,
                ...LARGE_MOVE.chats.slice(1, 1000).map((worker) => ({
                  ...worker,
                  hostId: MINI,
                  chatId: bot.chatId + worker.chatId,
                  parentChatId: bot.chatId,
                })),
              ],
        ),
      };
      await act(() =>
        queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.previews(),
        }),
      );
      const ids = bots.map(({ chatId }) => chatId);
      await waitFor(() =>
        expect(asked.slice(-count)).toEqual(
          ids.map((_, i) => ids.slice(0, i + 1)),
        ),
      );
      expect((await startMove(user)).leaveChatIds).toEqual(ids);
    },
  );

  it("checks for a newly available copy even after previewing a plan without it", async () => {
    const user = userEvent.setup();
    const preview = INPUTS.preview;
    if (!preview) throw new Error("Expected preview");
    const shared = INPUTS.chats[2];
    const chats = [shared, { ...INPUTS.chats[3], hostId: shared.hostId }];
    harness.inputs = { ...INPUTS, chats };
    let available = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview")
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      if (available || call.body.plan.leaveChatIds.includes(shared.chatId))
        return Promise.resolve({ kind: "preview", preview });
      return Promise.resolve({
        kind: "preview",
        preview: {
          ...preview,
          blockingChats: [{ chatId: shared.chatId, reason: "no-synced-copy" }],
        },
      });
    });
    mount();
    await screen.findByText(/No saved copy/);
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    available = true;
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    const sync = await screen.findByRole("radio", {
      name: /Move the saved copies/,
    });
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    await user.click(sync);
    await continueMove(user);
    const start = await screen.findByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: {
            privateChatIds: ["c-scratch"],
            leaveChatIds: [],
            cloudCopyChatIds: ["c-pool", "c-scratch"],
          },
        },
      }),
    );
  });

  it("limits the loss warning to computers with a movable tree", async () => {
    if (!INPUTS.preview) throw new Error("Expected preview");
    const [bot, worker, pool] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        pool,
        { ...bot, hostId: MINI },
        { ...worker, parentChatId: bot.chatId },
      ],
      preview: {
        ...INPUTS.preview,
        blockingChats: [{ chatId: worker.chatId, reason: "no-synced-copy" }],
      },
    };
    mount();
    await screen.findByText(/No saved copy/);
    const move = screen.getByRole("radio", { name: /Move the saved copies/ });
    expect(move.closest("label")?.textContent).not.toContain("MacBook Pro");
    expect(screen.getByText("Files stay on Mac mini")).toBeTruthy();
  });

  it("keeps a fresh answer while rechecking a cached no-copy preview", async () => {
    const user = userEvent.setup();
    const preview = INPUTS.preview;
    if (!preview) throw new Error("Expected preview");
    harness.inputs = INPUTS;
    const facts = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);
    const pool = facts.trees.find((tree) => tree.root.chatId === "c-pool");
    if (!pool || !facts.draftPlan) throw new Error("Expected draft");
    const { plans, hold } = controlPreviews();
    const fresh = hold();
    queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
      kind: "move",
      move: null,
      startsAllowed: true,
    });
    queryClient.setQueryData(
      taskMoveQueryKeys.preview("user-me", "task-1", facts.draftPlan),
      {
        kind: "preview",
        preview: {
          ...preview,
          blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
        },
      },
    );
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", INPUTS.environmentId), {
        ...INITIAL_MOVE_CHOICES,
        answers: { "c-pool": { copyKey: pool.copyKey } },
      });
    mount();
    await waitFor(() => expect(plans).toEqual([facts.draftPlan]));
    expect(screen.queryByText(/No saved copy/)).toBeNull();
    await act(async () => {
      fresh.resolve({ kind: "preview", preview });
      await fresh.promise;
    });
    expect(await startMove(user)).toMatchObject({
      cloudCopyChatIds: ["c-pool"],
      leaveChatIds: [],
    });
  });

  it("only asks to turn on the worker computer but describes both locations", async () => {
    harness.inputs = {
      ...INPUTS,
      chats: [INPUTS.chats[0], { ...INPUTS.chats[2], parentChatId: "c-api" }],
    };
    mount();
    expect(
      await screen.findByText(
        "Turn on Mac mini to move everything as it is now",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Files stay on MacBook Pro and Mac mini"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Newer messages on MacBook Pro and Mac mini are lost for good",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("They stay on MacBook Pro and Mac mini with everything"),
    ).toBeTruthy();
  });

  it("requires every computer and retains Keep when a source reconnects", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.map(({ hostId, label }) => ({
        hostId,
        label,
        state: "off",
      })),
    };
    mount();
    const next = await screen.findByRole("button", { name: "Continue" });
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Choose for each" }));
    await user.click(screen.getByRole("radio", { name: /Move copy of Find/ }));
    await user.click(screen.getByRole("radio", { name: /Keep Write/ }));
    expect(next).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("radio", { name: /Keep them with me/ }));
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(3);
    harness.inputs = INPUTS;
    await user.click(screen.getAllByRole("button", { name: "Check again" })[0]);
    await waitFor(() =>
      expect(screen.queryByText(/MacBook Pro is off/)).toBeNull(),
    );
    expect(
      screen.getByRole("radio", { checked: true, name: /Keep them with me/ }),
    ).toBeTruthy();
    await continueMove(user);
    const start = await screen.findByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: { leaveChatIds: ["c-notes", "c-pool"], cloudCopyChatIds: [] },
        },
      }),
    );
  });

  it("offers one choice for a bot with a worker on a second offline computer", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.map(({ hostId, label }) => ({
        hostId,
        label,
        state: "off",
      })),
      chats: INPUTS.chats
        .slice(0, 3)
        .map((chat) =>
          chat.chatId === "c-pool" ? { ...chat, parentChatId: "c-api" } : chat,
        ),
    };
    mount();
    const keep = await screen.findByRole("radio", {
      name: /Keep them with me/,
    });
    expect(
      screen.getByText(
        "Newer messages on MacBook Pro and Mac mini are lost for good",
      ),
    ).toBeTruthy();
    await user.click(keep);
    await continueMove(user);
    expect(
      await screen.findByText(
        /Find the p99 regression and Write the summary, now private/,
      ),
    ).toBeTruthy();
  });

  it.each([
    ["Priya", INPUTS.names],
    ["their owner", new Map<string, string>()],
  ] as const)(
    "only promises access to %s while they can open the task",
    async (owner, names) => {
      const preview = INPUTS.preview;
      if (!preview) throw new Error("Expected preview");
      const inputs = {
        ...INPUTS,
        names,
        chats: [{ ...INPUTS.chats[2], ownerUserId: "user-priya" }],
      };
      harness.inputs = inputs;
      const user = userEvent.setup();
      const { plans, hold } = controlPreviews();
      const neutral = `They become private to ${owner}`;
      const retained = `They become private: only ${owner} can see them`;
      const warning = /won’t be able to open it/;
      mount();
      await screen.findByText(warning);
      const keep = hold();
      await user.click(screen.getByRole("radio", { name: /Keep them with/ }));
      await waitFor(() =>
        expect(plans.at(-1)?.leaveChatIds).toEqual(["c-pool"]),
      );
      expect(screen.getByText(neutral)).toBeTruthy();
      expect(screen.getByText(warning)).toBeTruthy();
      keep.resolve({
        kind: "preview",
        preview: { ...preview, losesAccess: [] },
      });
      await screen.findByText(retained);
      const move = hold();
      await user.click(
        screen.getByRole("radio", { name: /Move the saved copies/ }),
      );
      await waitFor(() =>
        expect(plans.at(-1)?.cloudCopyChatIds).toEqual(["c-pool"]),
      );
      expect(screen.getByText(retained)).toBeTruthy();
      expect(screen.queryByText(warning)).toBeNull();
      move.resolve({ kind: "preview", preview });
      await screen.findByText(warning);
      expect(screen.getByText(neutral)).toBeTruthy();
    },
  );

  it("makes no access promise before the first preview of this move confirms a cached result", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("Expected preview");
    harness.inputs = {
      ...INPUTS,
      chats: [{ ...INPUTS.chats[2], ownerUserId: "user-priya" }],
    };
    const { draftPlan } = buildMoveOverview(
      harness.inputs,
      INITIAL_MOVE_CHOICES,
    );
    const { hold, plans } = controlPreviews();
    const fresh = hold();
    const retained = { ...preview, losesAccess: [] };
    queryClient.setQueryData(
      taskMoveQueryKeys.preview("user-me", "task-1", draftPlan),
      {
        kind: "preview",
        preview: retained,
      },
    );
    mount();
    await waitFor(() => expect(plans).toEqual([draftPlan]));
    await screen.findByRole("radio", { name: /Keep them with Priya/ });
    expect(screen.getByText("They become private to Priya")).toBeTruthy();
    expect(screen.queryByText(/won’t be able to open it/)).toBeNull();
    fresh.resolve({ kind: "preview", preview: retained });
    await screen.findByText("They become private: only Priya can see them");
  });

  it("names each owner on a shared computer and warns about access without promising it", async () => {
    const [first, second] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        { ...first, hostId: MINI },
        { ...second, hostId: MINI, ownerUserId: "user-priya" },
      ],
    };
    mount();
    await screen.findByText(/Owned by Priya Shah/);
    expect(screen.getByText(/Priya won’t be able to open it/)).toBeTruthy();
    expect(screen.queryByText(/only Priya can see/)).toBeNull();
    expect(
      screen.getByRole("radio", {
        name: /Keep Write the summary.*private to Priya/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /Keep Find the p99.*private to you/ }),
    ).toBeTruthy();
  });

  it.each(["done", "cancelled"] as const)(
    "carries the selected trees through Start to %s",
    async (state) => {
      const user = userEvent.setup();
      harness.inputs = LARGE_MOVE;
      const respond = harness.taskMove.getMockImplementation();
      if (!respond) throw new Error("Expected move reads");
      let started: TaskMove | null = null;
      harness.taskMove.mockImplementation((call) => {
        if (call.op === "start")
          started = baseMove({ moveId: call.body.moveId });
        if (!started || call.op === "preview") return respond(call);
        return Promise.resolve({
          kind: "move",
          move: started,
          startsAllowed: started.state === "cancelled",
        });
      });
      mount();
      await user.click(
        await screen.findByRole("radio", { name: /Move the saved copies/ }),
      );
      await continueMove(user);
      await user.click(screen.getByRole("checkbox", { name: /Find the p99/ }));
      await continueMove(user);
      const plan = await startMove(user);
      expect(plan).toMatchObject({
        cloudCopyChatIds: ["c-pool"],
        leaveChatIds: ["c-api"],
        privateChatIds: [],
      });
      await waitFor(() =>
        expect(useTaskMoveDialogStore.getState().target).toBeNull(),
      );
      const review = useTaskMoveDialogStore.getState().reviews.get("task-1");
      if (!review) throw new Error("Expected the review captured at Start");
      expect(review.facts.ready.plan).toEqual(plan);
      const move = baseMove({
        moveId: review.moveId,
        state,
        endReason: state === "done" ? "moved" : "auto-cancelled",
        chats: [
          {
            chatId: "c-pool",
            sourceHostId: null,
            state: state === "done" ? "rekeyed" : "pending",
          },
        ],
      });
      started = move;
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
        type: "all",
      });
      const result = {
        viewerId: review.viewerId,
        review,
        move,
        moveId: move.moveId,
        waiting: false,
        offlineSource: null,
        line: "",
      };
      act(() =>
        useTaskMoveDialogStore.getState().finishMove(review.taskId, result),
      );
      function Ending() {
        const end = useTaskMoveDialogStore((s) => s.results.get("task-1"));
        if (!end) return null;
        return (
          <TaskMoveEnd
            Surface={TaskMoveSurfaceLayer}
            result={end}
            move={end.move}
            route={{
              from: { kind: "personal", name: "Personal" },
              to: { kind: "team", name: INPUTS.teamName },
            }}
            surroundings={{
              ...surroundingsOf({}),
              onlineHostIds: new Set(),
              localSources: [],
              recordTurns: vi.fn(),
              canStopNow: () => false,
              loadingTeams: false,
              loadingPeople: false,
            }}
          />
        );
      }
      render(
        <QueryClientProvider client={queryClient}>
          <Ending />
        </QueryClientProvider>,
      );
      if (state === "done") {
        expect(
          screen.getByText("Saved copies").nextElementSibling?.textContent,
        ).toContain("Compare pool sizes");
        expect(
          screen.getByText("Stayed with you").nextElementSibling?.textContent,
        ).toContain("Find the p99 regression, now private");
        return;
      }
      await user.click(screen.getByRole("button", { name: "Try again" }));
      const saved = await screen.findByRole("radio", {
        name: /Move the saved copies/,
      });
      expect(saved.getAttribute("aria-checked")).toBe("false");
      expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
        "disabled",
        true,
      );
      await user.click(saved);
      await continueMove(user);
      expect(
        screen
          .getByRole("checkbox", { name: /Find the p99/ })
          .getAttribute("aria-checked"),
      ).toBe("true");
    },
  );

  it.each(["too-large", "TOO_MANY_CHATS"] as const)(
    "keeps a blocked tree by root ID after %s",
    async (code) => {
      const user = userEvent.setup();
      const preview = INPUTS.preview;
      if (!preview) throw new Error("expected preview");
      const [bot, other] = INPUTS.chats;
      harness.inputs = {
        ...INPUTS,
        chats: [
          bot,
          { ...bot, chatId: "child", parentChatId: bot.chatId },
          other,
        ],
      };
      harness.taskMove.mockImplementation((call) => {
        if (call.op !== "preview")
          return Promise.resolve({
            kind: "move",
            move: null,
            startsAllowed: true,
          });
        if (call.body.plan.leaveChatIds.includes(bot.chatId))
          return Promise.resolve({ kind: "preview", preview });
        return Promise.resolve({
          kind: "preview",
          preview:
            code === "too-large"
              ? {
                  ...preview,
                  blockingChats: [
                    { chatId: "child", reason: code, historyBytes: 4000000 },
                  ],
                }
              : { ...preview, refusals: [code] },
        });
      });
      mount();
      await user.click(
        await screen.findByRole("button", {
          name: code === "too-large" ? "Keep with me" : "Which bots go",
        }),
      );
      if (code === "TOO_MANY_CHATS") {
        await user.click(
          screen.getByRole("checkbox", { name: /Find the p99/ }),
        );
        await continueMove(user);
      }
      const start = await screen.findByRole("button", { name: /Move to Acme/ });
      await waitFor(() => expect(start).toHaveProperty("disabled", false));
      expect(
        screen.getByText(/Find the p99 regression, now private/),
      ).toBeTruthy();
      await user.click(start);
      await waitFor(() =>
        expect(
          harness.taskMove.mock.calls.find(
            ([call]) => call.op === "start",
          )?.[0],
        ).toMatchObject({
          body: { plan: { leaveChatIds: ["c-api"], cloudCopyChatIds: [] } },
        }),
      );
    },
  );
});
