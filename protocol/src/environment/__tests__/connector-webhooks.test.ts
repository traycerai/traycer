import { describe, expect, it } from "vitest";
import {
  connectorWebhookCreateSchema,
  connectorWebhookSetRequestSchema,
  connectorWebhookSetResponseReaderSchema,
  connectorWebhooksResponseReaderSchema,
  webhookRequestDrawingSchema,
} from "@traycer/protocol/environment/connector-webhooks";

const bot = { taskId: "task", botOwnerKey: "owner", botChatId: "bot" };
const bindingId = "0f8fad5b-d9cb-469f-a165-70867728950e";
const add = {
  bindingId,
  name: "n".repeat(80),
  instruction: "i".repeat(2_000),
  askedByUserId: null,
  to: "bot",
};
const move = { bindingId, to: { chatId: "worker-1" } };

describe("a bot's webhooks set request", () => {
  it.each([{ list: true }, { add }, { move }])("takes %j alone", (one) => {
    expect(
      connectorWebhookSetRequestSchema.safeParse({ ...bot, ...one }).success,
    ).toBe(true);
  });

  it.each([
    { sent: "nothing to do", body: {} },
    { sent: "list and add", body: { list: true, add } },
    { sent: "list and move", body: { list: true, move } },
    { sent: "add and move", body: { add, move } },
    {
      sent: "a name of 81 characters",
      body: { add: { ...add, name: "n".repeat(81) } },
    },
    {
      sent: "an instruction of 2,001 characters",
      body: { add: { ...add, instruction: "i".repeat(2_001) } },
    },
  ])("refuses $sent", ({ body }) => {
    expect(
      connectorWebhookSetRequestSchema.safeParse({ ...bot, ...body }).success,
    ).toBe(false);
  });
});

describe("adding a webhook", () => {
  const kinds = [
    { keyKind: "key" },
    { keyKind: "tool", toolSecret: "made-up-secret" },
    { keyKind: "none" },
  ];
  const write = { ...bot, bindingId, name: null, instruction: null };

  it.each(kinds)("says who gets the requests: %j", (kind) => {
    for (const receiverChatId of [null, "worker-1"]) {
      expect(
        connectorWebhookCreateSchema.parse({
          ...write,
          ...kind,
          receiverChatId,
        }),
      ).toEqual({ ...write, ...kind, receiverChatId });
    }
    expect(
      connectorWebhookCreateSchema.safeParse({ ...write, ...kind }).success,
    ).toBe(false);
  });
});

describe("what an older computer reads", () => {
  const held = {
    bindingId,
    name: "Deploys",
    instruction: "Say what shipped.",
    state: "active",
    receiver: { chatId: "worker-1" },
  };

  const answers = [
    { kind: "listed" },
    { kind: "set", bindingId },
    { kind: "needs_person" },
    { kind: "refused", message: "This bot has too many webhooks." },
    { kind: "unavailable" },
  ];

  it.each(answers)("reads %j with a field it does not know", (answer) => {
    expect(
      connectorWebhookSetResponseReaderSchema.parse({
        ...answer,
        webhooks: [held],
        added: 1,
      }),
    ).toEqual({ ...answer, webhooks: [held] });
  });

  it.each(answers)("reads %j with a webhook that has more", (answer) => {
    expect(
      connectorWebhookSetResponseReaderSchema.parse({
        ...answer,
        webhooks: [
          { ...held, added: 1, receiver: { ...held.receiver, added: 1 } },
          { ...held, added: 1, receiver: "bot" },
        ],
      }),
    ).toEqual({ ...answer, webhooks: [held, { ...held, receiver: "bot" }] });
  });
});

describe("what an older app reads", () => {
  it("reads a list with fields it does not know", () => {
    const at = "2026-12-01T00:00:00.000Z";
    const webhook = {
      bindingId,
      name: "Deploys",
      instruction: "Say what shipped.",
      state: "active",
      keyKind: "key",
      keyHint: "abcd",
      address: "https://hooks.example.test/made-up",
      addressHint: "…e-up",
      receiverChatId: null,
      origin: "manual",
      waiting: { count: 1, since: at },
      notDelivered: 0,
      lastDelivered: null,
      lastTest: null,
      lastRefused: { at, reason: "wrong_key" },
      changed: { what: "key", at },
      updatedAt: at,
    };

    const read = connectorWebhooksResponseReaderSchema.parse({
      webhooks: [
        {
          ...webhook,
          added: 1,
          waiting: { ...webhook.waiting, added: 1 },
          lastRefused: { ...webhook.lastRefused, added: 1 },
          changed: { ...webhook.changed, added: 1 },
        },
      ],
      added: 1,
    });

    expect(read).toEqual({ webhooks: [webhook] });
  });

  it("reads a request drawing with fields it does not know", () => {
    const drawing = {
      bindingId,
      name: "Deploys",
      title: null,
      fields: [{ label: "status", value: "passed" }],
      raw: "{}",
      cut: false,
      test: false,
    };

    expect(
      webhookRequestDrawingSchema.parse({
        ...drawing,
        added: 1,
        fields: [{ ...drawing.fields[0], added: 1 }],
      }),
    ).toEqual(drawing);
  });
});
