import { act, screen, within, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  secondWebhookBindingId,
  type WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  ALERTS,
  ALERTS_ID,
  BACKUPS,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  ADDED,
  ADD_WRITE,
  BOT,
  PAUSED,
  RESUME,
  THREAD,
  TOLD,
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

const WEBHOOK_STANDING_LABEL =
  "Allow this bot to set up future webhooks with a key";

/** The same add, under the id that replaces an ended one. */
function secondOf<Create extends { readonly write: { bindingId: string } }>(
  create: Create,
) {
  return {
    ...create,
    write: {
      ...create.write,
      bindingId: secondWebhookBindingId(create.write.bindingId),
    },
  };
}

describe("WebhookCardLive, asking", () => {
  it("keeps its words while a list it could not read is asked again", async () => {
    server.failures["webhooks.list"] = { kind: "not_found" };
    const view = mount({ stamp: ADDED });
    await card("Webhook", "Alerts");
    server.holds["webhooks.list"] = hold().held;

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(queryClient.isFetching()).toBe(1);
    view.redraw([{ stamp: ADDED }]);

    expect(
      screen.getByRole("region", { name: "Webhook: Alerts" }),
    ).not.toBeNull();
  });

  it("adds once for two quick presses, then tells the computer", async () => {
    const gate = hold();
    server.holds["webhooks.create"] = gate.held;
    mount({});

    const allow = await findButton("Allow");
    act(() => {
      allow.click();
      allow.click();
    });

    expect(button("Adding").hasAttribute("disabled")).toBe(true);
    expect(maybeButton("Allow")).toBeNull();
    await gate.release();
    await card("Webhook added", "Alerts");
    expect(maybeButton("Adding")).toBeNull();
    expect(writes()).toEqual([
      { op: "webhooks.create", write: { ...ADD_WRITE, keyKind: "key" } },
      { ...TOLD, action: "allowed" },
    ]);
  });

  it("adds the bot's webhook from its thread and tells the thread's chat", async () => {
    const user = userEvent.setup();
    mount({ chat: THREAD });

    await user.click(await findButton("Allow"));

    await card("Webhook added", "Alerts");
    expect(writes()).toEqual([
      { op: "webhooks.create", write: { ...ADD_WRITE, keyKind: "key" } },
      { ...TOLD, chatId: THREAD.botChatId, action: "allowed" },
    ]);
  });

  it("adds with always from Always allow", async () => {
    const user = userEvent.setup();
    mount({});

    await user.click(await findButton(WEBHOOK_STANDING_LABEL));

    await card("Webhook added", "Alerts");
    expect(writes()[0]).toEqual({
      op: "webhooks.create",
      write: { ...ADD_WRITE, keyKind: "key", always: true },
    });
  });

  it("sends the worker the card names as who gets the requests", async () => {
    const user = userEvent.setup();
    mount({ stamp: stamp({ receiverChatId: WORKER_ID }) });

    await user.click(await findButton("Allow"));

    await card("Webhook added", "Alerts");
    expect(writes()[0]).toEqual({
      op: "webhooks.create",
      write: { ...ADD_WRITE, keyKind: "key", receiverChatId: WORKER_ID },
    });
  });

  it("still asks for always on Try again after Always allow", async () => {
    const user = userEvent.setup();
    server.failures["webhooks.create"] = { kind: "not_found" };
    mount({});

    await user.click(await findButton(WEBHOOK_STANDING_LABEL));
    await screen.findByRole("status");
    delete server.failures["webhooks.create"];
    await user.click(await findButton("Try again"));

    await card("Webhook added", "Alerts");
    const create = {
      op: "webhooks.create",
      write: { ...ADD_WRITE, keyKind: "key", always: true },
    };
    expect(writes().slice(0, 3)).toEqual([create, secondOf(create), create]);
  });

  it("keeps Always allow for Try again when an Allow press is held back", async () => {
    const user = userEvent.setup();
    const gate = hold();
    server.holds["webhooks.create"] = gate.held;
    server.failures["webhooks.create"] = { kind: "not_found" };
    mount({});

    const alwaysAllow = await findButton(WEBHOOK_STANDING_LABEL);
    const allow = button("Allow");
    act(() => {
      alwaysAllow.click();
      allow.click();
    });
    await gate.release();
    await screen.findByRole("status");

    delete server.holds["webhooks.create"];
    delete server.failures["webhooks.create"];
    await user.click(await findButton("Try again"));

    await card("Webhook added", "Alerts");
    const create = {
      op: "webhooks.create",
      write: { ...ADD_WRITE, keyKind: "key", always: true },
    };
    expect(writes()).toEqual([
      create,
      secondOf(create),
      create,
      { ...TOLD, action: "allowed" },
    ]);
  });

  it("asks every time for a webhook without a key", async () => {
    const user = userEvent.setup();
    mount({ stamp: stamp({ kind: "no-key" }) });

    expect(maybeButton(WEBHOOK_STANDING_LABEL)).toBeNull();
    await user.click(await findButton("Allow"));

    await card("Webhook added", "Alerts");
    expect(writes()[0]).toEqual({
      op: "webhooks.create",
      write: { ...ADD_WRITE, keyKind: "none" },
    });
  });

  it.each<{ failure: BotConnectorSettingsFailure; said: string }>([
    {
      failure: { kind: "unavailable" },
      said: "Couldn’t add the webhook · no connection",
    },
    { failure: { kind: "invalid" }, said: "Couldn’t add the webhook" },
  ])(
    "says $said for $failure.kind and adds the same one on Try again",
    async ({ failure, said }) => {
      const user = userEvent.setup();
      server.failures["webhooks.create"] = failure;
      mount({});

      await user.click(await findButton("Allow"));
      expect((await screen.findByRole("status")).textContent).toBe(said);
      expect(writes()).toHaveLength(1);

      delete server.failures["webhooks.create"];
      await user.click(await findButton("Try again"));

      await card("Webhook added", "Alerts");
      const create = {
        op: "webhooks.create",
        write: { ...ADD_WRITE, keyKind: "key" },
      };
      expect(writes()).toEqual([
        create,
        create,
        { ...TOLD, action: "allowed" },
      ]);
    },
  );

  it.each<{
    press: string;
    kind: WebhookStamp["kind"];
    chosen:
      | { readonly keyKind: "key"; readonly always: true }
      | { readonly keyKind: "none" };
  }>([
    {
      press: WEBHOOK_STANDING_LABEL,
      kind: "ask",
      chosen: { keyKind: "key", always: true },
    },
    { press: "Allow", kind: "no-key", chosen: { keyKind: "none" } },
  ])(
    "adds under the second id on one $press of a $kind card whose own id has ended",
    async ({ press, kind, chosen }) => {
      const user = userEvent.setup();
      server.ended = [ALERTS_ID];
      mount({ stamp: stamp({ kind, receiverChatId: WORKER_ID }) });

      await user.click(await findButton(press));

      await card("Webhook added", "Alerts");
      expect(
        await screen.findByRole("button", { name: "More for Alerts" }),
      ).toBeTruthy();
      const create = {
        op: "webhooks.create",
        write: { ...ADD_WRITE, ...chosen, receiverChatId: WORKER_ID },
      };
      expect(writes()).toEqual([
        create,
        secondOf(create),
        { ...TOLD, action: "allowed" },
      ]);
    },
  );

  it("stays busy through both adds", async () => {
    const user = userEvent.setup();
    const own = hold();
    const second = hold();
    server.ended = [ALERTS_ID];
    server.holds["webhooks.create"] = own.held;
    mount({});
    await user.click(await findButton("Allow"));

    server.holds["webhooks.create"] = second.held;
    await own.release();
    await vi.waitFor(() => expect(writes()).toHaveLength(2));

    expect(button("Adding").hasAttribute("disabled")).toBe(true);
    expect(maybeButton("Allow")).toBeNull();
    expect(maybeButton("Try again")).toBeNull();
    await second.release();
    await card("Webhook added", "Alerts");
    expect(writes()).toHaveLength(3);
  });

  it("says it could not add once the second id has ended too", async () => {
    const user = userEvent.setup();
    server.ended = [ALERTS_ID, secondWebhookBindingId(ALERTS_ID)];
    mount({});

    await user.click(await findButton("Allow"));

    expect((await screen.findByRole("status")).textContent).toBe(
      "Couldn’t add the webhook",
    );
    expect(button("Try again")).toBeTruthy();
    const create = {
      op: "webhooks.create",
      write: { ...ADD_WRITE, keyKind: "key" },
    };
    expect(writes()).toEqual([create, secondOf(create)]);
  });

  it("adds one webhook on Try again after the second add's answer was lost", async () => {
    const user = userEvent.setup();
    server.ended = [ALERTS_ID];
    server.lost = [secondWebhookBindingId(ALERTS_ID)];
    // A list that had been read would show the webhook, with nothing to retry.
    server.holds["webhooks.list"] = hold().held;
    mount({});
    await user.click(await findButton("Allow"));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Couldn’t add the webhook · no connection",
    );

    await user.click(button("Try again"));

    await card("Webhook added", "Alerts");
    expect(server.webhooks.map((webhook) => webhook.bindingId)).toEqual([
      secondWebhookBindingId(ALERTS_ID),
    ]);
  });

  it("drops its own failure once the computer says it was added", async () => {
    const user = userEvent.setup();
    server.failures["webhooks.create"] = { kind: "not_found" };
    server.holds["webhooks.list"] = hold().held;
    const view = mount({});
    await user.click(await findButton("Allow"));
    expect(await screen.findByText("Couldn’t add the webhook")).toBeTruthy();

    view.redraw([{ stamp: ADDED }]);

    expect(
      screen.getByRole("region", { name: "Webhook added: Alerts" }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn’t add the webhook")).toBeNull();
  });

  it("stays added when the computer does not take the answer", async () => {
    const user = userEvent.setup();
    mount({});
    state.computer = () => Promise.reject(new Error("older computer"));

    await user.click(await findButton("Allow"));

    await card("Webhook added", "Alerts");
    expect(screen.queryByText(/Couldn’t/)).toBeNull();
  });

  it("dismisses on the computer alone for Not now", async () => {
    const user = userEvent.setup();
    const view = mount({});

    await user.click(await findButton("Not now"));

    view.redraw([{ stamp: stamp({ state: "dismissed" }) }]);
    expect(await screen.findByText("Dismissed")).toBeTruthy();
    expect(maybeButton("Allow")).toBeNull();
    expect(writes()).toEqual([{ ...TOLD, action: "dismiss" }]);
  });

  it("reopens a dismissed webhook on a 1.2 host and offers no Ask again on an older host", async () => {
    const user = userEvent.setup();
    const cardView = mount({ stamp: stamp({ state: "dismissed" }) });

    await user.click(await findButton("Ask again"));

    expect(writes()).toEqual([{ ...TOLD, action: "reopen" }]);
    cardView.redraw([{ stamp: stamp({ state: "waiting" }) }]);
    expect(await findButton("Allow")).toBeTruthy();
    state.proposalVersion = { major: 1, minor: 1 };
    cardView.redraw([{ stamp: stamp({ state: "dismissed" }) }]);
    expect(maybeButton("Ask again")).toBeNull();
  });

  it.each([
    { observed: true, path: "dismissed → waiting → dismissed" },
    { observed: false, path: "dismissed → dismissed" },
  ])(
    "does not apply a delayed reopen reply after $path",
    async ({ observed }) => {
      const user = userEvent.setup();
      const answer = hold();
      const view = mount({ stamp: stamp({ state: "dismissed" }) });
      state.computer = async () => {
        await answer.held;
        return { kind: "webhook", webhook: stamp({ state: "waiting" }) };
      };

      await user.click(await findButton("Ask again"));
      if (observed) {
        view.redraw([{ stamp: stamp({ state: "waiting" }) }]);
        expect(await findButton("Allow")).toBeTruthy();
      }
      view.redraw([{ stamp: stamp({ state: "dismissed" }) }]);
      expect(await screen.findByText("Dismissed")).toBeTruthy();

      await answer.release();

      expect(screen.getByText("Dismissed")).toBeTruthy();
      expect(maybeButton("Allow")).toBeNull();
    },
  );

  it.each([
    { observed: true, path: "waiting → dismissed → waiting" },
    { observed: false, path: "waiting → waiting" },
  ])(
    "does not apply a delayed dismiss reply after $path",
    async ({ observed }) => {
      const user = userEvent.setup();
      const answer = hold();
      const view = mount({ stamp: stamp({ state: "waiting" }) });
      state.computer = async () => {
        await answer.held;
        return { kind: "webhook", webhook: stamp({ state: "dismissed" }) };
      };

      await user.click(await findButton("Not now"));
      if (observed) {
        view.redraw([{ stamp: stamp({ state: "dismissed" }) }]);
        expect(await screen.findByText("Dismissed")).toBeTruthy();
      }
      view.redraw([{ stamp: stamp({ state: "waiting" }) }]);
      expect(await findButton("Allow")).toBeTruthy();

      await answer.release();

      expect(screen.queryByText("Dismissed")).toBeNull();
      expect(maybeButton("Allow")).toBeTruthy();
    },
  );

  it("offers no Not now where the computer cannot take it", async () => {
    state.settles = false;
    mount({});

    expect(await findButton("Allow")).toBeTruthy();
    expect(maybeButton("Not now")).toBeNull();
  });

  it("adds without telling a computer that lacks the call", async () => {
    const user = userEvent.setup();
    state.settles = false;
    mount({});

    await user.click(await findButton("Allow"));

    expect(
      await screen.findByRole("button", { name: "More for Alerts" }),
    ).toBeTruthy();
    expect(writes()).toEqual([
      { op: "webhooks.create", write: { ...ADD_WRITE, keyKind: "key" } },
    ]);
  });

  it("keeps the answers when Not now does not get through", async () => {
    const user = userEvent.setup();
    mount({});
    state.computer = () => Promise.reject(new Error("unreachable"));

    await user.click(await findButton("Not now"));

    expect(await screen.findByText("Couldn’t dismiss")).toBeTruthy();
    expect(button("Allow")).toBeTruthy();
    expect(button("Not now")).toBeTruthy();
  });

  it("prepares the bot's own add while its turn runs, and asks once the turn ends without a word", async () => {
    chatStore.setState({ runStatus: "running" });
    mount({ stamp: stamp({ state: "adding" }) });

    expect(button("Preparing").hasAttribute("disabled")).toBe(true);
    expect(maybeButton("Adding")).toBeNull();
    act(() => chatStore.setState({ runStatus: "idle" }));

    expect(await findButton("Allow")).toBeTruthy();
    expect(maybeButton("Not now")).toBeNull();
    expect(maybeButton("Preparing")).toBeNull();
    expect(maybeButton("Try again")).toBeNull();
  });

  it("does not take another turn's run for its own", async () => {
    chatStore.setState({
      runStatus: "running",
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: "turn-later",
        status: "running",
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        profileId: null,
        userMessageId: null,
        startedAt: 1,
        updatedAt: 2,
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    mount({ stamp: stamp({ state: "adding" }), turnId: "turn-card" });

    expect(maybeButton("Preparing")).toBeNull();
    expect(await findButton("Allow")).toBeTruthy();
  });
});

describe("WebhookCardLive, resuming", () => {
  it("resumes from the version the list has, once it has it", async () => {
    const user = userEvent.setup();
    const gate = hold();
    server.holds["webhooks.list"] = gate.held;
    mount({ stamp: RESUME, webhooks: [PAUSED] });

    expect((await findButton("Resume")).hasAttribute("disabled")).toBe(true);
    await gate.release();
    await vi.waitFor(() =>
      expect(button("Resume").hasAttribute("disabled")).toBe(false),
    );
    await user.click(await findButton("Resume"));

    expect(await screen.findByText("Resumed")).toBeTruthy();
    expect(writes()).toEqual([
      {
        op: "bindings.state",
        write: {
          ...BOT,
          bindingId: ALERTS_ID,
          paused: false,
          updatedAt: PAUSED.updatedAt,
        },
      },
      { ...TOLD, action: "allowed" },
    ]);
  });

  it("resumes without telling a computer that lacks the call", async () => {
    const user = userEvent.setup();
    state.settles = false;
    mount({ stamp: RESUME, webhooks: [PAUSED] });

    await vi.waitFor(() =>
      expect(button("Resume").hasAttribute("disabled")).toBe(false),
    );
    await user.click(await findButton("Resume"));

    expect(await screen.findByText("Resumed")).toBeTruthy();
    expect(writes()).toEqual([
      {
        op: "bindings.state",
        write: {
          ...BOT,
          bindingId: ALERTS_ID,
          paused: false,
          updatedAt: PAUSED.updatedAt,
        },
      },
    ]);
  });

  it("says it could not resume and keeps the answers", async () => {
    const user = userEvent.setup();
    server.failures["bindings.state"] = { kind: "unavailable" };
    mount({ stamp: RESUME, webhooks: [PAUSED] });

    await vi.waitFor(() =>
      expect(button("Resume").hasAttribute("disabled")).toBe(false),
    );
    await user.click(await findButton("Resume"));

    expect(
      await screen.findByText("Couldn’t resume · no connection"),
    ).toBeTruthy();
    expect(button("Resume")).toBeTruthy();
    expect(button("Not now")).toBeTruthy();
    expect(writes()).toHaveLength(1);
  });

  /** A card of another webhook, which has read the bot's list. */
  async function mountAfterARead() {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = stamp({
      kind: "added",
      state: "done",
      bindingId: BACKUPS.bindingId,
      name: BACKUPS.name,
    });
    const view = mount({ stamp: first, webhooks: [ALERTS, BACKUPS] });
    await screen.findByRole("button", { name: "More for Backups" });
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    vi.setSystemTime(Date.now() + 1_000);
    return { view, first: { stamp: first } };
  }

  function listReads() {
    return calls.filter((call) => "op" in call && call.op === "webhooks.list");
  }

  it("asks a new card to resume until the list has been read again", async () => {
    const user = userEvent.setup();
    const { view, first } = await mountAfterARead();
    const paused = { ...PAUSED, updatedAt: "2026-12-12T11:00:00.000Z" };
    server.webhooks = [paused, BACKUPS];
    const gate = hold();
    server.holds["webhooks.list"] = gate.held;

    view.redraw([first, { stamp: RESUME, startedAt: Date.now() }]);

    const drawn = within(
      screen.getByRole("region", { name: "Resume webhook: Alerts" }),
    );
    expect(drawn.queryByText("Resumed")).toBeNull();
    expect(drawn.getByRole("button", { name: "Not now" })).toBeTruthy();
    const resume = drawn.getByRole("button", { name: "Resume" });
    expect(resume.hasAttribute("disabled")).toBe(true);
    vi.setSystemTime(Date.now() + 1_000);
    await gate.release();
    await vi.waitFor(() => expect(resume.hasAttribute("disabled")).toBe(false));
    await user.click(resume);

    expect(await drawn.findByText("Resumed")).toBeTruthy();
    expect(writes()[0]).toMatchObject({
      op: "bindings.state",
      write: { updatedAt: paused.updatedAt },
    });
  });

  it("reads an old resume card as resumed from a list already read", async () => {
    const { view, first } = await mountAfterARead();

    view.redraw([first, { stamp: RESUME, startedAt: Date.now() - 120_000 }]);

    const drawn = screen.getByRole("region", {
      name: "Resume webhook: Alerts",
    });
    expect(within(drawn).getByText("Resumed")).toBeTruthy();
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(listReads()).toHaveLength(1);
  });

  it("reads the list once more for two new cards that come together", async () => {
    const { view, first } = await mountAfterARead();
    const third = stamp({
      kind: "added",
      state: "done",
      bindingId: "66666666-6666-4666-8666-666666666666",
      name: "Deploys",
    });

    view.redraw([
      first,
      { stamp: RESUME, startedAt: Date.now() },
      { stamp: third, startedAt: Date.now() },
    ]);

    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(listReads()).toHaveLength(2);
  });
});

describe("a webhook's card for someone without the connector right", () => {
  it.each([
    { state: "asks", shown: stamp({}), webhooks: [] },
    { state: "asks to resume", shown: RESUME, webhooks: [PAUSED] },
    { state: "failed", shown: stamp({ state: "failed" }), webhooks: [] },
  ])("adds nothing and says who can, while it $state", async (scene) => {
    mount({ stamp: scene.shown, webhooks: scene.webhooks, right: "may_not" });

    await screen.findByText("Ask a team admin to change the triggers.");

    for (const name of ["Allow", WEBHOOK_STANDING_LABEL, "Resume", "Try again"])
      expect(maybeButton(name)).toBeNull();
  });

  it.each([
    { state: "asks", shown: stamp({}), name: "Allow" },
    { state: "failed", shown: stamp({ state: "failed" }), name: "Try again" },
  ])(
    "still offers $name, while it $state, when the right could not be read",
    async (scene) => {
      mount({ stamp: scene.shown, right: "failed" });

      expect(
        await screen.findByRole("button", { name: scene.name }),
      ).toBeTruthy();
    },
  );

  it("has every answer in place, the adding ones disabled, until the right is read", async () => {
    mount({ right: "unread" });
    await waitFor(() =>
      expect(calls.some((c) => "op" in c && c.op === "mentions.list")).toBe(
        true,
      ),
    );

    for (const name of [WEBHOOK_STANDING_LABEL, "Allow"])
      expect(button(name).hasAttribute("disabled")).toBe(true);
    expect(button("Not now").hasAttribute("disabled")).toBe(false);
  });
});
