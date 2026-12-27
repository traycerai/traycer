import { toast } from "sonner";
import {
  listening,
  type Cloud,
  draw,
  openBot,
  AT,
  clock,
  WEBHOOK,
  answered,
  opening,
  BOT,
  BOT_KEY,
  botToPick,
} from "./pagerduty-bot-row-test-support";
import { setupConnectorUser } from "@/__tests__/connector-user";

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { PagerDutyTestReport } from "@traycer-clients/shared/environment/pagerduty-test";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";

import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

import { connectorNamed, standingOf } from "./connector-list-test-support";

import { EVENTS_INSTALL_KEY } from "./environment-connectors-plain-row-fixtures";
import { settled } from "./environment-connectors-plain-row-support";

/** Picks the one bot in PagerDuty's "Add a bot". */
async function addToBot(): Promise<void> {
  await setupConnectorUser().click(await botToPick("option"));
  const options = await screen.findAllByRole("option");
  expect(options.at(-1)?.textContent).toBe("All services");
  await setupConnectorUser().click(
    await screen.findByRole("option", { name: "checkout-api" }),
  );
}

describe("PagerDuty's test, before a bot's first incident", () => {
  const report = (over: Partial<PagerDutyTestReport>): PagerDutyTestReport => ({
    installKey: "webhook-install",
    ownershipGeneration: "webhook-generation",
    state: "on",
    testAskedAt: null,
    testArrivedAt: null,
    ...over,
  });
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const quiet = [listening({ lastEvent: null })];

  async function drawTest(
    given: Partial<Cloud>,
    webhook: () => PagerDutyTestReport,
  ) {
    const drawn = await draw({ bots: quiet, ...given }, webhook);
    const bot = await openBot("PagerDuty");
    await waitFor(() =>
      expect(
        drawn.harness.cloudRequests.some(({ url }) => url.endsWith("/webhook")),
      ).toBe(true),
    );
    await settled(drawn.harness);
    return { ...drawn, bot };
  }

  it("says when it arrived", async () => {
    const { bot } = await drawTest({}, () => report({ testArrivedAt: AT }));

    expect(
      within(bot).getByText(`PagerDuty test arrived ${clock(AT)}`),
    ).toBeTruthy();
  });

  it.each(["off", "paused", "deleted"])(
    "says nothing of it while the webhook is %s",
    async (state) => {
      const { bot } = await drawTest({}, () =>
        report({ state, testAskedAt: ago(120_000), testArrivedAt: AT }),
      );

      expect(within(bot).queryByText(/PagerDuty test/u)).toBeNull();
    },
  );

  it("says nothing while the first one may still be on its way", async () => {
    const { bot } = await drawTest({}, () =>
      report({ testAskedAt: ago(1_000) }),
    );

    expect(within(bot).queryByText(/PagerDuty test/u)).toBeNull();
  });

  it("says nothing of a late one any more once the report leaves it out", async () => {
    let current = report({ testAskedAt: ago(61_000) });
    const { bot, harness } = await drawTest({}, () => current);
    expect(within(bot).getByText("PagerDuty test didn't arrive")).toBeTruthy();

    // An incident arrived, for whichever bot.
    current = report({ testAskedAt: null });
    await act(() =>
      harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("pagerduty-test"),
      }),
    );

    await waitFor(() =>
      expect(within(bot).queryByText(/PagerDuty test/u)).toBeNull(),
    );
    expect(within(bot).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers no other try to a person who can't edit", async () => {
    const { bot } = await drawTest({ role: "viewer" }, () =>
      report({ testAskedAt: ago(61_000) }),
    );

    expect(within(bot).getByText("PagerDuty test didn't arrive")).toBeTruthy();
    expect(within(bot).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("asks once for another, for the connection the row showed", async () => {
    let current = report({ testAskedAt: ago(61_000) });
    const { bot, harness } = await drawTest({}, () => current);
    const answer = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `POST ${WEBHOOK}/ask-test`,
      () => answer.promise,
    );
    const again = within(bot).getByRole("button", { name: "Try again" });

    await setupConnectorUser().click(again);
    await waitFor(() => expect(again.hasAttribute("disabled")).toBe(true));
    await setupConnectorUser().click(again);
    current = report({ testAskedAt: ago(0) });
    await act(async () => {
      answer.resolve(answered(current));
      await answer.promise;
    });
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    await settled(harness);

    // Sent, and still waiting for PagerDuty.
    expect(again.hasAttribute("disabled")).toBe(true);
    const posts = harness.cloudRequests.filter(
      ({ method }) => method === "POST",
    );
    expect(posts.map(({ body }) => body)).toEqual([
      {
        installKey: "webhook-install",
        ownershipGeneration: "webhook-generation",
      },
    ]);

    const arrivedAt = ago(0);
    current = { ...current, testArrivedAt: arrivedAt };
    // Its own next read, which leaves the list of bots open.
    await act(() =>
      harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("pagerduty-test"),
      }),
    );

    expect(
      await within(bot).findByText(
        `PagerDuty test arrived ${clock(arrivedAt)}`,
      ),
    ).toBeTruthy();
  });

  it("says when asking for another failed, and clears that once a later ask works", async () => {
    let current = report({ testAskedAt: ago(61_000) });
    const { bot, harness } = await drawTest({}, () => current);
    harness.cloudResponses.set(`POST ${WEBHOOK}/ask-test`, () => ({
      status: 503,
      text: JSON.stringify({ code: "connector_unavailable" }),
    }));

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Try again" }),
    );

    expect(
      await within(bot).findByText("Couldn't ask PagerDuty for its test."),
    ).toBeTruthy();
    await settled(harness);
    expect(within(bot).queryByText("PagerDuty test didn't arrive")).toBeNull();
    const again = within(bot).getByRole("button", { name: "Try again" });
    expect(again.hasAttribute("disabled")).toBe(false);

    harness.cloudResponses.set(`POST ${WEBHOOK}/ask-test`, () => {
      current = report({ testAskedAt: ago(0) });
      return answered(current);
    });
    await setupConnectorUser().click(again);

    await waitFor(() =>
      expect(
        within(bot).queryByText("Couldn't ask PagerDuty for its test."),
      ).toBeNull(),
    );
    expect(within(bot).getByText("PagerDuty test didn't arrive")).toBeTruthy();
    expect(again.hasAttribute("disabled")).toBe(true);
  });
});

