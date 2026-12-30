import { button, claims, pressTelegram, SCAN } from "./telegram-setup-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_SETUP_ID,
  createTelegramServer,
  opsOf,
  telegramCodeUrl,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  DESKTOP_EDITOR,
  answerWith,
  mountTelegram,
} from "@/components/task-bots/bot-channels/__tests__/telegram-test-mount";
import { setMobileApp } from "@/lib/mobile-app";

const RAN_OUT = telegramRead({ kind: "ran_out", setupId: TELEGRAM_SETUP_ID });
const UNFINISHED = telegramRead({
  kind: "unfinished",
  setupId: TELEGRAM_SETUP_ID,
  username: "triage_bot",
});
const GONE = telegramRead({
  kind: "gone",
  installKey: TELEGRAM_INSTALL_KEY,
  username: "triage_bot",
});

describe("setting Telegram up on a computer", () => {
  it("opens the panel at once, with a place for the code and then the code", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({ telegramClaimGate: gate.promise });
    const user = setupConnectorUser();
    mountTelegram(server, DESKTOP_EDITOR);

    await user.click(await screen.findByRole("button", { name: "Telegram" }));

    const panel = screen.getByRole("dialog", { name: "Telegram" });
    expect(within(panel).getByText(SCAN)).not.toBeNull();
    expect(button("Open Telegram").disabled).toBe(true);
    expect(button("Copy link").disabled).toBe(true);
    expect(screen.queryByRole("img", { name: SCAN })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Waiting for Telegram",
    );
    expect(button("Having trouble?")).not.toBeNull();
    expect(button("Cancel")).not.toBeNull();

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
  });

  it.each([
    ["is installed", true],
    ["isn't installed", false],
  ])(
    "opens the code's link on this computer where Telegram %s",
    async (_name, installed) => {
      const user = setupConnectorUser();
      const { queryClient, runnerHost } = mountTelegram(
        createTelegramServer({}),
        { ...DESKTOP_EDITOR, installed },
      );
      await pressTelegram(user);
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));

      await user.click(button("Open Telegram"));

      await waitFor(() =>
        expect(runnerHost.openedExternalLinks).toEqual([telegramCodeUrl(1)]),
      );
    },
  );

  it("copies a link that records nobody from beside the code", async () => {
    const server = createTelegramServer({});
    const user = setupConnectorUser();
    const { runnerHost } = mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    const code = screen.getByRole("img", { name: SCAN }).outerHTML;

    await user.click(button("Copy link"));

    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(telegramCodeUrl(2)),
    );
    expect(claims(server).at(-1)).toMatchObject({ kind: "plain" });
    expect(screen.getByRole("img", { name: SCAN }).outerHTML).toBe(code);
    await user.click(button("Open Telegram"));
    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([telegramCodeUrl(1)]),
    );
  });

  it.each([
    ["once", 1],
    ["twice", 2],
  ])(
    "ends the setup of a link still being made at Cancel, pressed %s",
    async (_name, presses) => {
      const error = vi.spyOn(toast, "error");
      const server = createTelegramServer({});
      const user = setupConnectorUser();
      const { queryClient } = mountTelegram(server, DESKTOP_EDITOR);
      await pressTelegram(user);
      const copied = await navigator.clipboard.readText();
      const gate = Promise.withResolvers<void>();
      server.state.telegramClaimGate = gate.promise;
      for (let press = 0; press < presses; press += 1)
        await user.click(button("Copy link"));
      expect(claims(server)).toHaveLength(2);
      await user.click(button("Cancel"));
      await waitFor(() =>
        expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
      );

      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() =>
        expect(opsOf(server, "telegram.cancel")).toHaveLength(2),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(server.state.telegram.state.kind).toBe("none");
      expect(await navigator.clipboard.readText()).toBe(copied);
      expect(screen.queryByRole("status")).toBeNull();
      expect(error).not.toHaveBeenCalled();
    },
  );

  it("offers no help with a setup that a late cancel is ending", async () => {
    const claimed = Promise.withResolvers<void>();
    const server = createTelegramServer({ telegramClaimGate: claimed.promise });
    const user = setupConnectorUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await user.click(await screen.findByRole("button", { name: "Telegram" }));
    await waitFor(() => expect(claims(server)).toHaveLength(1));
    await user.click(button("Cancel"));
    const cancelled = Promise.withResolvers<void>();
    server.state.telegramWriteGate = cancelled.promise;

    await act(async () => {
      claimed.resolve();
      await claimed.promise;
    });
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
    );
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    const help = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Having trouble?",
    });
    expect(help.disabled).toBe(true);

    await act(async () => {
      cancelled.resolve();
      await cancelled.promise;
    });
    await waitFor(() => expect(button("Telegram").disabled).toBe(false));
  });

  it("can be started again once a link cancelled in the making has ended", async () => {
    const server = createTelegramServer({});
    const user = setupConnectorUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    const gate = Promise.withResolvers<void>();
    server.state.telegramClaimGate = gate.promise;
    await user.click(button("Copy link"));
    await user.click(button("Cancel"));
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
    );
    expect(button("Telegram").disabled).toBe(true);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(button("Telegram").disabled).toBe(false));
    expect(opsOf(server, "telegram.cancel")).toHaveLength(2);
    await pressTelegram(user);
    expect(server.state.telegram.state.kind).toBe("waiting");
  });

  it("keeps the row when the panel closes, and Cancel takes both away", async () => {
    const server = createTelegramServer({});
    const user = setupConnectorUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);

    await user.click(button("Close Telegram"));
    expect(screen.queryByRole("img", { name: SCAN })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Waiting for Telegram",
    );

    await user.click(button("Cancel"));

    await screen.findByRole("button", { name: "Telegram" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
    );
  });

  it("opens the panel again from Having trouble, with the focus inside it", async () => {
    const user = setupConnectorUser();
    mountTelegram(createTelegramServer({}), DESKTOP_EDITOR);
    await pressTelegram(user);
    await user.click(button("Close Telegram"));

    await user.click(button("Having trouble?"));
    await user.click(screen.getByRole("menuitem", { name: "Open again" }));

    const panel = await screen.findByRole("dialog", { name: "Telegram" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(panel.contains(document.activeElement)).toBe(true),
    );
  });

  it("copies a link that records nobody", async () => {
    const server = createTelegramServer({
      telegram: telegramRead({
        kind: "waiting",
        setupId: TELEGRAM_SETUP_ID,
        endsAt: Date.now() + 60_000,
        startedByMe: false,
        startedByName: "Sam",
      }),
    });
    const user = setupConnectorUser();
    mountTelegram(server, DESKTOP_EDITOR);

    await user.click(
      await screen.findByRole("button", { name: "Having trouble?" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Copy link" }));

    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(telegramCodeUrl(1)),
    );
    expect(claims(server)).toMatchObject([{ kind: "plain" }]);
  });
});

describe("the row's line and focus when the setup ends under an open code", () => {
  it.each([
    [
      "connects",
      telegramRead(telegramConnected({})),
      "@triage_bot",
      "Open in Telegram",
    ],
    ["runs out", RAN_OUT, "The code ran out.", "New code"],
  ])(
    "keeps the status line and moves the focus when the bot %s",
    async (_name, next, words, focused) => {
      const server = createTelegramServer({});
      const user = setupConnectorUser();
      const view = mountTelegram(server, DESKTOP_EDITOR);
      await pressTelegram(user);
      const line = screen.getByRole("status", { name: "" });
      expect(line.textContent).toContain("Waiting for Telegram");

      await answerWith(view, server, next);

      await waitFor(() => expect(line.textContent).toContain(words));
      expect(line.isConnected).toBe(true);
      expect(document.activeElement).toBe(button(focused));
    },
  );

  it("closes the panel when someone else's setup takes its place", async () => {
    const server = createTelegramServer({});
    const user = setupConnectorUser();
    const view = mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);

    await answerWith(
      view,
      server,
      telegramRead({
        kind: "waiting",
        setupId: "44444444-4444-4444-8444-444444444444",
        endsAt: Date.parse("2027-01-01T00:00:00.000Z"),
        startedByMe: false,
        startedByName: "Sam",
      }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Telegram" })).toBeNull(),
    );
    expect(screen.getByRole("status").textContent).toContain("Waiting for");
  });
});

describe("what a setup that stopped says", () => {
  it.each([
    ["a code that ran out", RAN_OUT, "The code ran out.", "New code"],
    ["a deleted bot", GONE, "Deleted in Telegram", "Add again"],
  ])(
    "says so for %s, and starts again",
    async (_name, telegram, words, label) => {
      const server = createTelegramServer({ telegram });
      const user = setupConnectorUser();
      mountTelegram(server, DESKTOP_EDITOR);

      expect((await screen.findByRole("status")).textContent).toBe(words);
      expect(button("Dismiss")).not.toBeNull();
      await user.click(button(label));

      await screen.findByRole("img", { name: SCAN });
      expect(claims(server)).toMatchObject([{ overLimit: false }]);
    },
  );

  it.each([
    {
      name: "no code",
      failure: { kind: "unavailable" },
      words: "Couldn’t make a code.",
      label: "Try again",
      overLimit: false,
    },
    {
      name: "the limit",
      failure: { kind: "telegram_limit", count: 20 },
      words: "You have 20 Telegram bots. Delete one in Telegram first.",
      label: "Try anyway",
      overLimit: true,
    },
  ] as const)(
    "says so for $name, and asks again",
    async ({ failure, words, label, overLimit }) => {
      const server = createTelegramServer({ telegramClaimFailure: failure });
      const user = setupConnectorUser();
      mountTelegram(server, DESKTOP_EDITOR);
      await user.click(await screen.findByRole("button", { name: "Telegram" }));

      await screen.findByText(words);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(button("Dismiss")).not.toBeNull();
      server.state.telegramClaimFailure = null;
      await user.click(button(label));

      await screen.findByRole("img", { name: SCAN });
      expect(claims(server).at(-1)).toMatchObject({ overLimit });
    },
  );

  it("finishes an unfinished bot, busy and pressed only once", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({
      telegram: UNFINISHED,
      telegramWriteGate: gate.promise,
    });
    const user = setupConnectorUser();
    mountTelegram(server, DESKTOP_EDITOR);

    expect((await screen.findByRole("status")).textContent).toBe(
      "Created in Telegram, not connected.",
    );
    expect(button("Dismiss")).not.toBeNull();
    const finish = button("Finish");
    await user.click(finish);

    expect(finish.disabled).toBe(true);
    await user.click(finish);
    expect(opsOf(server, "telegram.finish")).toHaveLength(1);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    expect(await screen.findByText("@triage_bot")).not.toBeNull();
  });

  it.each([
    [
      "waiting",
      telegramRead({
        kind: "waiting",
        setupId: TELEGRAM_SETUP_ID,
        endsAt: Date.parse("2027-01-01T00:00:00.000Z"),
        startedByMe: true,
        startedByName: "Sam",
      }),
      ["Having trouble?", "Cancel"],
    ],
    ["ran out", RAN_OUT, ["New code", "Dismiss"]],
    ["unfinished", UNFINISHED, ["Finish", "Dismiss"]],
  ] as const)(
    "disables setup actions while locked for %s",
    async (_name, telegram, actions) => {
      mountTelegram(createTelegramServer({ telegram }), {
        ...DESKTOP_EDITOR,
        locked: true,
      });
      await screen.findByRole("status");

      for (const name of actions) {
        expect(button(name).disabled).toBe(true);
      }
    },
  );
});

