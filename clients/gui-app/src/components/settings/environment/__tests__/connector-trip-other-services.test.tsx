import {
  page,
  LINEAR_DESCRIPTOR,
  LINEAR_ROW,
  stored,
  githubSide,
  type OpenedBot,
  openBot,
  toTab,
  toSentry,
  connectButton,
  waitForSentryPage,
  windowShown,
  browserReturns,
} from "./connector-trip-support";
import { githubConnectedResult } from "./environment-connectors-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ACME,
  addPress,
  descriptor as githubDescriptor,
  OFF,
  rowSaying,
} from "@/components/task-bots/bot-channels/github/__tests__/github-channel-test-support";
import {
  DISABLED_SLACK,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

describe("Other edits during a Sentry connection", () => {
  it("still has a removed trigger's Undo after the window was aside", async () => {
    stored.bindings = [LINEAR_ROW];
    stored.descriptors = [...stored.descriptors, LINEAR_DESCRIPTOR];
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Triggers/);
    const remove = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Remove Linear, /,
    });
    await waitFor(() => expect(remove.disabled).toBe(false));
    await bot.user.click(remove);
    await screen.findByRole("button", { name: /^Undo: / });
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    // The new trigger's form stands in for the list until it is closed.
    const form = await screen.findByRole("group", {
      name: "New Sentry trigger",
    });
    await bot.user.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: /^Undo: / })).toBeTruthy();
  });

  it("still says a Discord add failed after the window was aside", async () => {
    page.inDiscordServer = true;
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Channels/);
    await bot.user.click(
      await screen.findByRole("button", { name: "Add to Discord" }),
    );
    await screen.findByText("Couldn't add it. Try again.");
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    await toTab(bot.user, /^Channels/);
    expect(await screen.findByText("Couldn't add it. Try again.")).toBeTruthy();
  });

  it("still says a removal couldn't be saved when it failed while aside", async () => {
    stored.bindings = [LINEAR_ROW];
    stored.descriptors = [...stored.descriptors, LINEAR_DESCRIPTOR];
    let fail = (): void => undefined;
    page.failingRemoval = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Triggers/);
    const remove = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Remove Linear, /,
    });
    await waitFor(() => expect(remove.disabled).toBe(false));
    await bot.user.click(remove);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    await act(async () => {
      fail();
      await page.failingRemoval;
    });
    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(await screen.findByText("Couldn't save")).toBeTruthy();
  });
});
async function connectSentryWhileGithubWaits() {
  githubSide.accounts = [];
  stored.descriptors = [...stored.descriptors, githubDescriptor([])];
  const bot = await openBot(DISABLED_SLACK);
  await toTab(bot.user, /^Channels/);
  await bot.user.click(await addPress());
  await rowSaying("Finish connecting in your browser");
  await toSentry(bot.user);
  await bot.user.click(await connectButton());
  await waitForSentryPage();
  expect(windowShown()).toBe(false);
  return bot;
}

/** The browser comes back from GitHub's page. */
function githubReturns(bot: OpenedBot, ending: unknown): void {
  githubSide.ending = ending;
  const attemptId = bot.wire
    .prepares()
    .find(({ provider }) => provider === "github")?.attemptId;
  if (typeof attemptId !== "string") throw new Error("no GitHub attempt");
  act(() => {
    bot.runtime.receive({ attemptId, receipt: "B".repeat(43) });
  });
}

/** How often an attempt was asked how it ended. */
function statusReads(bot: OpenedBot): number {
  return bot.wire
    .attemptCalls()
    .filter(({ operation }) => operation === "status").length;
}

async function sentryEnds(bot: OpenedBot): Promise<void> {
  browserReturns(bot, "connected");
  await waitFor(() => expect(windowShown()).toBe(true));
  await toTab(bot.user, /^Channels/);
}

describe("a GitHub trip while the window is aside for Sentry", () => {
  it("still waits for GitHub, with its Cancel, once the window is back", async () => {
    const bot = await connectSentryWhileGithubWaits();

    await sentryEnds(bot);

    const row = await rowSaying("Finish connecting in your browser");
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeTruthy();
    // GitHub's page and Sentry's, each opened once.
    expect(bot.runtime.opened).toHaveLength(2);
  });

  it("has the bot on GitHub once the window is back, when GitHub connected meanwhile", async () => {
    const bot = await connectSentryWhileGithubWaits();
    githubSide.accounts = [ACME];
    bot.server.state.descriptors = [
      ...stored.descriptors.filter(({ provider }) => provider !== "github"),
      githubDescriptor([ACME]),
    ];
    bot.server.state.mentions = OFF;
    githubReturns(bot, githubConnectedResult(ACME));
    await waitFor(() =>
      expect(opsOf(bot.server, "mentions.update")).toHaveLength(1),
    );
    expect(windowShown()).toBe(false);

    await sentryEnds(bot);

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();
    expect(opsOf(bot.server, "mentions.update")).toHaveLength(1);
  });

  it("says why GitHub refused meanwhile once the window is back", async () => {
    const bot = await connectSentryWhileGithubWaits();
    githubReturns(bot, {
      kind: "refused",
      code: "connector_access_denied",
      reason: null,
    });
    await waitFor(() => expect(statusReads(bot)).toBe(1));
    expect(windowShown()).toBe(false);

    await sentryEnds(bot);

    await rowSaying("Cancelled on GitHub");
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();
    expect(bot.runtime.opened).toHaveLength(2);
  });
});
