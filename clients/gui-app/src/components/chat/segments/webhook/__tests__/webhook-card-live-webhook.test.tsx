import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  WEBHOOK_KEY_VALUE,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  ADDED,
  BOT,
  HOUR_MS,
  WORKER_ID,
  button,
  calls,
  card,
  chatStore,
  hold,
  maybeButton,
  mount,
  queryClient,
  server,
  stamp,
  state,
  writes,
} from "./webhook-card-live-test-support";

describe("WebhookCardLive, the webhook itself", () => {
  async function mountAdded(changes: Partial<ConnectorWebhook>) {
    mount({ stamp: ADDED, webhooks: [{ ...ALERTS, ...changes }] });
    await screen.findByRole("button", { name: "More for Alerts" });
  }

  const refused = (reason: "no_key" | "signature_not_recognised") => ({
    lastRefused: { at: new Date().toISOString(), reason },
  });

  it.each<{
    when: string;
    changes: Partial<ConnectorWebhook>;
    offered: string | null;
  }>([
    { when: "it listens", changes: {}, offered: "Test" },
    { when: "it is paused", changes: { state: "paused" }, offered: "Resume" },
    { when: "a sender had no key", changes: refused("no_key"), offered: "Key" },
    {
      when: "a signature was not recognised",
      changes: refused("signature_not_recognised"),
      offered: "Key",
    },
    {
      when: "the tool signs with its own secret",
      changes: { keyKind: "tool", keyHint: null },
      offered: null,
    },
  ])("offers $offered when $when", async ({ changes, offered }) => {
    await mountAdded(changes);

    expect(
      ["Test", "Resume", "Key"].filter((name) => maybeButton(name) !== null),
    ).toEqual(offered === null ? [] : [offered]);
  });

  it("holds Test back while requests wait", async () => {
    await mountAdded({
      waiting: { count: 2, since: new Date().toISOString() },
    });

    expect(button("Test").hasAttribute("disabled")).toBe(true);
  });

  it("tests once and says the test arrived", async () => {
    const user = userEvent.setup();
    await mountAdded({});

    await user.click(button("Test"));

    expect(
      (await screen.findAllByText("Test arrived just now")).length,
    ).toBeGreaterThan(0);
    expect(writes()).toEqual([
      { op: "webhooks.test", bindingId: ALERTS_ID, bot: BOT },
    ]);
  });

  it("offers no second Pause while the first is on its way", async () => {
    const user = userEvent.setup();
    const gate = hold();
    server.holds["bindings.state"] = gate.held;
    await mountAdded({});

    await user.click(button("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Pause" }));
    await user.click(button("More for Alerts"));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Recent requests", "Key", "Edit", "Remove"]);

    await user.keyboard("{Escape}");
    await gate.release();
    expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
  });

  it("pauses from the menu and resumes from the card", async () => {
    const user = userEvent.setup();
    await mountAdded({});

    await user.click(button("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Pause" }));
    expect(await screen.findByText("Paused")).toBeTruthy();

    await user.click(button("More for Alerts"));
    expect(screen.queryByRole("menuitem", { name: "Pause" })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(button("Resume"));
    expect(await screen.findByText("No requests yet")).toBeTruthy();
    expect(screen.queryByText("Paused")).toBeNull();
    expect(
      writes().map((call) =>
        "op" in call && call.op === "bindings.state" ? call.write.paused : call,
      ),
    ).toEqual([true, false]);
  });

  it.each([
    { item: "Recent requests", kind: "requests" },
    { item: "Edit", kind: "edit" },
  ])("opens Edit bot at this webhook from $item", async ({ item, kind }) => {
    const user = userEvent.setup();
    await mountAdded({});

    await user.click(button("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: item }));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: BOT.taskId,
      botChatId: BOT.botChatId,
      webhook: { kind, bindingId: ALERTS_ID },
    });
  });

  it("opens the Key window from the menu", async () => {
    const user = userEvent.setup();
    await mountAdded({});

    await user.click(button("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Key" }));

    expect(
      await screen.findByRole("dialog", { name: "Key for Alerts" }),
    ).toBeTruthy();
  });

  it("reads Removed once Remove is confirmed", async () => {
    const user = userEvent.setup();
    await mountAdded({});

    await user.click(button("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const question = await screen.findByRole("dialog", {
      name: "Remove Alerts?",
    });
    await user.click(within(question).getByRole("button", { name: "Remove" }));

    await card("Webhook removed", "Alerts");
    expect(screen.getByText("Removed")).toBeTruthy();
    expect(writes()).toEqual([
      { op: "webhooks.remove", bindingId: ALERTS_ID, bot: BOT },
    ]);
  });

  /** Which Copy stands out as the one to press. */
  function toPress(): string[] {
    return ["address", "key"].filter((part) => {
      const copy = maybeButton(`Copy ${part}`);
      return copy?.getAttribute("data-variant") === "default";
    });
  }

  it("offers a new webhook's address, then its key, then neither", async () => {
    const user = userEvent.setup();
    await mountAdded({});

    expect(toPress()).toEqual(["address"]);
    await user.click(button("Copy address"));
    expect(toPress()).toEqual(["key"]);
    await user.click(button("Copy key"));
    await vi.waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(WEBHOOK_KEY_VALUE),
    );
    expect(toPress()).toEqual([]);
  });

  it("offers no Copy first on a card that only shows the webhook again", async () => {
    mount({
      stamp: stamp({ kind: "shown", state: "done" }),
      webhooks: [ALERTS],
    });
    await screen.findByRole("button", { name: "Copy address" });

    expect(toPress()).toEqual([]);
  });

  it.each([
    { when: "since its new key", delivered: 1, offered: [] },
    { when: "only before its new key", delivered: -1, offered: ["key"] },
  ])(
    "offers $offered to copy when a request has arrived $when",
    async ({ delivered, offered }) => {
      const changedAt = Date.now() - HOUR_MS;
      useWebhookPressStore.getState().setToCopy(ALERTS_ID, ["key"]);
      await mountAdded({
        changed: { what: "key", at: new Date(changedAt).toISOString() },
        lastDelivered: new Date(changedAt + delivered * 60_000).toISOString(),
      });

      expect(toPress()).toEqual(offered);
    },
  );
});