describe("dismissing a new code that failed", () => {
  it.each([
    ["a code that ran out", RAN_OUT, "New code"],
    ["a deleted bot", GONE, "Add again"],
  ])(
    "leaves nothing after one Dismiss, over %s",
    async (_name, telegram, again) => {
      const server = createTelegramServer({
        telegram,
        telegramClaimFailure: { kind: "unavailable" },
      });
      const user = setupConnectorUser();
      mountTelegram(server, DESKTOP_EDITOR);
      await user.click(await screen.findByRole("button", { name: again }));
      await screen.findByText("Couldn’t make a code.");

      await user.click(button("Dismiss"));

      await screen.findByRole("button", { name: "Telegram" });
      expect(screen.queryByRole("status")).toBeNull();
      expect(opsOf(server, "telegram.dismiss")).toHaveLength(1);
    },
  );
});

describe("a Cancel that fails", () => {
  it("leaves the row waiting with the code it had", async () => {
    const server = createTelegramServer({
      telegramWriteFailure: { kind: "unavailable" },
    });
    const user = setupConnectorUser();
    const view = mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    await user.click(button("Close Telegram"));

    await user.click(button("Cancel"));
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    expect(screen.getByRole("status").textContent).toContain(
      "Waiting for Telegram",
    );
    await user.click(button("Having trouble?"));
    await user.click(screen.getByRole("menuitem", { name: "Open again" }));

    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(claims(server)).toHaveLength(1);
  });
});