describe("adding PagerDuty to a bot", () => {
  it("asks for a service after the bot and keeps All services last", async () => {
    await draw({}, null);
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Add a bot" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("option", { name: /Build bot/u }),
    );
    const picker = await screen.findByRole("listbox");
    const options = within(picker).getAllByRole("option");

    expect(options.map((option) => option.textContent)).toEqual([
      "checkout-api",
      "payments",
      "All services",
    ]);
    expect(
      options.every((option) => option.getAttribute("aria-checked") !== "true"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Back" }),
    );

    expect(
      await screen.findByRole("option", { name: /Build bot/u }),
    ).toBeTruthy();
    expect(screen.queryByText("Which service?")).toBeNull();
  });

  it("adds the chosen service, shows its week, and offers to try it", async () => {
    opening.chat = chatProjection(BOT.botChatId, {
      chatKind: "bot",
      userId: BOT.botOwnerKey,
      appearance: undefined,
    });
    const { server } = await draw({}, null);

    await addToBot();

    const row = (await screen.findByText("Added")).closest(
      "li[data-connector]",
    );
    const tint = row?.querySelector(".connector-row-connected");
    if (!tint) throw new Error("The row isn't lit up.");
    // jsdom has no `AnimationEvent`, so React listens for the prefixed name.
    fireEvent(tint, new Event("webkitAnimationEnd", { bubbles: true }));
    expect(tint.className).toBe("");
    expect(
      await screen.findByText("Last 7 days: 31 incidents, 4 high"),
    ).toBeTruthy();
    expect(server.sent("counts.list")[0]).toMatchObject({
      query: { scopeKeys: ["all"], serviceIds: ["PCHECK"] },
    });
    expect(screen.queryByText(/^Answers:/u)).toBeNull();
    // Added with no form: the bot stays closed.
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Build bot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    const created = server.sent("bindings.create");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      binding: {
        ...BOT_KEY,
        provider: "pagerduty",
        installKey: EVENTS_INSTALL_KEY,
        scopeKey: "all",
        triggers: [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PCHECK"] },
          },
        ],
      },
    });

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Try an incident" }),
    );

    expect(opening.drafted.mock.calls).toEqual([
      [
        BOT.taskId,
        expect.objectContaining({ id: BOT.botChatId }),
        "host-a",
        "Show me a recent incident you could work on.",
      ],
    ]);
  });

  it("opens the bot on the trigger just added from Edit, and is done with it", async () => {
    const { server } = await draw({}, null);
    await addToBot();
    await screen.findByText("Added");
    const [created] = server.sent("bindings.create");
    if (created.op !== "bindings.create") throw new Error("Nothing added.");

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Edit Build bot" }),
    );

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      initialTab: "triggers",
      triggersOn: { kind: "trigger", bindingId: created.binding.id },
    });
    expect(screen.queryByText("Added")).toBeNull();
  });

  it("takes the trigger away again on Undo", async () => {
    const { server } = await draw({}, null);
    await addToBot();
    await screen.findByText("Added");
    const [created] = server.sent("bindings.create");
    if (created.op !== "bindings.create") throw new Error("Nothing added.");

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Undo" }),
    );

    await waitFor(() => expect(screen.queryByText(BOT.title)).toBeNull());
    expect(server.sent("bindings.remove")).toEqual([
      {
        op: "bindings.remove",
        query: { ...BOT_KEY, bindingId: created.binding.id },
      },
    ]);
    expect(screen.getByRole("button", { name: "Add a bot" })).toBeTruthy();
  });

  it("keeps the list open through Undo until the bots are read again", async () => {
    const { cloud, server } = await draw(
      { bots: [listening({ botChatId: "chat-b", title: "Deploy bot" })] },
      null,
    );
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );
    await addToBot();
    await screen.findByText("Added");
    const row = connectorNamed("PagerDuty");
    const reads = server.sent("usage.list").length;
    const read = Promise.withResolvers<void>();
    cloud.held = read.promise;

    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "Undo" }),
    );

    await waitFor(() =>
      expect(server.sent("usage.list").length).toBeGreaterThan(reads),
    );
    // As last read, with the way to press the row's button still there.
    expect(within(row).getByText("Deploy bot")).toBeTruthy();
    expect(
      within(row)
        .getByRole("button", { name: "2 bots" })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    await act(async () => {
      read.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(within(row).queryByText(BOT.title)).toBeNull());
    expect(within(row).getByText("Deploy bot")).toBeTruthy();
    expect(
      within(row)
        .getByRole("button", { name: "1 bot" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("closes the list once the read after Undo has no bots", async () => {
    const { cloud, server } = await draw({}, null);
    await addToBot();
    await screen.findByText("Added");
    const reads = server.sent("usage.list").length;
    const read = Promise.withResolvers<void>();
    cloud.held = read.promise;

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Undo" }),
    );

    await waitFor(() =>
      expect(server.sent("usage.list").length).toBeGreaterThan(reads),
    );
    expect(screen.getByText(BOT.title)).toBeTruthy();

    await act(async () => {
      read.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByText(BOT.title)).toBeNull());
    expect(screen.getByRole("button", { name: "Add a bot" })).toBeTruthy();
  });

  it("waits on its button until the trigger is there", async () => {
    const adding = Promise.withResolvers<void>();
    await draw({ addHeld: adding.promise }, null);

    await addToBot();

    const button = screen.getByRole("button", { name: /^Add a bot/u });
    await within(button).findByTestId("add-to-bot-opening");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Added")).toBeNull();

    adding.resolve();
    await screen.findByText("Added");
  });

  it("leaves another service's picker open when the add ends after its own was closed", async () => {
    const adding = Promise.withResolvers<void>();
    await draw({ addHeld: adding.promise, sentryToo: true }, null);
    const user = setupConnectorUser();
    await screen.findAllByRole("button", { name: "Add a bot" });
    const pagerduty = connectorNamed("PagerDuty");
    const sentry = connectorNamed("Sentry");
    await user.click(
      within(pagerduty).getByRole("button", { name: "Add a bot" }),
    );
    await user.click(await screen.findByRole("option", { name: /Build bot/u }));
    await user.click(
      await screen.findByRole("option", { name: "checkout-api" }),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await user.click(within(sentry).getByRole("button", { name: "Add a bot" }));
    await screen.findByRole("menuitem", { name: /Build bot/u });

    adding.resolve();
    await within(pagerduty).findByText("Added");

    expect(screen.getByRole("menuitem", { name: /Build bot/u })).toBeTruthy();
  });

  it("says a refused add failed, and leaves nothing behind", async () => {
    const failed = vi.spyOn(toast, "error");
    const { harness } = await draw({ refuseCreate: true }, null);

    await addToBot();

    await waitFor(() =>
      expect(failed.mock.calls).toEqual([
        ["Couldn't add PagerDuty to Build bot. Try again."],
      ]),
    );
    await settled(harness);
    expect(screen.queryByText("Added")).toBeNull();
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByRole("option", { name: "checkout-api" })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Add a bot" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("recognizes a stored trigger by its sent id when its answer is lost", async () => {
    const { server } = await draw({ loseCreateAnswer: true }, null);

    await addToBot();

    expect(await screen.findByText("Added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    const [created] = server.sent("bindings.create");
    expect(created).toMatchObject({
      binding: {
        scopeKey: "all",
        triggers: [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PCHECK"] },
          },
        ],
      },
    });
    expect(server.sent("bindings.create")).toHaveLength(1);
  });

  it("does not offer Undo for the same trigger another person added", async () => {
    const create = Promise.withResolvers<void>();
    const failed = vi.spyOn(toast, "error");
    const { cloud, server } = await draw(
      { addHeld: create.promise, refuseCreate: true },
      null,
    );
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Add a bot" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("option", { name: /Build bot/u }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("option", { name: "checkout-api" }),
    );
    await waitFor(() => expect(server.sent("bindings.create")).toHaveLength(1));
    const request = server.sent("bindings.create")[0];
    if (request.op !== "bindings.create") throw new Error("Nothing was added.");
    cloud.externalBinding = {
      ...request.binding,
      id: "another-person-binding",
      paused: false,
      origin: "manual",
    };

    create.resolve();

    await waitFor(() => expect(failed).toHaveBeenCalled());
    await waitFor(() => expect(server.sent("bindings.list")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText("Added")).toBeNull();
  });

  it.each([
    {
      week: { byLevel: { high: 0, low: 0 } },
      says: ["Last 7 days: no incidents"],
    },
    {
      week: { byLevel: { high: 0, low: 1 } },
      says: ["Last 7 days: 1 incident"],
    },
    {
      week: {
        byLevel: { high: 40, low: 1_000 },
        orMore: ["byLevel" as const],
      },
      says: [`Last 7 days: ${(1040).toLocaleString()} or more incidents`],
    },
    { week: { byLevel: { high: 4, low: null } }, says: [] },
  ])("words the week's count as $says", async ({ week, says }) => {
    const { harness, server } = await draw({ week }, null);

    await addToBot();

    await screen.findByText("Added");
    await waitFor(() => expect(server.sent("counts.list")).toHaveLength(1));
    await settled(harness);
    expect(
      screen.queryAllByText(/^Last 7 days/u).map((line) => line.textContent),
    ).toEqual(says);
  });

  it("ticks a bot that already uses it, with nothing to press", async () => {
    const { server } = await draw({ bots: [listening({})] }, null);
    await openBot("PagerDuty");

    const bot = await botToPick("option");
    fireEvent.click(bot);

    expect(within(bot).getByRole("img", { name: "Added" })).toBeTruthy();
    expect(bot.getAttribute("aria-disabled")).toBe("true");
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(server.sent("bindings.create")).toEqual([]);
  });

  it("opens the triggers when Sentry is added to a bot", async () => {
    const { server } = await draw({ provider: "sentry" }, null);

    await setupConnectorUser().click(await botToPick("menuitem"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      initialTab: "triggers",
      triggersOn: {
        kind: "new",
        provider: "sentry",
        installKey: EVENTS_INSTALL_KEY,
      },
    });
    expect(server.sent("bindings.create")).toEqual([]);
  });

  it("keeps saying a bot's computer is off under the Added actions, and after they clear", async () => {
    await draw({ computer: { name: "Sam's Mac", offSince: AT } }, null);

    await addToBot();

    const row = connectorNamed("PagerDuty");
    await within(row).findByText("Added");
    expect(standingOf(row)).toBe("Connected · acme");
    const bot = within(row).getByText(BOT.title).closest("li");
    if (bot === null) throw new Error("The bot has no line.");
    const said = `Sam's Mac is off since ${clock(AT)}`;
    const offWhileAdded = within(bot).getByText(said);
    const undo = within(bot).getByRole("button", { name: "Undo" });
    expect(offWhileAdded.closest(".text-warning-foreground")).not.toBeNull();
    expect(
      Boolean(
        undo.compareDocumentPosition(offWhileAdded) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Edit Build bot" }),
    );

    expect(within(bot).queryByRole("img", { name: "Added" })).toBeNull();
    expect(within(bot).queryByRole("button", { name: "Undo" })).toBeNull();
    const offAfterClear = within(bot).getByText(said);
    expect(offAfterClear.closest(".text-warning-foreground")).not.toBeNull();
  });
});
