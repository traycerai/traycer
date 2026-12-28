import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import { chooseChats } from "@/lib/chat-choices/choose-chats";
import {
  changeTaskChoices,
  readTaskChoices,
  taskChoicesKey,
} from "@/lib/chat-choices/chat-choices-store";
import {
  answerFrom,
  chat,
  chatsOf,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const AGENT_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const CHATS = chatsOf([chat("a", { role: null }), chat("b", { role: null })]);

function seed(
  epicId: string,
  choices: readonly (readonly [string, ChatChoicePlace])[],
): void {
  changeTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID), () => ({
    newest: answerFrom("start", choices, true),
  }));
}

function state(epicId: string) {
  return readTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID));
}

afterEach(() => vi.useRealTimers());

describe("choice request lines", () => {
  it.each(["first", "replace", "takeback"] as const)(
    "retries an identical lost %s save",
    async (mode) => {
      const rig = makeRig(`lost-${mode}`);
      const before =
        mode === "first"
          ? []
          : [["a", mode === "replace" ? AGENT_B : BOT] as const];
      seed(rig.way.epicId, before);
      rig.connect();
      vi.useFakeTimers();
      const place = mode === "takeback" ? null : BOT;
      const press = chooseChats(rig.way, CHATS, ["a"], place);
      const initial = await rig.next();
      rig.fail(0);
      await vi.advanceTimersByTimeAsync(5_000);
      const retry = await rig.next();
      expect(retry.request).toEqual(initial.request);
      rig.respond(
        1,
        answerFrom("kept", mode === "takeback" ? [] : [["a", BOT]], true),
      );
      await press;
      expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
      if (mode === "takeback") {
        expect(state(rig.way.epicId).last).toBeNull();
      } else {
        expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
      }
    },
  );

  it.each(["error", "none"] as const)(
    "retries the exact first save after %s",
    async (loss) => {
      const rig = makeRig(`lost-${loss}`);
      seed(rig.way.epicId, []);
      rig.connect();
      vi.useFakeTimers();
      const press = chooseChats(rig.way, CHATS, ["a"], BOT);
      const first = await rig.next();
      if (loss === "error") rig.fail(0);
      else rig.respond(0, { kind: "none", reason: "not-kept" });
      await vi.advanceTimersByTimeAsync(5_000);
      const retry = await rig.next();
      expect(retry.request).toEqual(first.request);
      rig.respond(1, answerFrom("kept", [["a", BOT]], true));
      await press;
    },
  );

  it("takes a retry immediately when a new connection arrives before five seconds", async () => {
    const rig = makeRig("lost-connection-retry");
    seed(rig.way.epicId, []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    const first = await rig.next();
    rig.fail(0);
    rig.reconnect();
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
  });
});
