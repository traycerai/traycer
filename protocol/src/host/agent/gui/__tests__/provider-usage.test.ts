import { liveSnapshot } from "./outside-conversations-fixtures";
import { assistantRow } from "./chat-subscribe-frame-fixtures";
import { expect, it } from "vitest";
import { projectChatServerFrameForVersion } from "../chat-frame-compat";
import {
  chatSubscribeV179,
  chatSubscribeV180,
  openChatSubscribeWindowedServerFrameSchema,
} from "../subscribe";
import { hostStreamRpcRegistry } from "../../../registry";

const completed = {
  kind: "blockDelta",
  epicId: "epic",
  chatId: "chat",
  hasBinaryPayload: false,
  event: { type: "turn.completed", blockId: "b", turnId: "t", timestamp: 1 },
} as const;
const providerUsage = { contextUsedPercent: 11.2, sessionCredits: 0.75 };
const frame = { ...completed, event: { ...completed.event, providerUsage } };

it("carries native readings without manufacturing token counts", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];
  expect(
    line.versions[line.latestMinor].contract.serverFrameSchema.parse(frame),
  ).toEqual(frame);
  expect(openChatSubscribeWindowedServerFrameSchema.parse(frame)).toEqual(
    frame,
  );
});

it("projects the same completion for a client on 1.79", () => {
  const old = projectChatServerFrameForVersion(
    frame,
    chatSubscribeV179.schemaVersion,
  );
  expect(old).toEqual(completed);
  expect(chatSubscribeV179.serverFrameSchema.parse(old)).toEqual(completed);
});

it("replays old token usage unchanged on the new client", () => {
  const legacy = {
    ...completed,
    event: {
      ...completed.event,
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
    },
  };
  const old = chatSubscribeV179.serverFrameSchema.parse(legacy);
  expect(openChatSubscribeWindowedServerFrameSchema.parse(old)).toEqual(legacy);
  expect(openChatSubscribeWindowedServerFrameSchema.parse(completed)).toEqual(
    completed,
  );
});

it("negotiates only the latest reading on Focused reconnect and projects it away before 1.80", () => {
  const original = chatSubscribeV179.serverFrameSchema.parse(
    liveSnapshot(assistantRow([])),
  );
  if (original.kind !== "snapshot") throw new Error("missing snapshot");
  const derived = {
    ...original.snapshot.derived,
    latestProviderUsage: providerUsage,
  };
  const current = {
    ...original,
    snapshot: {
      ...original.snapshot,
      derived,
      focusedIndex: { ruleVersion: 12 },
    },
  };
  const parsed = chatSubscribeV180.serverFrameSchema.parse(current);
  expect(parsed).toMatchObject({
    snapshot: { derived: { latestProviderUsage: providerUsage } },
  });
  const projected = projectChatServerFrameForVersion(
    current,
    chatSubscribeV179.schemaVersion,
  );
  expect(projected).toEqual({
    ...original,
    snapshot: { ...original.snapshot, focusedIndex: { ruleVersion: 12 } },
  });
  expect(chatSubscribeV179.serverFrameSchema.parse(projected)).toEqual(
    projected,
  );
  expect(
    openChatSubscribeWindowedServerFrameSchema.parse(projected),
  ).not.toHaveProperty("snapshot.derived.latestProviderUsage");
});
