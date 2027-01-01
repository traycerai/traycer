/**
 * The website with a full Local Storage takes in a computer's list of drafts
 * once, through a real mirror session: what does not fit is not a failed list.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import * as coordinator from "@/lib/drafts/draft-mirror-coordinator";
import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import {
  composerDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  computerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { setWebApp } from "@/lib/mobile-app";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  FILLER,
  fillStorage,
  notice,
  reset,
  signIn,
  USER,
} from "@/stores/home/__tests__/full-storage.fixture";
import {
  readComposerDraftSnapshot,
  readStoredComposerDraftContent,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

const HOST = "listing-computer";

let locks: FakeWebLocks;
beforeEach(() => {
  locks = installFakeWebLocks();
  installFreshIndexedDb();
  setWebApp(true);
  reset();
  signIn(USER);
});

afterEach(() => {
  vi.useRealTimers();
  reset();
  locks.restore();
  setWebApp(false);
});

const CHATS = ["chat-1", "chat-2", "chat-3"];
const words = (id: string): string =>
  JSON.stringify(
    readComposerDraftSnapshot({ epicId: "epic-1", chatId: id }).content,
  );

function computerWithChatDrafts() {
  const computer = {
    ...computerDrafts(HOST, USER),
    storeId: checkedLandingHost(HOST),
  };
  for (const id of CHATS) {
    const document = composerDocument(id, 1, { epicId: "epic-1", chatId: id });
    if (document.kind !== "chat-composer") throw new Error("not a chat draft");
    computer.rows.set(id, {
      ...document,
      ownerHostId: HOST,
      adoption: { state: "adopted", hostId: HOST },
      portable: { ...document.portable, content: typed(`${id} words`) },
    });
  }
  return computer;
}

it("finishes every list, opens the stream and does not ask again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const computer = computerWithChatDrafts();
  fillStorage();

  // The second is a reconnect: the first may have left saves waiting.
  for (const _connection of [1, 2]) {
    const { listed, calls, release } = mirrorComputer(coordinator, computer);
    await vi.advanceTimersByTimeAsync(60_000);
    await listed;

    expect(calls.filter(({ method }) => method === "drafts.list")).toHaveLength(
      1,
    );
    for (const id of CHATS) expect(words(id)).toContain(`${id} words`);
    release();
  }
});

/** Past the 5 s after which a listed draft is saved, which is refused. */
const untilRefused = () => vi.advanceTimersByTimeAsync(6_000);

it("saves and sends what the person types into a draft that did not fit, once there is room", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const computer = computerWithChatDrafts();
  fillStorage();
  const { listed, session } = mirrorComputer(coordinator, computer);
  await listed;
  await untilRefused();
  expect(notice()).toBeDefined();
  window.localStorage.removeItem(FILLER);

  const address = { epicId: "epic-1", chatId: "chat-1" };
  useComposerDraftStore
    .getState()
    .setSnapshot(address, typed("chat-1 words and mine"), null);
  await untilRefused();
  await session.flush(["chat-1"]);

  expect(notice()).toBeUndefined();
  expect(readStoredComposerDraftContent(address)).toEqual(
    typed("chat-1 words and mine"),
  );
  expect(JSON.stringify(computer.rows.get("chat-1"))).toContain(
    "chat-1 words and mine",
  );
  expect(computer.rows.size).toBe(3);
});

it("shows a later version from the computer of a draft that did not fit, and keeps the others", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const computer = computerWithChatDrafts();
  fillStorage();
  const { listed, emitFrame } = mirrorComputer(coordinator, computer);
  await listed;
  await untilRefused();

  const draft = computer.rows.get("chat-1");
  if (draft?.kind !== "chat-composer") throw new Error("not a chat draft");
  emitFrame({
    kind: "upsert",
    hasBinaryPayload: false,
    draftId: "chat-1",
    revision: 2,
    storeSeq: 100,
    draft: {
      ...draft,
      revision: 2,
      portable: { ...draft.portable, content: typed("later words") },
    },
  });
  await untilRefused();

  expect(words("chat-1")).toContain("later words");
  expect(words("chat-2")).toContain("chat-2 words");
  expect(words("chat-3")).toContain("chat-3 words");
});
