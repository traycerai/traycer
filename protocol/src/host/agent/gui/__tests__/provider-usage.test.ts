import { expect, it } from "vitest";
import { projectChatServerFrameForVersion } from "../chat-frame-compat";
import {
  chatSubscribeV178,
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

it("projects the same completion for a client on 1.78", () => {
  const old = projectChatServerFrameForVersion(
    frame,
    chatSubscribeV178.schemaVersion,
  );
  expect(old).toEqual(completed);
  expect(chatSubscribeV178.serverFrameSchema.parse(old)).toEqual(completed);
});

it("replays old token usage unchanged on the new client", () => {
  const legacy = {
    ...completed,
    event: {
      ...completed.event,
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
    },
  };
  const old = chatSubscribeV178.serverFrameSchema.parse(legacy);
  expect(openChatSubscribeWindowedServerFrameSchema.parse(old)).toEqual(legacy);
  expect(openChatSubscribeWindowedServerFrameSchema.parse(completed)).toEqual(
    completed,
  );
});
