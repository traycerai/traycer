import { afterEach, beforeEach, expect, it } from "vitest";
import {
  relayedPermission,
  relayedChange,
  relayedListening,
} from "@/components/chat/__tests__/relayed-permission-fixture";
import {
  appendedTexts,
  cardActions,
  say,
  setUpCall,
  tearDownCall,
  voiceReads,
} from "./call-controller-harness";
import {
  answer,
  bot,
  hear,
  quiet,
  raise,
  soon,
} from "./call-controller-cards-support";

beforeEach(setUpCall);
afterEach(tearDownCall);

const READING =
  "From Scout in Release. Permission needed: Run the tests. The command is npm test. Allow or deny?";

const READ_BACK =
  "From Scout in Release. Allow: Run the tests. The command is npm test. Is that right?";

it("queues a read-back when yes begins before the reading is heard", async () => {
  await raise([relayedPermission("npm test")]);
  await soon();
  expect(appendedTexts().at(-1)).toBe(READING);
  await answer("yes", { outcome: "decision", decision: "allow" });
  await soon();
  expect(cardActions(bot())).toEqual([]);
  expect(appendedTexts().at(-1)).toBe(READ_BACK);
});

it("keeps the request on screen when the voice omits its source", async () => {
  await raise([relayedPermission("npm test")]);
  await soon();
  expect(appendedTexts().at(-1)).toBe(READING);
  await voiceReads(
    "Permission needed: Run the tests. The command is npm test. Allow or deny?",
  );
  await quiet();
  expect(appendedTexts().slice(0, 2)).toEqual([READING, READING]);
  expect(appendedTexts().at(-1)).toBe(
    "There's something to approve on screen.",
  );
  await say("yes");
  expect(cardActions(bot())).toEqual([]);
});

it("allows the confirm after the complete reading and read-back are heard", async () => {
  await raise([relayedPermission("npm test")]);
  expect(await hear()).toBe(READING);
  await answer("allow", { outcome: "decision", decision: "allow" });
  expect(await hear()).toBe(READ_BACK);
  await say("yes");
  expect(cardActions(bot())).toMatchObject([
    { kind: "requestDecide", requestId: "confirm-1", decision: "allowOnce" },
  ]);
});

it.each(["npm test --watch", `make ${"target ".repeat(12)}`])(
  "keeps an unspeakable command on screen: %s",
  async (command) => {
    await raise([relayedPermission(command)]);
    expect(await hear()).toBe("There's something to approve on screen.");
    await say("yes");
    expect(cardActions(bot())).toEqual([]);
  },
);

it("reads the relayed service question and subject before a decision", async () => {
  await raise([relayedChange()]);
  await soon();
  expect(appendedTexts().at(-1)).toBe(
    "From Scout in Release. Permission needed: Resolve this issue in Sentry? Checkout error. Allow or deny?",
  );
  await answer("yes", { outcome: "decision", decision: "allow" });
  await soon();
  expect(cardActions(bot())).toEqual([]);
});

it("reads the relayed listening place, level and count", async () => {
  await raise([relayedListening()]);
  expect(await hear()).toBe(
    "From Scout in Release. Permission needed: Hear all messages in Launch team. 42 posts in 24 h. Allow or deny?",
  );
});

it("sends no decision when yes begins before the relayed listening request is heard", async () => {
  await raise([relayedListening()]);
  await soon();
  await answer("yes", { outcome: "decision", decision: "allow" });
  await soon();
  expect(cardActions(bot())).toEqual([]);
});
