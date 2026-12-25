import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_SETUP_ID,
  createTelegramServer,
  opsOf,
  signIn,
  signOut,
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

const SCAN = "Scan to create your Telegram bot";

beforeEach(() => signIn("user-1"));

afterEach(() => {
  cleanup();
  signOut();
  setMobileApp(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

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

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function claims(server: Server) {
  return opsOf(server, "telegram.claim").map((claim) => claim.write);
}

/** Presses Telegram and waits for the code. */
async function pressTelegram(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "Telegram" }));
  await screen.findByRole("img", { name: SCAN });
}

describe("setting Telegram up on a computer", () => {
  it("opens the panel at once, with a place for the code and then the code", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({ telegramClaimGate: gate.promise });
    const user = userEvent.setup();
    mountTelegram(server, DESKTOP_EDITOR);

    await user.click(await screen.findByRole("button", { name: "Telegram" }));

    const panel = screen.getByRole("dialog", { name: "Telegram" });
    expect(within(panel).getByText(SCAN)).not.toBeNull();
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

  it("offers to open the code on this computer where Telegram is installed", async () => {
    const server = createTelegramServer({});
    const user = userEvent.setup();
    const { runnerHost } = mountTelegram(server, {
      ...DESKTOP_EDITOR,
      installed: true,
    });
    await pressTelegram(user);

    await user.click(
      await screen.findByRole("button", { name: "Open on this computer" }),
    );

    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([telegramCodeUrl(1)]),
    );
  });

  it("offers no opening where Telegram isn't installed", async () => {
    const user = userEvent.setup();
    const { queryClient } = mountTelegram(
      createTelegramServer({}),
      DESKTOP_EDITOR,
    );
    await pressTelegram(user);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(
      screen.queryByRole("button", { name: "Open on this computer" }),
    ).toBeNull();
  });

  it("keeps the row when the panel closes, and Cancel takes both away", async () => {
    const server = createTelegramServer({});
    const user = userEvent.setup();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);

    await user.click(button("Close Telegram"));
    expect(screen.queryByRole("img", { name: SCAN })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Waiting for Telegram",
    );

    await user.click(button("Cancel"));

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByRole("button", { name: "Telegram" }),
    ).not.toBeNull();
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
    );
  });

  it("opens the panel again from Having trouble, with the focus inside it", async () => {
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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

describe("a code that ends while the panel is open", () => {
  function fakeUser() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    return userEvent.setup({
      advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
    });
  }

  async function advance(elapsed: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(elapsed);
    });
  }

  const SECOND = 1_000;
  const MINUTE = 60 * SECOND;

  async function openOnThisComputer(user: UserEvent): Promise<void> {
    await user.click(button("Open on this computer"));
  }

  it("is replaced at nine of its ten minutes, in the same setup, and stays on screen", async () => {
    const server = createTelegramServer({});
    const user = fakeUser();
    const { runnerHost } = mountTelegram(server, {
      ...DESKTOP_EDITOR,
      installed: true,
    });
    await pressTelegram(user);

    await advance(9 * MINUTE - 5 * SECOND);
    expect(claims(server)).toHaveLength(1);

    await advance(10 * SECOND);
    expect(claims(server)).toHaveLength(2);

    await advance(3 * MINUTE);
    expect(server.state.telegram.state).toMatchObject({
      kind: "waiting",
      setupId: TELEGRAM_SETUP_ID,
    });
    expect(screen.getByRole("img", { name: SCAN })).not.toBeNull();
    await openOnThisComputer(user);
    expect(runnerHost.openedExternalLinks).toEqual([telegramCodeUrl(2)]);
  });

  it.each<{
    readonly name: string;
    readonly lives: Partial<Server["state"]>;
    readonly after: number;
  }>([
    {
      name: "after nine minutes for a code that seems to last far longer",
      lives: {
        telegramCodeLifeMs: 50 * 60_000,
        telegramSetupLifeMs: 120 * 60_000,
      },
      after: 9 * 60_000,
    },
    {
      name: "after a minute, no sooner, for a code that seems to end in seconds",
      lives: { telegramClockAheadMs: 10 * 60_000 - 10_000 },
      after: 60_000,
    },
    {
      name: "a minute before a five minute code ends",
      lives: { telegramCodeLifeMs: 5 * 60_000 },
      after: 4 * 60_000,
    },
  ])("is replaced $name", async ({ lives, after }) => {
    const server = createTelegramServer(lives);
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);

    await advance(after - 5 * SECOND);
    expect(claims(server)).toHaveLength(1);

    await advance(10 * SECOND);
    expect(claims(server)).toHaveLength(2);
  });

  it("retries a failed renewal 25 seconds later and replaces the code once the failure clears", async () => {
    const server = createTelegramServer({});
    const user = fakeUser();
    const { runnerHost } = mountTelegram(server, {
      ...DESKTOP_EDITOR,
      installed: true,
    });
    await pressTelegram(user);
    server.state.telegramClaimFailure = { kind: "unavailable" };

    await advance(9 * MINUTE);
    expect(claims(server)).toHaveLength(2);

    await advance(20 * SECOND);
    expect(claims(server)).toHaveLength(2);

    server.state.telegramClaimFailure = null;
    await advance(10 * SECOND);
    expect(claims(server)).toHaveLength(3);
    expect(screen.getByRole("img", { name: SCAN })).not.toBeNull();

    await openOnThisComputer(user);
    expect(runnerHost.openedExternalLinks).toEqual([telegramCodeUrl(2)]);
  });

  it("stays until it ends when it can't be renewed, with bounded retries, and then says it ran out", async () => {
    const server = createTelegramServer({});
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    server.state.telegramClaimFailure = { kind: "unavailable" };

    await advance(9 * MINUTE);
    expect(claims(server)).toHaveLength(2);
    await advance(25 * SECOND);
    expect(claims(server)).toHaveLength(3);
    await advance(25 * SECOND);
    expect(claims(server)).toHaveLength(4);
    expect(screen.getByRole("img", { name: SCAN })).not.toBeNull();

    await advance(MINUTE);
    expect(screen.getByRole("status").textContent).toBe("The code ran out.");
    expect(screen.queryByRole("img", { name: SCAN })).toBeNull();

    await advance(5 * MINUTE);
    expect(claims(server)).toHaveLength(4);
  });

  it("stays for ten minutes after its claim on a clock eight minutes ahead, when it can't be renewed", async () => {
    const server = createTelegramServer({ telegramClockAheadMs: 8 * MINUTE });
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    server.state.telegramClaimFailure = { kind: "unavailable" };

    await advance(9 * MINUTE + 50 * SECOND);
    expect(claims(server).length).toBeGreaterThan(1);
    expect(screen.getByRole("img", { name: SCAN })).not.toBeNull();

    await advance(15 * SECOND);
    expect(screen.queryByRole("img", { name: SCAN })).toBeNull();
  });

  it("opens the panel again on New code while its renewal is still out, and draws that code", async () => {
    const server = createTelegramServer({});
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    const gate = Promise.withResolvers<void>();
    server.state.telegramClaimGate = gate.promise;
    await advance(10 * MINUTE + 5 * SECOND);
    expect(screen.queryByRole("dialog", { name: "Telegram" })).toBeNull();
    expect(button("New code").disabled).toBe(false);

    await user.click(button("New code"));

    expect(screen.getByRole("dialog", { name: "Telegram" })).not.toBeNull();
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(claims(server)).toHaveLength(2);
  });

  it("closes at 10 minutes under a far-future code while offline, and claims a fresh code once back online", async () => {
    const server = createTelegramServer({
      telegramCodeLifeMs: 50 * MINUTE,
      telegramSetupLifeMs: 120 * MINUTE,
    });
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    server.state.telegramReadFailure = { kind: "unavailable" };
    server.state.telegramClaimFailure = { kind: "unavailable" };

    await advance(9 * MINUTE + 55 * SECOND);
    expect(claims(server)).toHaveLength(4);
    expect(screen.getByRole("img", { name: SCAN })).not.toBeNull();

    await advance(10 * SECOND);
    expect(screen.queryByRole("dialog", { name: "Telegram" })).toBeNull();
    expect(screen.queryByRole("img", { name: SCAN })).toBeNull();

    server.state.telegramReadFailure = null;
    server.state.telegramClaimFailure = null;
    await user.click(button("Having trouble?"));
    await user.click(screen.getByRole("menuitem", { name: "Open again" }));

    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(claims(server)).toHaveLength(5);
  });

  it("is not replaced when the setup ends with it", async () => {
    const server = createTelegramServer({
      telegramCodeLifeMs: 2 * 60_000,
      telegramSetupLifeMs: 2 * 60_000,
    });
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);

    await advance(10 * 60_000);

    expect(claims(server)).toHaveLength(1);
  });

  it("is not replaced once the panel is closed", async () => {
    const server = createTelegramServer({ telegramCodeLifeMs: 2 * 60_000 });
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    await user.click(button("Close Telegram"));

    await advance(10 * 60_000);

    expect(claims(server)).toHaveLength(1);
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
      const user = userEvent.setup();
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
    const user = userEvent.setup();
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
      const user = userEvent.setup();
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
      const user = userEvent.setup();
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
    const user = userEvent.setup();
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
      const user = userEvent.setup();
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
    const user = userEvent.setup();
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
      const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
      const user = userEvent.setup();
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
