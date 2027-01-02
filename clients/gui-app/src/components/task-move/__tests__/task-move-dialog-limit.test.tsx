import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  INPUTS,
  LARGE_MOVE,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  harness,
  mount,
  reviewDialog,
  startMove,
  continueMove,
  clashPreview,
} from "./task-move-dialog-rig";

describe("task move chat limit", () => {
  it.each(["missing", "worker", "private twin"])(
    "protects both shared unticks when a refresh brings a %s row",
    async (change) => {
      const user = userEvent.setup();
      const a = INPUTS.chats[1];
      const b = { ...INPUTS.chats[2], ownerUserId: "user-second" };
      const server = [...LARGE_MOVE.chats.slice(0, 999), a, b];
      const inputs = {
        ...INPUTS,
        chats: server,
        sources: INPUTS.sources.slice(0, 1),
      };
      harness.inputs = inputs;
      const respond = harness.taskMove.getMockImplementation();
      if (!respond) throw new Error("missing move handler");
      harness.taskMove.mockImplementation((call) =>
        call.op === "preview"
          ? Promise.resolve({
              kind: "preview",
              preview: clashPreview(server, call.body.plan, new Set()),
            })
          : respond(call),
      );
      const view = mount();
      for (const bot of [a, b]) {
        await user.click(
          await screen.findByRole("checkbox", { name: new RegExp(bot.title) }),
        );
      }
      await continueMove(user);
      await screen.findByTestId("task-move-start");
      if (change === "missing") {
        harness.inputs = {
          ...inputs,
          chats: server.filter((row) => row !== b),
        };
      } else {
        server.push(
          change === "worker"
            ? {
                ...b,
                chatId: a.chatId,
                parentChatId: b.chatId,
                chatKind: "agent",
              }
            : { ...a, chatId: b.chatId, isPrivate: true },
        );
        harness.inputs = { ...inputs, chats: [...server] };
      }
      view.rerender(reviewDialog());
      if (change !== "missing") {
        await screen.findByRole("button", { name: "Take it back" });
        expect(screen.queryByTestId("task-move-start")).toBeNull();
        server.pop();
        harness.inputs = { ...inputs, chats: [...server] };
        const check = screen.getByRole("button", { name: "Check again" });
        await user.click(check);
        view.rerender(reviewDialog());
      }
      expect(await startMove(user)).toMatchObject({
        leaveChatIds: [a.chatId, b.chatId],
        privateChatIds: [],
      });
    },
  );

  it("remembers the private untick while the bot is absent from another size edit", async () => {
    const user = userEvent.setup();
    const shared = [...LARGE_MOVE.chats.slice(0, 999), INPUTS.chats[2]];
    const inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      chats: [...shared, INPUTS.chats[3]],
    };
    harness.inputs = inputs;
    const view = mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const scratch = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await user.click(scratch());
    await screen.findByText(/Only 1,000 chats/);
    await user.click(scratch());
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: "Back" }));
    harness.inputs = { ...inputs, chats: shared };
    view.rerender(reviewDialog());
    await user.click(
      screen.getByRole("checkbox", { name: /Compare pool sizes/ }),
    );
    await continueMove(user);
    harness.inputs = inputs;
    view.rerender(reviewDialog());
    expect(await startMove(user)).toMatchObject({
      leaveChatIds: ["c-pool"],
      privateChatIds: [],
    });
  });

  it("does not assign other people's private bots to the viewer", async () => {
    const user = userEvent.setup();
    if (!INPUTS.preview) throw new Error("Missing preview");
    harness.inputs = {
      ...LARGE_MOVE,
      sources: INPUTS.sources.slice(0, 1),
      preview: { ...INPUTS.preview, stayingChats: 1002 },
    };
    mount();
    await user.click(
      await screen.findByRole("checkbox", { name: /Find the p99/ }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Compare pool sizes/ }),
    );
    await continueMove(user);
    await screen.findByText(/1 private chat stays with its owner/);
    expect(screen.queryByText(/Every bot stays with you/)).toBeNull();
  });

  it("counts saved copies, keeps size picks on Back and starts an artifacts-only move on the default computer", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...LARGE_MOVE,
      targets: [
        ...INPUTS.targets,
        { ...INPUTS.targets[0], hostId: "alternate", label: "Alternate" },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    expect(screen.getByText("Step 2")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "1,001 chats: 1 too many",
    );
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    const pool = { name: /Compare pool sizes/ };
    await user.click(screen.getByRole("checkbox", pool));
    expect(screen.getByRole("status").textContent).toContain("1,000 of 1,000");
    await continueMove(user);
    await user.click(await screen.findByRole("combobox", { name: "Computer" }));
    await user.click(screen.getByRole("option", { name: /Alternate/ }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("checkbox", pool).getAttribute("aria-checked"),
    ).toBe("false");
    await user.click(screen.getByRole("checkbox", { name: /Find the p99/ }));
    expect(screen.getByRole("status").textContent).toContain("No bots go");
    await continueMove(user);
    await screen.findByText("No bots move");
    const goes = screen.getByRole("button", { name: /Goes to Acme/ });
    expect(goes.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText("Every bot stays with you, private.").closest("button"),
    ).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /To set up/ })).toBeNull();
    const start = screen.getByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: {
            targetHostId: "host-box",
            cloudCopyChatIds: [],
            leaveChatIds: ["c-api", "c-pool"],
            privateChatIds: [],
          },
        },
      }),
    );
  });

  it("reopens the size question after adding a private bot and rechecks the plan", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const [bot, , , privateBot] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        bot,
        ...Array.from({ length: 999 }, (_, i) => ({
          ...bot,
          chatId: `child-${String(i)}`,
          parentChatId: bot.chatId,
        })),
        privateBot,
      ],
    };
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview")
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      const full = call.body.plan.privateChatIds.includes(privateBot.chatId);
      return Promise.resolve({
        kind: "preview",
        preview: { ...preview, refusals: full ? ["TOO_MANY_CHATS"] : [] },
      });
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const toggle = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await user.click(toggle());
    await screen.findByText(/1,001 chats: 1 too many/);
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(toggle());
    await continueMove(user);
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it.each(["shared", "private"])(
    "keeps the review accurate when a worker takes an excluded %s ID",
    async (kind) => {
      const user = userEvent.setup();
      const tree = LARGE_MOVE.chats
        .slice(0, 999)
        .map((chat) => ({ ...chat, ownerUserId: "user-second" }));
      const shared = INPUTS.chats[2];
      const scratch = INPUTS.chats[3];
      const inputs = {
        ...INPUTS,
        sources: INPUTS.sources.slice(0, 1),
        chats: [...tree, shared, scratch],
      };
      harness.inputs = inputs;
      const view = mount();
      await user.click(
        await screen.findByRole("button", { name: /Add private bots/ }),
      );
      const privateBox = () =>
        screen.getByRole("checkbox", { name: /Flame graph scratch/ });
      await user.click(privateBox());
      await screen.findByText(/Only 1,000 chats/);
      await user.click(privateBox());
      await user.click(
        screen.getByRole("checkbox", { name: /Compare pool sizes/ }),
      );
      await continueMove(user);
      await screen.findByTestId("task-move-start");
      const worker = {
        ...tree[1],
        chatId: kind === "shared" ? shared.chatId : scratch.chatId,
      };
      harness.inputs = {
        ...inputs,
        chats: [
          ...tree,
          worker,
          scratch,
          ...(kind === "shared" ? [] : [shared]),
        ],
      };
      view.rerender(reviewDialog());
      if (kind === "shared") {
        const undo = await screen.findByRole("button", {
          name: "Take it back",
        });
        expect(screen.queryByTestId("task-move-start")).toBeNull();
        expect(
          screen.getByRole("button", { name: "Check again" }),
        ).toBeTruthy();
        await user.click(undo);
      } else {
        await user.click(await screen.findByRole("button", { name: "Back" }));
        expect(privateBox().getAttribute("aria-checked")).toBe("false");
        expect(screen.getByRole("status").textContent).toContain(
          "1,000 of 1,000",
        );
        await continueMove(user);
      }
      expect(await startMove(user)).toMatchObject({
        privateChatIds: [],
        leaveChatIds: kind === "shared" ? [] : [shared.chatId],
      });
    },
  );
});
