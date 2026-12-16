import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import {
  LandingSendStore,
  type LandingDraftCopies,
} from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";

/**
 * What main tells a window about the takes its sends made: once the window
 * whose document made a take is gone, that take as one a later document must
 * recover.
 */
const NO_COPIES: LandingDraftCopies = {};
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const SCOPE = {
  hostId: "host",
  accountId: "account-a",
  epicId: "epic",
  chatId: "chat",
};
const TARGET = { hostId: "owner-host", accountId: SCOPE.accountId };

let directory: string;
let service: DesktopStateService | null = null;
let store: LandingSendStore | null = null;
let live: string[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-take-custody-"));
  live = ["w1", "w2"];
  const clock = new FakeClock(10_000);
  service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: quiet,
  });
  await service.load();
  store = new LandingSendStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock,
    logger: quiet,
    ledger: service,
  });
  store.load();
  store.attachWindows(() => live);
  clockNow = () => clock.now();
});

afterEach(async () => {
  store?.dispose();
  store = null;
  await service?.flush();
  service = null;
  await rm(directory, { recursive: true, force: true });
});

let clockNow: () => number = () => 0;

function theStore(): LandingSendStore {
  if (store === null) throw new Error("no store");
  return store;
}

function track(
  windowId: string,
  draftId: string,
  messageId: string,
  chatId: string,
) {
  const address = { kind: "chat-composer" as const, key: `epic:${chatId}` };
  return theStore().call(
    {
      kind: "track-chat-draft-send",
      send: {
        ...SCOPE,
        chatId,
        messageId,
        drafts: [
          {
            draftId,
            target: TARGET,
            source: {
              address,
              draftId,
              row: JSON.stringify({ draftId, content: "prompt" }),
              clearRevision: 0,
              observedEditId: null,
            },
          },
        ],
      },
    },
    windowId,
    NO_COPIES,
  ).response;
}

function takes() {
  const answer = theStore().call(
    { kind: "read-chat-draft-takes", accountId: SCOPE.accountId },
    "w2",
    NO_COPIES,
  ).response;
  if (answer.kind !== "chat-draft-takes") throw new Error("takes unread");
  return answer.takes;
}

it("reports a take whose dispatching document ended as resumed, after the grace the host is owed, and leaves another window's take as it was", () => {
  track("w1", "draft-1", "message-1", "chat-1");
  track("w2", "draft-2", "message-2", "chat-2");
  expect(takes().map(({ resumed }) => resumed)).toEqual([false, false]);

  theStore().documentEnded("w1");

  const byMessage = new Map(takes().map((take) => [take.messageId, take]));
  expect(byMessage.get("message-1")).toMatchObject({ resumed: true });
  expect(
    byMessage.get("message-1")?.resumedRecoveryReadyAt ?? 0,
  ).toBeGreaterThanOrEqual(clockNow() + HELD_LANDING_SEND_DEADLINE_MS);
  expect(byMessage.get("message-2")).toMatchObject({ resumed: false });
});

it("treats the takes of a window missing from the live list as abandoned, both on a windows change and on a read", () => {
  track("w1", "draft-1", "message-1", "chat-1");
  live = ["w2"];
  theStore().windowsChanged();
  expect(takes()).toMatchObject([{ messageId: "message-1", resumed: true }]);

  track("w2", "draft-3", "message-3", "chat-3");
  live = [];
  expect(takes().map(({ resumed }) => resumed)).toEqual([true, true]);
});

function custodyRevision(): number {
  const answer = theStore().call({ kind: "list" }, "w2", NO_COPIES).response;
  if (answer.kind !== "listed") throw new Error("not listed");
  if (answer.view.displacedDraftRevision === undefined) {
    throw new Error("missing displacedDraftRevision");
  }
  return answer.view.displacedDraftRevision;
}

it("moves the custody revision and publishes when a sibling window's document ends, so a window still open recovers its take without a new snapshot", () => {
  track("w1", "draft-1", "message-1", "chat-1");
  const before = custodyRevision();
  let published = 0;
  theStore().onChange(() => {
    published++;
  });

  theStore().documentEnded("w1");

  expect(published).toBeGreaterThan(0);
  expect(custodyRevision()).toBeGreaterThan(before);
  const [take] = takes();
  expect(take).toMatchObject({ resumed: true });
  expect(take?.resumedRecoveryReadyAt ?? 0).toBeGreaterThanOrEqual(
    clockNow() + HELD_LANDING_SEND_DEADLINE_MS,
  );
});

it("does not move the custody revision when the window that ends made no take", () => {
  track("w2", "draft-2", "message-2", "chat-2");
  const before = custodyRevision();
  let published = 0;
  theStore().onChange(() => {
    published++;
  });

  theStore().documentEnded("w1");

  expect(published).toBe(0);
  expect(custodyRevision()).toBe(before);
});

it("answers a queue edit send's hand-back to the read that names it as a queue edit", () => {
  const address = { kind: "chat-composer" as const, key: "epic:chat-1" };
  theStore().call(
    {
      kind: "track-chat-draft-send",
      send: {
        ...SCOPE,
        chatId: "chat-1",
        messageId: "action-1",
        queueEdit: true,
        drafts: [
          {
            draftId: "draft-1",
            target: TARGET,
            source: {
              address,
              draftId: "draft-1",
              row: JSON.stringify({ draftId: "draft-1", content: "prompt" }),
              clearRevision: 0,
              observedEditId: null,
            },
          },
        ],
      },
    },
    "w1",
    NO_COPIES,
  );
  const read = (queueEdit: true | undefined) =>
    theStore().call(
      {
        kind: "read-chat-draft-return",
        scope: { ...SCOPE, chatId: "chat-1" },
        messageId: "action-1",
        ...(queueEdit === true ? { queueEdit } : {}),
      },
      "w1",
      NO_COPIES,
    ).response;

  expect(read(true)).toMatchObject({ returned: "held" });
  expect(read(undefined)).toMatchObject({ returned: "gone" });
});
