import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { expect, it } from "vitest";
import { activationPayloadFromPushData } from "../../../../../mobile/src/push-registration";
import { parsePushTap } from "../push";

const ids = { entryId: "entry", epicId: "task", chatId: "chat" };
const place = { epicId: "task", chatId: "chat" };

function tapped(data: Record<string, string>) {
  return parsePushTap(activationPayloadFromPushData(data));
}

it.each([
  [
    "a browser tab",
    { browserSessionId: "s", browserTabId: "t" },
    { kind: "browserSession", epicId: "task", sessionId: "s", tabId: "t" },
  ],
  [
    "an approval",
    { approvalId: "a" },
    { kind: "approval", ...place, approvalId: "a" },
  ],
  [
    "an interview",
    { interviewBlockId: "i" },
    { kind: "interview", ...place, interviewBlockId: "i" },
  ],
  [
    "a feedback draft",
    { feedbackBlockId: "f" },
    { kind: "feedbackDraft", ...place, blockId: "f" },
  ],
  [
    "an agent's request",
    { requestId: "r", requestBlockId: "b" },
    { kind: "chat", ...place, requestId: "r", requestBlockId: "b" },
  ],
])("opens the exact target of %s", (_, target, payload) => {
  expect(tapped({ ...ids, originHostId: "host", ...target })).toEqual({
    payload,
    entryId: "entry",
    originHostId: "host",
  });
});

it("opens the chat, or the task when no chat is named", () => {
  expect(tapped(ids)?.payload).toEqual({ kind: "chat", ...place });
  expect(tapped({ entryId: "entry", epicId: "task" })?.payload).toEqual({
    kind: "epic",
    epicId: "task",
  });
});

it("names a long chat id the way the cloud holds it", () => {
  const chatId = `${"a".repeat(36)}-phase-conversation`;
  expect(tapped({ ...ids, chatId })?.payload).toMatchObject({
    chatId: cloudChatIdOf(chatId),
  });
});

const setup = { setupEnvironmentId: "env", setupOs: "linux" };

it("opens a sandbox setup that has no chat", () => {
  expect(tapped({ entryId: "entry", ...setup })?.payload).toMatchObject({
    kind: "sandboxSetup",
    environmentId: "env",
    anchor: "sandbox-setup-build-linux",
  });
});

it("keeps a chat's sandbox setup as the fallback", () => {
  expect(tapped({ ...ids, ...setup })?.payload).toMatchObject({
    kind: "chat",
    ...place,
    ifGone: {
      kind: "sandboxSetup",
      environmentId: "env",
      anchor: "sandbox-setup-build-linux",
    },
  });
});

it("is null for data that names no place", () => {
  expect(tapped({ entryId: "entry" })).toBeNull();
  expect(parsePushTap(null)).toBeNull();
});