describe("WebhookCardLive, without the list", () => {
  function expectStampAlone(): void {
    expect(
      screen.getByRole("region", { name: "Webhook added: Alerts" }),
    ).toBeTruthy();
    expect(screen.getByText(ALERTS.instruction)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  }

  it("asks the server nothing in a chat without a bot", () => {
    mount({ stamp: ADDED, webhooks: [ALERTS], session: false });

    expectStampAlone();
    expect(calls).toEqual([]);
  });

  it.each([
    { kind: "ask", heading: "Add webhook" },
    { kind: "resume", heading: "Resume webhook" },
  ] as const)(
    "offers no answer and asks the server nothing for a waiting $kind card in a fork",
    ({ kind, heading }) => {
      mount({
        stamp: stamp({ kind, forkedWithoutAnswer: true }),
        webhooks: [ALERTS],
      });

      expect(
        screen.getByRole("region", { name: `${heading}: Alerts` }),
      ).toBeTruthy();
      expect(screen.getByText(ALERTS.instruction)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      expect(calls).toEqual([]);
    },
  );

  it("shows a failed card in a fork without Try again and asks the server nothing", () => {
    mount({
      stamp: stamp({
        state: "failed",
        reason: "no connection",
        forkedWithoutAnswer: true,
      }),
      webhooks: [ALERTS],
    });

    expect(
      screen.getByRole("region", { name: "Add webhook: Alerts" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      "Couldn’t add the webhook · no connection",
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("shows an adding card in a fork as failed even while the fork runs", () => {
    chatStore.setState({ runStatus: "running" });
    mount({ stamp: stamp({ state: "adding", forkedWithoutAnswer: true }) });

    expect(screen.getByRole("status").textContent).toBe(
      "Couldn’t add the webhook",
    );
    expect(screen.queryByText("Adding")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("draws from the stamp while the list does not answer", () => {
    server.holds["webhooks.list"] = hold().held;
    mount({ stamp: ADDED });

    expectStampAlone();
  });

  it("waits for a newer list before reading Removed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const view = mount({ startedAt: Date.now() });
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const gate = hold();
    server.holds["webhooks.list"] = gate.held;

    view.redraw([{ stamp: ADDED }]);

    await card("Webhook added", "Alerts");
    expect(screen.queryByText("Removed")).toBeNull();
    vi.setSystemTime(Date.now() + 1_000);
    await gate.release();
    expect(await screen.findByText("Removed")).toBeTruthy();
  });

  it("reads an old card as removed from a list already read", async () => {
    const view = mount({});
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    server.holds["webhooks.list"] = hold().held;
    const old = stamp({
      kind: "added",
      state: "done",
      bindingId: "77777777-7777-4777-8777-777777777777",
      name: "Old",
    });

    view.redraw([{}, { stamp: old }]);

    expect(
      screen.getByRole("region", { name: "Webhook removed: Old" }),
    ).toBeTruthy();
  });

  it("does not take a list read before a new card for its removal", async () => {
    const view = mount({});
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const later = stamp({
      kind: "added",
      state: "done",
      bindingId: "66666666-6666-4666-8666-666666666666",
      name: "Later",
    });

    view.redraw([{}, { stamp: later, startedAt: Date.now() }]);

    expect(
      screen.getByRole("region", { name: "Webhook added: Later" }),
    ).toBeTruthy();
    expect(screen.queryByText("Removed")).toBeNull();
  });

  it("gives a person who cannot edit no button on an asking card", () => {
    mount({ canEdit: false });

    expect(screen.getByText(ALERTS.instruction)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("gives a person who cannot edit the status line and no button", async () => {
    mount({
      stamp: ADDED,
      webhooks: [{ ...ALERTS, address: null, keyHint: null }],
      canEdit: false,
    });

    expect(await screen.findByText("No requests yet")).toBeTruthy();
    expect(screen.getByText(ALERTS.instruction)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the worker that gets the requests and opens its chat", async () => {
    const user = userEvent.setup();
    server.holds["webhooks.list"] = hold().held;
    mount({ stamp: stamp({ receiverChatId: WORKER_ID }) });

    expect(screen.getByText("goes to")).toBeTruthy();
    await user.click(button("Alert watcher"));

    expect(state.openedChats).toEqual([WORKER_ID]);
  });

  it("names no receiver when the requests go to the bot", () => {
    mount({ stamp: stamp({ receiverChatId: BOT.botChatId }) });

    expect(screen.queryByText("goes to")).toBeNull();
    expect(screen.queryByText("The bot")).toBeNull();
  });
});
