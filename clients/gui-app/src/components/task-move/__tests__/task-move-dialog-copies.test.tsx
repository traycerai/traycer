import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { INPUTS, MINI } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  TaskMoveDialogHost,
  harness,
  mount,
  openReview,
  outdatedTeamInputs,
  queryClient,
  reviewDialog,
  startMove,
  continueMove,
} from "./task-move-dialog-rig";

describe("task move review of saved copies", () => {
  it("distinguishes older saved copies from this year's copies", async () => {
    const user = userEvent.setup();
    const year = new Date().getFullYear();
    harness.inputs = {
      ...INPUTS,
      chats: [year - 1, year].map((savedYear) => ({
        ...INPUTS.chats[2],
        title: "Copy " + String(year - savedYear),
        chatId: "copy-" + String(savedYear),
        publishedAt: new Date(savedYear, 4, 5, 11, 30).getTime(),
      })),
    };
    mount();
    await screen.findByText(new RegExp(`Saved 5 May ${year - 1}`));
    expect(screen.getByText(/Saved 5 May, 11:30/)).toBeTruthy();
    await user.click(
      screen.getByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await screen.findByText("Saved copies");
    expect(screen.getByText("Saved 5 May, 11:30")).toBeTruthy();
  });

  it("requires consent before moving a private source team bot from an offline computer", async () => {
    const inputs = outdatedTeamInputs();
    harness.inputs = {
      ...inputs,
      chats: inputs.chats.map((chat) =>
        chat.chatId === "c-pool" ? { ...chat, isPrivate: true } : chat,
      ),
      sources: INPUTS.sources,
    };
    mount();
    const user = userEvent.setup();
    const tick = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved/,
    });
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(tick);
    const plan = await startMove(user);
    expect(plan.cloudCopyChatIds).toEqual(["c-pool"]);
    expect(plan.privateChatIds).toEqual([]);
  });

  it("does not call an unlisted team computer off or use the member's name", async () => {
    const inputs = outdatedTeamInputs();
    harness.inputs = {
      ...inputs,
      sources: inputs.sources.map((source) =>
        source.hostId === MINI
          ? { ...source, label: "", state: "unlisted" }
          : source,
      ),
    };
    mount();
    await screen.findByText("We couldn’t check this computer.");
    expect(screen.queryByText(/is off\./)).toBeNull();
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Check again" }));
    expect(harness.refreshDestinationSetup).toHaveBeenCalled();
  });

  it("requires fresh confirmation after a saved date changes and after closing", async () => {
    const teamInputs = outdatedTeamInputs();
    harness.inputs = teamInputs;
    const view = mount();
    const user = userEvent.setup();
    const savedCopy = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved/,
    });
    await user.click(savedCopy);
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );

    harness.inputs = {
      ...teamInputs,
      chats: teamInputs.chats.map((chat) =>
        chat.chatId === "c-pool"
          ? { ...chat, publishedAt: 1_735_689_600_000 }
          : chat,
      ),
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const updatedCopy = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved on/,
    });
    await waitFor(() =>
      expect(updatedCopy.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(updatedCopy);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-target",
      teamName: "Target Team",
    });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const afterClose = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved on/,
    });
    expect(afterClose.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it.each([
    "date",
    "unavailable",
    "repair-open",
    "quarantined",
    "transfer-open",
  ] as const)(
    "keeps an offline sync answer cleared after a copy change (%s)",
    async (change) => {
      const preview = INPUTS.preview;
      if (!preview) throw new Error("expected preview");
      const original = {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) => ({
          ...chat,
          publishedAt: 1_735_689_600_000,
        })),
      };
      harness.inputs = original;
      const view = mount();
      const user = userEvent.setup();
      const radio = { name: /Move the saved copies/ };
      await user.click(await screen.findByRole("radio", radio));
      await continueMove(user);
      const move = screen.getByTestId("task-move-start");
      await waitFor(() => expect(move).toHaveProperty("disabled", false));
      if (change === "date") {
        harness.inputs = {
          ...original,
          chats: original.chats.map((chat) =>
            chat.chatId === "c-pool"
              ? { ...chat, publishedAt: 1_733_011_200_000 }
              : chat,
          ),
        };
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <TaskMoveDialogHost />
          </QueryClientProvider>,
        );
      } else {
        const reason = change === "unavailable" ? "no-synced-copy" : change;
        const refresh = async () => {
          await act(async () => {
            await queryClient.invalidateQueries({
              queryKey: taskMoveQueryKeys.previews(),
            });
          });
        };
        harness.inputs = {
          ...original,
          preview: {
            ...preview,
            blockingChats: [{ chatId: "c-pool", reason }],
          },
        };
        await refresh();
        await screen.findByText(/Stays with you, private/);
        expect(screen.queryByRole("radio", radio)).toBeNull();
        harness.inputs = original;
        await refresh();
      }
      expect(
        (await screen.findByRole("radio", radio)).getAttribute("aria-checked"),
      ).toBe("false");
      expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
        "disabled",
        true,
      );
    },
  );

  it("names the worker's source when a different computer holds the missing copy", async () => {
    if (!INPUTS.preview) throw new Error("expected preview");
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.map(({ hostId, label }) => ({
        hostId,
        label,
        state: "off",
      })),
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-pool" ? { ...chat, parentChatId: "c-api" } : chat,
      ),
      preview: {
        ...INPUTS.preview,
        blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
      },
    };
    mount();
    const heading = await screen.findByRole("heading", {
      name: /MacBook Pro and Mac mini are off/,
    });
    expect(heading.parentElement?.textContent).toContain(
      "No saved copy. Stays with you, private.",
    );
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: /Move to Acme/ }),
    );
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: { leaveChatIds: ["c-api"], cloudCopyChatIds: ["c-notes"] },
        },
      }),
    );
  });

  it.each([false, true])(
    "keeps Leave with me after a failed check unless explicitly changed (change %s)",
    async (change) => {
      const user = userEvent.setup();
      harness.inputs = {
        ...INPUTS,
        chats: [
          ...INPUTS.chats.slice(0, 3),
          {
            ...INPUTS.chats[2],
            isPrivate: true,
            chatId: "child",
            parentChatId: "c-pool",
            chatKind: "agent",
          },
        ],
      };
      const view = mount();
      const warning = /will see 1 private chat of Compare pool sizes/;
      await user.click(
        await screen.findByRole("radio", { name: /Move the saved copies/ }),
      );
      await continueMove(user);
      await screen.findByText(warning);
      await user.click(screen.getByRole("button", { name: "Back" }));
      await user.click(
        screen.getByRole("radio", { name: /Keep them with me/ }),
      );
      await continueMove(user);
      expect(screen.queryByText(warning)).toBeNull();
      harness.inputs = {
        ...harness.inputs,
        sources: INPUTS.sources.map((source) =>
          source.hostId === MINI ? { ...source, state: "error" } : source,
        ),
      };
      view.rerender(reviewDialog());
      await screen.findByText(/Compare pool sizes, now private/);
      expect(screen.queryByText(warning)).toBeNull();
      expect(screen.getByRole("dialog").textContent).not.toMatch(
        /is off|as saved|lost for good/,
      );
      if (change) {
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        act(openReview);
        await screen.findByText(warning);
      }
      expect(await startMove(user)).toMatchObject({
        leaveChatIds: change ? [] : ["c-pool"],
        cloudCopyChatIds: [],
      });
    },
  );
});
