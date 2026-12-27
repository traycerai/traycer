import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  ConnectorWebhook,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import {
  ALERTS,
  ALERTS_ID,
  BACKUPS,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { maskedKeyName } from "@/components/task-bots/bot-triggers/webhook/webhook-mask";
import {
  ADDED,
  RESUME,
  button,
  calls,
  card,
  mount,
  queryClient,
  server,
  stamp,
  writes,
  findButton,
} from "./webhook-card-live-test-support";

/** A webhook as the server lists it to a person who may not edit its bot. */
const HIDDEN: ConnectorWebhook = { ...ALERTS, address: null, keyHint: null };
const WEBHOOK_STANDING_LABEL =
  "Allow this bot to set up future webhooks with a key";

/** Every call that went to the bot's computer. */
function toComputer() {
  return calls.filter((call) => "action" in call);
}

async function listRead(): Promise<void> {
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

function expectNothingToDo(): void {
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
}

describe("WebhookCardLive in a published copy", () => {
  it("gives the owner what a server answers, and Test disabled", async () => {
    const user = userEvent.setup();
    mount({
      copy: true,
      stamp: ADDED,
      webhooks: [
        {
          ...ALERTS,
          waiting: { count: 3, since: new Date().toISOString() },
        },
      ],
    });
    await screen.findByRole("button", { name: "More for Alerts" });

    expect(screen.getByRole("textbox", { name: "Address" })).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: maskedKeyName(ALERTS) }),
    ).toBeTruthy();
    expect(screen.getByText(/^3 requests waiting since /)).toBeTruthy();
    expect(button("More for Alerts").hasAttribute("disabled")).toBe(false);
    expect(button("Test").hasAttribute("disabled")).toBe(true);

    await user.click(await findButton("More for Alerts"));
    await user.click(screen.getByRole("menuitem", { name: "Pause" }));

    expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
    expect(writes()).toMatchObject([
      { op: "bindings.state", write: { bindingId: ALERTS_ID, paused: true } },
    ]);
  });

  it("holds Test disabled with nothing waiting", async () => {
    mount({ copy: true, stamp: ADDED, webhooks: [ALERTS] });
    await screen.findByRole("button", { name: "More for Alerts" });

    expect(button("Test").hasAttribute("disabled")).toBe(true);
  });

  it.each<{ card: string; drawn: WebhookStamp; answers: string[] }>([
    {
      card: "asking",
      drawn: stamp({}),
      answers: ["Not now", WEBHOOK_STANDING_LABEL, "Allow"],
    },
    {
      card: "failed",
      drawn: stamp({ state: "failed", reason: "no connection" }),
      answers: ["Try again"],
    },
  ])(
    "draws the answers of the $card card disabled, and sends nothing",
    async ({ drawn, answers }) => {
      const user = userEvent.setup();
      mount({ copy: true, stamp: drawn });
      await listRead();

      expect(
        screen.getAllByRole("button").map((found) => found.textContent),
      ).toEqual(answers);
      for (const name of answers) {
        expect(button(name).hasAttribute("disabled")).toBe(true);
        await user.click(await findButton(name));
      }
      expect(writes()).toEqual([]);
    },
  );

  it("resumes a paused webhook on the server alone", async () => {
    const user = userEvent.setup();
    mount({
      copy: true,
      stamp: RESUME,
      webhooks: [{ ...ALERTS, state: "paused" }],
    });
    await listRead();

    expect(button("Not now").hasAttribute("disabled")).toBe(true);
    await user.click(await findButton("Resume"));

    expect(await screen.findByText("Resumed")).toBeTruthy();
    expect(writes()).toMatchObject([
      { op: "bindings.state", write: { bindingId: ALERTS_ID, paused: false } },
    ]);
    expect(toComputer()).toEqual([]);
  });

  it.each([
    { who: "a person who may only look", canEdit: false },
    { who: "one the server gives no address", canEdit: true },
  ])("shows $who the status line and nothing else", async ({ canEdit }) => {
    mount({ copy: true, canEdit, stamp: ADDED, webhooks: [HIDDEN] });

    expect(await screen.findByText("No requests yet")).toBeTruthy();
    expectNothingToDo();
    expect(toComputer()).toEqual([]);
  });

  it("offers a person who may only look no answers", async () => {
    mount({ copy: true, canEdit: false });
    await listRead();

    expect(screen.getByText(ALERTS.instruction)).toBeTruthy();
    expectNothingToDo();
  });

  it("reads Removed for a webhook gone from the list", async () => {
    mount({ copy: true, stamp: ADDED });

    await card("Webhook removed", "Alerts");
    expect(screen.queryByText("Webhook added")).toBeNull();
    expectNothingToDo();
  });

  it("heads a card whose list cannot be read as just a webhook", async () => {
    server.failures["webhooks.list"] = { kind: "forbidden" };
    mount({ copy: true, stamp: ADDED, webhooks: [ALERTS] });

    await card("Webhook", "Alerts");
    expect(screen.queryByText("Webhook added")).toBeNull();
    expect(screen.getByText(ALERTS.instruction)).toBeTruthy();
    expectNothingToDo();
  });

  it("reads the list once for three cards of one bot", async () => {
    const third: ConnectorWebhook = {
      ...ALERTS,
      bindingId: "66666666-6666-4666-8666-666666666666",
      name: "Deploys",
    };
    const view = mount({
      copy: true,
      stamp: ADDED,
      webhooks: [ALERTS, BACKUPS, third],
    });
    view.redraw(
      [ALERTS, BACKUPS, third].map(({ bindingId, name }) => ({
        stamp: { ...ADDED, bindingId, name },
      })),
    );

    for (const { name } of [ALERTS, BACKUPS, third]) {
      await screen.findByRole("button", { name: `More for ${name}` });
    }
    await listRead();
    expect(calls.map((call) => ("op" in call ? call.op : null)).sort()).toEqual(
      ["descriptors.list", "mentions.list", "webhooks.list"],
    );
  });

  it("asks nothing for a card copied into a fork", () => {
    mount({
      copy: true,
      stamp: stamp({ forkedWithoutAnswer: true }),
      webhooks: [ALERTS],
    });

    expectNothingToDo();
    expect(calls).toEqual([]);
  });

  // A card is told of again once while the module lives, so each row draws a
  // block of its own.
  it.each([
    { drawn: "the live chat", copy: false, told: 1 },
    { drawn: "a published copy", copy: true, told: 0 },
  ])(
    "tells the computer $told times of an answered ask in $drawn",
    async ({ copy, told }) => {
      mount({ block: `told-${told}`, copy, webhooks: [ALERTS] });

      await screen.findByRole("button", { name: "More for Alerts" });
      await listRead();

      expect(toComputer()).toHaveLength(told);
    },
  );
});
