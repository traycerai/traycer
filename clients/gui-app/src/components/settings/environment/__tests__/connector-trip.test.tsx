import {
  settings,
  sentryRows,
  WEBHOOK_DESCRIPTOR,
  stored,
  openBot,
  toTab,
  toSentry,
  connectButton,
  sentryRow,
  waitForSentryPage,
  connectFromBot,
  windowShown,
  browserReturns,
  expectBackAsLeft,
} from "./connector-trip-support";
import { sentryServiceRow } from "./environment-connectors-plain-row-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SENTRY_DESCRIPTOR } from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import { DISABLED_SLACK } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { chooseTrouble } from "./connector-list-test-support";

describe("Connect for Sentry in a bot's window", () => {
  it("opens Sentry's page at once and steps aside, and is back as left once connected", async () => {
    const bot = await connectFromBot();
    expect(bot.runtime.opened).toHaveLength(1);
    expect(windowShown()).toBe(false);

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
    await expectBackAsLeft(bot.user);
  });

  it("comes back on the trigger's form after a first Connect, however late the bot's services are read", async () => {
    stored.descriptors = [
      { ...SENTRY_DESCRIPTOR, installs: [] },
      WEBHOOK_DESCRIPTOR,
    ];
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Triggers/);
    await bot.user.click(
      await screen.findByRole("button", { name: "Add by hand" }),
    );
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    const send = vi.spyOn(bot.server.client, "send");
    const answer = send.getMockImplementation();
    if (answer === undefined) throw new Error("The server doesn't answer.");
    send.mockImplementation(async (request, origin) => {
      const result = await answer(request, origin);
      if (result.kind !== "ok" || result.answer.op !== "descriptors.list")
        return result;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const { descriptors } = result.answer;
      return {
        kind: "ok",
        answer: {
          op: "descriptors.list",
          descriptors: {
            ...descriptors,
            providers: [SENTRY_DESCRIPTOR, WEBHOOK_DESCRIPTOR],
          },
        },
      };
    });

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(screen.queryByRole("button", { name: "Connect Sentry" })).toBeNull();
    expect(
      screen.getByRole("group", { name: "New Sentry trigger" }),
    ).toBeTruthy();
  });

  it("comes back without a word on the row's Cancel", async () => {
    const bot = await connectFromBot();
    expect(windowShown()).toBe(false);

    await bot.user.click(
      within(sentryRow()).getByRole("button", { name: "Cancel" }),
    );

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    await expectBackAsLeft(bot.user);
  });

  it("comes back with the reason on Triggers when Sentry refuses", async () => {
    const bot = await connectFromBot();

    browserReturns(bot, "refused");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "You cancelled in Sentry",
    );
    await expectBackAsLeft(bot.user);
  });

  it("comes back connected after the browser's code is typed in the row", async () => {
    const bot = await connectFromBot();
    await chooseTrouble("Sentry", "Enter return code");
    const row = within(sentryRow());
    await bot.user.type(row.getByLabelText("Return code"), "7K4MQ2XD");
    const connect = row.getByRole<HTMLButtonElement>("button", {
      name: "Connect",
    });
    await waitFor(() => expect(connect.disabled).toBe(false));

    await bot.user.click(connect);

    await expectBackAsLeft(bot.user);
  });

  it.each(["sentry_admin_required", "service_permission"] as const)(
    "stays on the row with its message to copy when the role is refused: %s",
    async (ending) => {
      const bot = await connectFromBot();

      browserReturns(bot, ending);

      expect(
        await within(sentryRow()).findByRole("button", {
          name: "Copy message",
        }),
      ).toBeTruthy();
      await act(() => Promise.resolve());
      expect(settings.getState().open).toBe(true);
      expect(windowShown()).toBe(false);

      act(() => settings.setState({ open: false }));
      await waitFor(() => expect(windowShown()).toBe(true));
      expect(screen.getByText("Your Sentry role can't add apps")).toBeTruthy();
    },
  );

  it("comes back connected, without the refusal, when Try again connects after a refused role", async () => {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    browserReturns(bot, "sentry_admin_required");
    await bot.user.click(
      await within(sentryRow()).findByRole("button", { name: "Try again" }),
    );
    await waitForSentryPage();

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    expect(screen.queryByText("Your Sentry role can't add apps")).toBeNull();
    expect(
      await screen.findByRole("group", { name: "New Sentry trigger" }),
    ).toBeTruthy();
  });

  it.each([
    { button: "Dismiss", says: true },
    { button: "Cancel", says: false },
  ])(
    "comes back from a refused role on the row's $button",
    async ({ button, says }) => {
      const bot = await connectFromBot();
      browserReturns(bot, "sentry_admin_required");
      const again = await within(sentryRow()).findByRole("button", {
        name: "Try again",
      });
      if (button === "Cancel") {
        await bot.user.click(again);
        await waitForSentryPage();
      }

      await bot.user.click(
        within(sentryRow()).getByRole("button", { name: button }),
      );

      await waitFor(() => expect(windowShown()).toBe(true));
      expect(settings.getState().open).toBe(false);
      expect(
        screen.queryByText("Your Sentry role can't add apps") !== null,
      ).toBe(says);
    },
  );

  it("says that the role is too low when another person's approved request stays", async () => {
    sentryRows.now = sentryServiceRow({
      status: "awaiting_approval",
      statusReason: "sentry_admin_approved",
      approval: null,
      tools: null,
    });
    const bot = await connectFromBot();

    browserReturns(bot, "awaiting_approval");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    expect(screen.getByText("Your Sentry role can't add apps")).toBeTruthy();
  });

  it("opens Sentry's page once for two quick presses", async () => {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    const connect = await connectButton();

    act(() => {
      connect.click();
      connect.click();
    });

    await waitForSentryPage();
    expect(bot.wire.prepares()).toHaveLength(1);
    expect(bot.runtime.opened).toHaveLength(1);
  });
});
