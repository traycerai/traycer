import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_SETUP_ID,
  createServer,
  opsOf,
  signIn,
  signOut,
  telegramCodeUrl,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  DESKTOP_EDITOR,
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
    const server = createServer({ telegramClaimGate: gate.promise });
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
    const server = createServer({});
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
    const { queryClient } = mountTelegram(createServer({}), DESKTOP_EDITOR);
    await pressTelegram(user);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(
      screen.queryByRole("button", { name: "Open on this computer" }),
    ).toBeNull();
  });

  it("keeps the row when the panel closes, and Cancel takes both away", async () => {
    const server = createServer({});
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
    mountTelegram(createServer({}), DESKTOP_EDITOR);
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
    const server = createServer({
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

  it.each([
    {
      name: "ends early",
      telegramCodeLifeMs: 10_000,
      stillOne: 55_000,
      then: 10_000,
    },
    {
      name: "lasts longer",
      telegramCodeLifeMs: 5 * 60_000,
      stillOne: 4 * 60_000,
      then: 65_000,
    },
  ])(
    "is replaced, and never within a minute of the last claim, when it $name",
    async ({ telegramCodeLifeMs, stillOne, then }) => {
      const server = createServer({ telegramCodeLifeMs });
      const user = fakeUser();
      mountTelegram(server, DESKTOP_EDITOR);
      await pressTelegram(user);

      await advance(stillOne);
      expect(claims(server)).toHaveLength(1);

      await advance(then);
      expect(claims(server)).toHaveLength(2);
    },
  );

  it("is not replaced when the setup ends with it", async () => {
    const server = createServer({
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
    const server = createServer({ telegramCodeLifeMs: 2 * 60_000 });
    const user = fakeUser();
    mountTelegram(server, DESKTOP_EDITOR);
    await pressTelegram(user);
    await user.click(button("Close Telegram"));

    await advance(10 * 60_000);

    expect(claims(server)).toHaveLength(1);
  });
});

describe("what a setup that stopped says", () => {
  it.each([
    ["a code that ran out", RAN_OUT, "The code ran out.", "New code"],
    ["a deleted bot", GONE, "Deleted in Telegram", "Add again"],
  ])(
    "says so for %s, and starts again",
    async (_name, telegram, words, label) => {
      const server = createServer({ telegram });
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
      const server = createServer({ telegramClaimFailure: failure });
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
    const server = createServer({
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
      const { runnerHost } = mountTelegram(createServer({}), {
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

  it("says Telegram isn't there, and Cancel takes that away", async () => {
    const server = createServer({});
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
    const server = createServer({});
    const { user, runnerHost } = await pressWithoutTelegram(server);

    await user.click(button("Get"));

    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([store]),
    );
    expect(claims(server)).toHaveLength(1);
  });
});
