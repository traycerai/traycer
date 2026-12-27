import { act, screen, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  WEBHOOK_KEY_VALUE,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { maskedKeyName } from "@/components/task-bots/bot-triggers/webhook/webhook-mask";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  ADDED,
  BOT,
  HOUR_MS,
  THREAD,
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
  findButton,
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

    await user.click(await findButton("Test"));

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

    await user.click(await findButton("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Pause" }));
    await user.click(await findButton("More for Alerts"));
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

    await user.click(await findButton("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Pause" }));
    expect(await screen.findByText("Paused")).toBeTruthy();

    await user.click(await findButton("More for Alerts"));
    expect(screen.queryByRole("menuitem", { name: "Pause" })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(await findButton("Resume"));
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

    await user.click(await findButton("More for Alerts"));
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

    await user.click(await findButton("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Key" }));

    expect(
      await screen.findByRole("dialog", { name: "Key for Alerts" }),
    ).toBeTruthy();
  });

  it("reads Removed once Remove is confirmed", async () => {
    const user = userEvent.setup();
    await mountAdded({});

    await user.click(await findButton("More for Alerts"));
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
    await user.click(await findButton("Copy address"));
    expect(toPress()).toEqual(["key"]);
    await user.click(await findButton("Copy key"));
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
      const changes: Partial<ConnectorWebhook> = {
        changed: { what: "key", at: new Date(changedAt).toISOString() },
        lastDelivered: new Date(changedAt + delivered * 60_000).toISOString(),
      };
      useWebhookPressStore
        .getState()
        .offerReplaced("key", { ...ALERTS, ...changes });
      await mountAdded(changes);

      expect(toPress()).toEqual(offered);
    },
  );

  const hourAgo = (): string => new Date(Date.now() - HOUR_MS).toISOString();

  it.each([
    {
      replaced: "key",
      presses: [
        ["button", "Replace"],
        ["button", "Replace"],
      ],
      drawn: "Key ending in 8qz2",
      offered: ["key"],
    },
    {
      replaced: "address",
      presses: [
        ["radio", "No key"],
        ["button", "Turn off key"],
      ],
      drawn: "Address ending in qx4t",
      offered: ["address"],
    },
  ] as const)(
    "offers the new $replaced of a webhook that already had a request",
    async ({ presses, drawn, offered }) => {
      const user = userEvent.setup();
      await mountAdded({ lastDelivered: hourAgo() });
      expect(toPress()).toEqual([]);

      await user.click(await findButton("More for Alerts"));
      await user.click(screen.getByRole("menuitem", { name: "Key" }));
      for (const [role, name] of presses) {
        await user.click(await screen.findByRole(role, { name }));
      }

      await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await screen.findByRole("textbox", { name: drawn });
      await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(toPress()).toEqual(offered);
    },
  );

  /** A webhook with a request, then what Replace key makes of it. */
  function keyReplacement() {
    const before: ConnectorWebhook = { ...ALERTS, lastDelivered: hourAgo() };
    const changedAt = Date.now() - 60_000;
    const after: ConnectorWebhook = {
      ...before,
      keyHint: "8qz2",
      changed: { what: "key", at: new Date(changedAt).toISOString() },
    };
    return { before, after, changedAt };
  }

  /** Has the card read its webhook as this, and waits until it is drawn. */
  async function read(webhook: ConnectorWebhook): Promise<void> {
    server.webhooks = [webhook];
    await act(() => queryClient.invalidateQueries());
    await screen.findByRole("textbox", { name: maskedKeyName(webhook) });
  }

  function offerKey(webhook: ConnectorWebhook): void {
    act(() => {
      useWebhookPressStore.getState().offerReplaced("key", webhook);
    });
  }

  it.each([
    { first: "answer", listFirst: false },
    { first: "list", listFirst: true },
  ])(
    "offers a new key when the $first arrives first, through an older read",
    async ({ listFirst }) => {
      const { before, after } = keyReplacement();
      await mountAdded(before);

      if (listFirst) await read(after);
      offerKey(after);
      if (!listFirst) await read(after);
      expect(toPress()).toEqual(["key"]);

      await read(before);
      expect(toPress()).toEqual(["key"]);
      await read(after);
      expect(toPress()).toEqual(["key"]);
    },
  );

  it("stops offering a new key once a request came with it, for good", async () => {
    const { before, after, changedAt } = keyReplacement();
    await mountAdded(before);
    offerKey(after);
    expect(toPress()).toEqual(["key"]);

    // The request clears `changed`, so no read here ever had it set.
    const delivered: ConnectorWebhook = {
      ...after,
      changed: null,
      lastDelivered: new Date(changedAt + 3_000).toISOString(),
    };
    await read(delivered);
    expect(toPress()).toEqual([]);

    await read({
      ...delivered,
      keyHint: "m4t7",
      changed: { what: "key", at: new Date().toISOString() },
    });
    expect(toPress()).toEqual([]);
  });

  it.each([
    { seconds: 1, offered: ["key"] },
    { seconds: 3, offered: [] },
  ])(
    "offers $offered after a request $seconds s after the new key",
    async ({ seconds, offered }) => {
      const { before, after, changedAt } = keyReplacement();
      await mountAdded(before);
      offerKey(after);

      await read({
        ...after,
        lastDelivered: new Date(changedAt + seconds * 1_000).toISOString(),
      });

      expect(toPress()).toEqual(offered);
    },
  );

  /** The card's Key window, opened from its menu, with one press in it. */
  async function changeKey(
    user: UserEvent,
    presses: ReadonlyArray<readonly ["button" | "radio", string]>,
  ): Promise<void> {
    await user.click(await findButton("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Key" }));
    for (const [role, name] of presses) {
      await user.click(await screen.findByRole(role, { name }));
    }
  }

  it("offers a key turned on again, then the address still not copied", async () => {
    const user = userEvent.setup();
    await mountAdded({ lastDelivered: hourAgo() });

    await changeKey(user, [
      ["radio", "No key"],
      ["button", "Turn off key"],
    ]);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await vi.waitFor(() => expect(toPress()).toEqual(["address"]));
    await changeKey(user, [
      ["radio", "Traycer’s key"],
      ["button", "Use Traycer’s key"],
    ]);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await vi.waitFor(() => expect(toPress()).toEqual(["key"]));
    await user.click(await findButton("Copy key"));
    await vi.waitFor(() => expect(toPress()).toEqual(["address"]));
    await user.click(await findButton("Copy address"));
    await vi.waitFor(() => expect(toPress()).toEqual([]));
  });

  it("offers a key made by a lost Replace that a request came right after", async () => {
    const user = userEvent.setup();
    const { before } = keyReplacement();
    server.failures["webhooks.key.change"] = { kind: "unavailable" };
    await mountAdded(before);

    await changeKey(user, [
      ["button", "Replace"],
      ["button", "Replace"],
    ]);
    await screen.findByText("Couldn’t replace · no connection");
    await user.click(await findButton("Cancel"));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    // A request taken with the old key has cleared `changed`.
    await read({
      ...before,
      keyHint: "8qz2",
      lastDelivered: new Date(Date.now() + 500).toISOString(),
    });

    await vi.waitFor(() => expect(toPress()).toEqual(["key"]));
  });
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

    expect(screen.getByText("Requests go to")).toBeTruthy();
    await user.click(await findButton("Alert watcher"));

    expect(state.openedChats).toEqual([WORKER_ID]);
  });

  it("names the bot that gets the requests on a card in its thread", async () => {
    const user = userEvent.setup();
    mount({ chat: THREAD });

    await user.click(await findButton("The bot"));

    expect(state.openedChats).toEqual([BOT.botChatId]);
  });

  it("names no receiver on a card in the thread that gets the requests", async () => {
    mount({
      chat: THREAD,
      stamp: stamp({ receiverChatId: THREAD.botChatId }),
    });
    await findButton("Allow");

    expect(screen.queryByText("Requests go to")).toBeNull();
  });

  const listedFor = () =>
    calls.flatMap((call) =>
      "op" in call && call.op === "webhooks.list" ? [call.bot] : [],
    );

  it("reads the bot's webhooks for a card in its thread", async () => {
    mount({ chat: THREAD, stamp: ADDED, webhooks: [ALERTS] });
    await card("Webhook added", "Alerts");

    expect(listedFor()).toEqual([BOT]);
  });

  it("finds the bot of a teammate's thread in the cloud's list", async () => {
    state.thread = null;
    state.listedThreads = { [THREAD.botChatId]: BOT.botChatId };
    mount({ chat: THREAD, stamp: ADDED, webhooks: [ALERTS] });
    await card("Webhook added", "Alerts");

    expect(listedFor()).toEqual([BOT]);
  });

  it("leaves out a record of the thread's id that is another person's", async () => {
    state.thread = { userId: "user-2", threadOf: "their-bot" };
    state.listedThreads = { [THREAD.botChatId]: BOT.botChatId };
    mount({ chat: THREAD, stamp: ADDED, webhooks: [ALERTS] });
    await card("Webhook added", "Alerts");

    expect(listedFor()).toEqual([BOT]);
  });

  it("names the bot's computer, not its thread's, for requests that wait", async () => {
    state.computers = { "host-1": "Thread Mac", "bot-host": "Bot Mac" };
    mount({
      chat: THREAD,
      stamp: ADDED,
      webhooks: [
        { ...ALERTS, waiting: { count: 3, since: new Date().toISOString() } },
      ],
    });

    expect(
      await screen.findByText(/^3 requests waiting since .* for Bot Mac$/),
    ).toBeTruthy();
  });

  it("names no receiver when the requests go to the bot", () => {
    mount({ stamp: stamp({ receiverChatId: BOT.botChatId }) });

    expect(screen.queryByText("Requests go to")).toBeNull();
    expect(screen.queryByText("The bot")).toBeNull();
  });
});
