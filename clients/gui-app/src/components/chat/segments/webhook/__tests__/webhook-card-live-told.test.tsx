import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  secondWebhookBindingId,
  type WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import {
  ALERTS,
  ALERTS_ID,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  ADDED,
  BOT,
  RESUME,
  calls,
  hold,
  maybeButton,
  mount,
  server,
  stamp,
  state,
  findButton,
} from "./webhook-card-live-test-support";

// A card is told of again once while the module lives, so each case draws a
// block of its own.

/** What the computer was told was allowed. */
function allowed() {
  return calls.filter((call) => "action" in call && call.action === "allowed");
}

function toldOf(block: string) {
  return {
    epicId: BOT.taskId,
    chatId: BOT.botChatId,
    blockId: `${block}-0`,
    action: "allowed",
  };
}

/** The webhook's own card, for a person who can edit it: the list has answered. */
function liveCard() {
  return screen.findByRole("button", { name: "More for Alerts" });
}

describe("WebhookCardLive, a computer that never took the answer", () => {
  it.each<{ block: string; card: WebhookStamp }>([
    { block: "waiting", card: stamp({}) },
    {
      block: "failed",
      card: stamp({ state: "failed", reason: "no connection" }),
    },
    { block: "resume", card: RESUME },
  ])(
    "tells it once for a $block card whose webhook is there",
    async ({ block, card }) => {
      mount({ block, stamp: card, webhooks: [ALERTS] });

      await vi.waitFor(() => expect(allowed()).toEqual([toldOf(block)]));
    },
  );

  it("tells it once for a webhook added under the card's second id", async () => {
    mount({
      block: "second-id",
      stamp: stamp({}),
      webhooks: [{ ...ALERTS, bindingId: secondWebhookBindingId(ALERTS_ID) }],
    });

    await liveCard();

    expect(maybeButton("Allow")).toBeNull();
    await vi.waitFor(() => expect(allowed()).toEqual([toldOf("second-id")]));
  });

  it("keeps a resume card Resumed when its webhook is paused again", async () => {
    const view = mount({
      block: "paused-again",
      stamp: RESUME,
      webhooks: [ALERTS],
    });
    await vi.waitFor(() => expect(allowed()).toEqual([toldOf("paused-again")]));

    // The new name shows when the list that says paused has been drawn.
    server.webhooks = [{ ...ALERTS, name: "Renamed", state: "paused" }];
    view.redraw([{ stamp: { ...RESUME, state: "done" } }]);
    await screen.findByRole("region", { name: "Resume webhook: Renamed" });

    expect(screen.getByRole("status").textContent).toBe("Resumed");
    expect(screen.queryByRole("button")).toBeNull();
    expect(allowed()).toEqual([toldOf("paused-again")]);
  });

  it("tells nothing to a computer that cannot take it", async () => {
    state.settles = false;
    mount({ block: "old-computer", stamp: stamp({}), webhooks: [ALERTS] });

    await liveCard();

    expect(allowed()).toEqual([]);
  });

  it("does not tell it again when the card is drawn anew", async () => {
    const view = mount({
      block: "redrawn",
      stamp: stamp({}),
      webhooks: [ALERTS],
    });
    await liveCard();

    view.redraw([]);
    expect(screen.queryByRole("region")).toBeNull();
    view.redraw([{}]);
    await liveCard();

    expect(allowed()).toEqual([toldOf("redrawn")]);
  });

  it("tells nothing for a person who cannot edit the bot", async () => {
    mount({
      block: "viewer",
      stamp: stamp({}),
      webhooks: [{ ...ALERTS, address: null, keyHint: null }],
      canEdit: false,
    });

    await screen.findByText("No requests yet");

    expect(allowed()).toEqual([]);
  });

  it.each<{ block: string; card: WebhookStamp }>([
    { block: "done", card: ADDED },
    { block: "dismissed", card: stamp({ state: "dismissed" }) },
    { block: "adding", card: stamp({ state: "adding" }) },
  ])("tells nothing for a card that says $block", async ({ block, card }) => {
    mount({ block, stamp: card, webhooks: [ALERTS] });

    await liveCard();

    expect(allowed()).toEqual([]);
  });

  /** Presses Allow with a computer that answers only when let go. */
  async function allowWithSlowComputer(block: string, takes: boolean) {
    const user = userEvent.setup();
    const gate = hold();
    const card = stamp({});
    mount({ block, stamp: card });
    state.computer = async (request) => {
      calls.push(request);
      await gate.held;
      if (!takes) throw new Error("older computer");
      return { kind: "webhook", webhook: { ...card, state: "done" } };
    };
    await user.click(await findButton("Allow"));
    await liveCard();
    await gate.release();
  }

  it("says nothing more after an Allow here that the computer took", async () => {
    await allowWithSlowComputer("taken", true);

    expect(allowed()).toEqual([toldOf("taken")]);
  });

  it("says it once more after an Allow whose answer the computer refused", async () => {
    await allowWithSlowComputer("refused", false);

    await vi.waitFor(() =>
      expect(allowed()).toEqual([toldOf("refused"), toldOf("refused")]),
    );
  });
});
