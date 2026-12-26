import { button, claims, pressTelegram, SCAN } from "./telegram-setup-support";
import { act, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  TELEGRAM_SETUP_ID,
  createTelegramServer,
  telegramCodeUrl,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  DESKTOP_EDITOR,
  mountTelegram,
} from "@/components/task-bots/bot-channels/__tests__/telegram-test-mount";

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
