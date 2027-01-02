import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { beforeEach, expect, it, onTestFinished } from "vitest";
import {
  keepReturningBox,
  readReturningBox,
  RETURNING_BOX_KEY,
  type ReturningChat,
} from "@/lib/composer/returning-box";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";

const CHAT: ReturningChat = {
  userId: "me",
  hostId: "my-mac",
  epicId: "task",
  chatId: "chat",
};
const SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  profileId: null,
  model: "opus",
  reasoningEffort: "high",
  serviceTier: null,
  ultracode: false,
  permissionMode: "full_access",
  agentMode: "regular",
};

beforeEach(() => {
  localStorage.clear();
  setHostedSignIn(true);
  onTestFinished(() => setHostedSignIn(false));
});

it("tells the next page what this person's message box ran on", () => {
  keepReturningBox(CHAT, {
    ...SETTINGS,
    profileBinding: { kind: "source-unidentified" },
  });
  expect(readReturningBox(CHAT)).toEqual(SETTINGS);
  for (const other of [
    { userId: "someone-else" },
    { hostId: "my-pc" },
    { epicId: "other" },
    { chatId: "other" },
  ])
    expect(readReturningBox({ ...CHAT, ...other })).toBeNull();
});

it("forgets a chat that stopped taking messages, and no other", () => {
  const other = { ...CHAT, chatId: "other" };
  keepReturningBox(CHAT, SETTINGS);
  keepReturningBox(other, SETTINGS);
  keepReturningBox(CHAT, null);
  expect(readReturningBox(CHAT)).toBeNull();
  expect(readReturningBox(other)).toEqual(SETTINGS);
});

it("keeps the chats seen last", () => {
  for (let n = 0; n < 13; n++) {
    keepReturningBox({ ...CHAT, chatId: `chat-${n}` }, SETTINGS);
    keepReturningBox({ ...CHAT, chatId: "chat-0" }, SETTINGS);
  }
  const kept = Array.from({ length: 13 }, (_, n) =>
    readReturningBox({ ...CHAT, chatId: `chat-${n}` }),
  );
  expect(kept.map((settings) => settings !== null)).toEqual([
    true,
    false,
    ...Array.from({ length: 11 }, () => true),
  ]);
});

it.each(["not json", "{}", '[null, {"chatId": 1}]'])(
  "draws no early box from %s",
  (stored) => {
    localStorage.setItem(RETURNING_BOX_KEY, stored);
    expect(readReturningBox(CHAT)).toBeNull();
  },
);

it("draws no early box from settings this version cannot read", () => {
  localStorage.setItem(
    RETURNING_BOX_KEY,
    JSON.stringify([{ ...CHAT, settings: { harnessId: "claude" } }]),
  );
  expect(readReturningBox(CHAT)).toBeNull();
});

it("keeps nothing away from the address whose sign-out removes it", () => {
  setHostedSignIn(false);
  keepReturningBox(CHAT, SETTINGS);
  expect(localStorage.getItem(RETURNING_BOX_KEY)).toBeNull();
});