describe("setting Telegram up on a phone", () => {
  beforeEach(() => setMobileApp(true));

  it.each([
    ["installed", true],
    ["unknown", "unknown"],
  ] as const)(
    "opens the link in Telegram, with no panel, when it is %s",
    async (_name, installed) => {
      const user = setupConnectorUser();
      const { runnerHost } = mountTelegram(createTelegramServer({}), {
        ...DESKTOP_EDITOR,
        installed,
      });

      await user.click(await screen.findByRole("button", { name: "Telegram" }));

      await waitFor(() =>
        expect(runnerHost.openedExternalLinks).toEqual([telegramCodeUrl(1)]),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  async function pressWithoutTelegram(server: Server) {
    const user = setupConnectorUser();
    const view = mountTelegram(server, DESKTOP_EDITOR);
    await screen.findByRole("button", { name: "Telegram" });
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    await user.click(button("Telegram"));
    expect(screen.getByRole("status").textContent).toBe(
      "Telegram isn’t on this phone",
    );
    return { user, ...view };
  }

  it("goes back to the code that ran out on Cancel, and sends nothing", async () => {
    const server = createTelegramServer({ telegram: RAN_OUT });
    const user = setupConnectorUser();
    const view = mountTelegram(server, DESKTOP_EDITOR);
    await screen.findByRole("button", { name: "New code" });
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    await user.click(button("New code"));
    await screen.findByText("Telegram isn’t on this phone");

    await user.click(button("Cancel"));

    expect(screen.getByRole("status").textContent).toBe("The code ran out.");
    expect(opsOf(server, "telegram.dismiss")).toEqual([]);
    expect(claims(server)).toEqual([]);
  });

  it.each(["closes", "shows another bot"] as const)(
    "opens no late link once the editor %s",
    async (change) => {
      const gate = Promise.withResolvers<void>();
      const server = createTelegramServer({ telegramClaimGate: gate.promise });
      const user = setupConnectorUser();
      const view = mountTelegram(server, {
        ...DESKTOP_EDITOR,
        installed: true,
      });
      await user.click(await screen.findByRole("button", { name: "Telegram" }));
      await waitFor(() => expect(claims(server)).toHaveLength(1));

      if (change === "closes") cleanup();
      else {
        view.show({ ...BOT, botChatId: "chat-2" });
        // The other bot's own read answers before the claim does.
        await screen.findByRole("button", { name: "Telegram" });
        expect(opsOf(server, "telegram.get").at(-1)?.bot.botChatId).toBe(
          "chat-2",
        );
      }
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

      expect(view.runnerHost.openedExternalLinks).toEqual([]);
    },
  );

  it("says Telegram isn't there, and Cancel takes that away", async () => {
    const server = createTelegramServer({});
    const { user } = await pressWithoutTelegram(server);

    await user.click(button("Cancel"));

    expect(screen.queryByRole("status")).toBeNull();
    expect(claims(server)).toEqual([]);
  });

  it.each([
    [
      "android",
      "Mozilla/5.0 (Linux; Android 15)",
      "https://play.google.com/store/apps/details?id=org.telegram.messenger",
    ],
    [
      "ios",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      "https://apps.apple.com/app/telegram-messenger/id686449807",
    ],
  ])("claims and opens the %s store on Get", async (_name, agent, store) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    const server = createTelegramServer({});
    const { user, runnerHost } = await pressWithoutTelegram(server);

    await user.click(button("Get"));

    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([store]),
    );
    expect(claims(server)).toHaveLength(1);
  });
});
