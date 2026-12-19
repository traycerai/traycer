import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type {
  DesktopStateChange,
  DesktopStateRecordValue,
  JsonValue,
} from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  scopedComposerDraftKey,
} from "@/lib/drafts/chat-draft-address";
import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  address,
  createMirroredDraftDeliveryHarness,
  identity,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

const harness = createMirroredDraftDeliveryHarness();

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** One typed character, as the chat composer reports it. */
function typeCharacter(renderer: Renderer, text: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, doc(text), null);
  renderer.composer.recordComposerAuthoredEdit(address);
}

interface EditReply {
  readonly requestId: string;
  readonly record: { readonly value: unknown; readonly revision: number };
}

/** A window over `main` whose record edits' answers the test can await. */
async function openWindowWithReplies(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
) {
  const replies: Promise<EditReply>[] = [];
  const edits: Array<Parameters<DesktopStateTestBridge["setItem"]>[0]> = [];
  const published: DesktopStateChange[] = [];
  const opened: { bridge: DesktopStateTestBridge | null } = { bridge: null };
  const openWindow = main.openWindow.bind(main);
  const spy = vi.spyOn(main, "openWindow").mockImplementation((id) => {
    const bridge = openWindow(id);
    if (id !== windowId) return bridge;
    opened.bridge = bridge;
    const setItem = bridge.setItem.bind(bridge);
    bridge.setItem = (request) => {
      if (request.id.key === COMPOSER_KEY) edits.push(request);
      const reply = setItem(request);
      replies.push(reply);
      return reply;
    };
    const receive = bridge.receive.bind(bridge);
    bridge.receive = (change) => {
      if (change.kind === "record" && change.id.key === COMPOSER_KEY)
        published.push(change);
      receive(change);
    };
    return bridge;
  });
  const renderer = await harness.openRenderer(main, ledger, windowId);
  spy.mockRestore();
  if (opened.bridge === null) throw new Error("window was not opened");
  return {
    renderer,
    bridge: opened.bridge,
    edits,
    published,
    /** Resolves once main answered every edit this window sent. */
    answered: () => Promise.all(replies),
  };
}

async function storeOtherDrafts(
  main: DesktopStateTestMain,
  renderer: Renderer,
  count: number,
): Promise<void> {
  const store = renderer.composer.useComposerDraftStore.getState();
  for (let index = 0; index < count; index += 1)
    store.setSnapshot(
      { epicId: address.epicId, chatId: `other-${index}` },
      doc(`${index} ${"x".repeat(900)}`),
      null,
    );
  await main.flush();
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Bytes `JSON.stringify` and `JSON.parse` handle while `work` runs, left out
 * where main writes its record file: that write is main's own durability
 * cost, not what a keystroke costs the window or main's serving of it.
 */
async function serializedBytes(work: () => Promise<void>): Promise<number> {
  let bytes = 0;
  let measuring = true;
  const stringify = JSON.stringify.bind(JSON);
  const parse = JSON.parse.bind(JSON);
  const count = (length: number): void => {
    if (!measuring) return;
    measuring = false;
    try {
      if (!(new Error().stack ?? "").includes("envelopeText")) bytes += length;
    } finally {
      measuring = true;
    }
  };
  const spiedStringify = vi
    .spyOn(JSON, "stringify")
    .mockImplementation((value, replacer, space) => {
      const out = stringify(value, replacer, space);
      // `undefined` for a value JSON has no text for.
      count(String(out).length);
      return out;
    });
  const spiedParse = vi
    .spyOn(JSON, "parse")
    .mockImplementation((text, reviver) => {
      count(String(text).length);
      const parsed: unknown = parse(text, reviver);
      return parsed;
    });
  try {
    await work();
  } finally {
    spiedStringify.mockRestore();
    spiedParse.mockRestore();
  }
  return bytes;
}

async function bytesOfOneKeystroke(storedDrafts: number): Promise<number> {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const { renderer, answered } = await openWindowWithReplies(
    main,
    ledger,
    "w2",
  );
  await storeOtherDrafts(main, renderer, storedDrafts);
  // The first keystroke after the drafts were stored reads them all once.
  typeCharacter(renderer, "a");
  await answered();
  await main.flush();
  return serializedBytes(async () => {
    typeCharacter(renderer, "ab");
    await answered();
    await main.flush();
  });
}

it("serializes and parses about the same bytes for a typed character whether 1 or 300 drafts are stored", async () => {
  // Warm the stack's source map read so it is not counted below.
  void new Error().stack;
  const withOne = await bytesOfOneKeystroke(1);
  await harness.retirements?.close();
  await harness.preferences?.close();
  const withMany = await bytesOfOneKeystroke(300);

  expect(withOne).toBeGreaterThan(0);
  expect(withMany - withOne).toBeLessThan(64 * 1024);
});

async function openTypingWindow() {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const opened = await openWindowWithReplies(main, ledger, "w2");
  const { preferenceStorage } =
    await import("@/lib/persist/preference-storage");
  return { main, ledger, preferenceStorage, ...opened };
}

function lastPublished(published: readonly DesktopStateChange[]) {
  const change = published.at(-1);
  if (change?.kind !== "record") throw new Error("main published no record");
  return change;
}

it("reads the copy's text as the JSON of the record main served, after a typed character", async () => {
  const { main, renderer, preferenceStorage, answered, published } =
    await openTypingWindow();

  typeCharacter(renderer, "typed");
  await answered();
  await main.flush();

  const { value } = lastPublished(published).record;
  expect(JSON.stringify(value)).toContain("typed");
  const text = preferenceStorage.getItem(COMPOSER_KEY);
  if (text === null) throw new Error("the copy holds no composer record");
  // Equal by value: the copy keeps its own member order where main's differs.
  expect(JSON.parse(text)).toEqual(value);
});

it("sends main an edit naming only the typed row, and none for a row set to undefined", async () => {
  const { main, renderer, edits, answered, preferenceStorage } =
    await openTypingWindow();
  await storeOtherDrafts(main, renderer, 3);
  await answered();
  await main.flush();
  const absent = { epicId: address.epicId, chatId: "absent" };
  edits.length = 0;

  renderer.composer.useComposerDraftStore.setState((state) => ({
    drafts: { ...state.drafts, [chatDraftKey(absent)]: undefined },
  }));
  typeCharacter(renderer, "typed");
  await answered();

  const fields = edits.flatMap((request) => request.edit?.fields ?? []);
  expect(fields).not.toEqual([]);
  expect([
    ...new Set(fields.map(({ path }) => path.slice(0, 2).join("/"))),
  ]).toEqual([
    `drafts/${scopedComposerDraftKey(identity.userId, chatDraftKey(address))}`,
  ]);
  expect(preferenceStorage.getItem(COMPOSER_KEY)).not.toContain("absent");
});

it("answers a composer edit with the record it published", async () => {
  const { main, renderer, answered, published, edits } =
    await openTypingWindow();

  typeCharacter(renderer, "typed");
  const replies = await answered();
  await main.flush();

  // The authored edit follows the content write; main took the first for none.
  const request = edits.at(-1);
  if (request === undefined) throw new Error("no edit was sent");
  const reply = replies.find(
    ({ requestId }) => requestId === request.requestId,
  );
  const notice = published.find(
    (change) =>
      change.kind === "record" && change.requestId === request.requestId,
  );
  if (reply === undefined || notice?.kind !== "record")
    throw new Error("the edit was neither answered nor published");
  expect(JSON.stringify(reply.record.value)).toContain("typed");
  expect(reply.record.value).toEqual(notice.record.value);
  expect(reply.record.revision).toBe(notice.record.revision);
});

/** `value` with every object's members in the opposite order. */
function reversedMembers(value: JsonValue): JsonValue {
  if (isJsonList(value)) return value.map(reversedMembers);
  if (typeof value !== "object" || value === null) return value;
  return reversedRecord(value);
}

function isJsonList(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function reversedRecord(
  value: DesktopStateRecordValue,
): DesktopStateRecordValue {
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, member]) => [key, reversedMembers(member)]),
  );
}

it("does not show the store a served record equal to its copy with members in another order, and shows one that differs", async () => {
  const { main, renderer, bridge, answered, published, preferenceStorage } =
    await openTypingWindow();
  typeCharacter(renderer, "typed");
  await answered();
  await main.flush();
  const rehydrate = vi.fn();
  preferenceStorage.subscribe(COMPOSER_KEY, rehydrate);
  const served = lastPublished(published);
  const again = (
    value: DesktopStateRecordValue,
    revision: number,
  ): DesktopStateChange => ({
    ...served,
    requestId: null,
    record: { ...served.record, value, revision },
  });
  if (served.record.value === null) throw new Error("main served no value");

  bridge.receive(
    again(reversedRecord(served.record.value), served.record.revision + 1),
  );
  expect(rehydrate).not.toHaveBeenCalled();

  bridge.receive(
    again(
      { ...served.record.value, differs: true },
      served.record.revision + 2,
    ),
  );
  expect(rehydrate).toHaveBeenCalled();
});

it("shows a sibling window the typed text and keeps every other row it holds as the same object", async () => {
  const { main, ledger, renderer: typing, answered } = await openTypingWindow();
  await storeOtherDrafts(main, typing, 3);
  typeCharacter(typing, "first");
  await answered();
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w3");
  const rows = () => sibling.composer.useComposerDraftStore.getState().drafts;
  const before = { ...rows() };
  expect(Object.keys(before)).toHaveLength(4);

  typeCharacter(typing, "second");
  await answered();
  await main.flush();

  const key = chatDraftKey(address);
  expect(JSON.stringify(rows()[key]?.content)).toContain("second");
  expect(rows()[key]).not.toBe(before[key]);
  for (const [other, row] of Object.entries(before))
    if (other !== key) expect(rows()[other]).toBe(row);
});

const CANVAS_NOTE = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-note",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "canvas note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

it("reads again a row another window changed, with this window's canvas annotations on it", async () => {
  const {
    main,
    ledger,
    renderer: editing,
    answered,
  } = await openTypingWindow();
  await storeOtherDrafts(main, editing, 2);
  typeCharacter(editing, "first");
  await answered();
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w3");
  const siblingDrafts = sibling.composer.useComposerDraftStore;
  siblingDrafts.getState().addBrowserAnnotation(address, CANVAS_NOTE);
  await main.flush();
  const key = chatDraftKey(address);

  typeCharacter(editing, "second");
  await answered();
  await main.flush();

  const row = siblingDrafts.getState().drafts[key];
  expect(JSON.stringify(row?.content)).toContain("second");
  expect(
    row?.browserAnnotations.map(({ annotationId }) => annotationId),
  ).toEqual(["canvas-note"]);
});

it("keeps the record's row order when a read mixes the rows the window holds with rows it decodes", async () => {
  const {
    main,
    ledger,
    renderer: editing,
    answered,
  } = await openTypingWindow();
  const sibling = await harness.openRenderer(main, ledger, "w3");
  const chats = ["a", "b", "c", "d"].map((chatId) => ({
    epicId: address.epicId,
    chatId,
  }));
  // The rows alternate between the windows, so the record's order is a, b, c, d.
  for (const [index, chat] of chats.entries()) {
    const window = index % 2 === 0 ? editing : sibling;
    window.composer.useComposerDraftStore
      .getState()
      .setSnapshot(chat, doc(chat.chatId), null);
    window.composer.recordComposerAuthoredEdit(chat);
    await main.flush();
  }
  const keys = chats.map(chatDraftKey);
  const rowKeys = () =>
    Object.keys(sibling.composer.useComposerDraftStore.getState().drafts);
  expect(rowKeys()).toEqual(keys);

  // Row c changes in the other window: the sibling decodes it between the
  // rows it holds.
  editing.composer.useComposerDraftStore
    .getState()
    .setSnapshot(chats[2], doc("c edited"), null);
  editing.composer.recordComposerAuthoredEdit(chats[2]);
  await answered();
  await main.flush();

  expect(
    JSON.stringify(
      sibling.composer.useComposerDraftStore.getState().drafts[keys[2]]
        ?.content,
    ),
  ).toContain("c edited");
  expect(rowKeys()).toEqual(keys);
});

/** The draft rows main's durable composer record holds, by storage key. */
async function durableDraftRows(
  main: DesktopStateTestMain,
): Promise<Record<string, unknown>> {
  const text = await readFile(
    join(main.directory, "composer-drafts-by-task.json"),
    "utf8",
  );
  const file: unknown = JSON.parse(text);
  const body = isRecord(file) ? file.body : null;
  const state = isRecord(body) ? body.state : null;
  const drafts = isRecord(state) ? state.drafts : null;
  if (!isRecord(drafts)) throw new Error("main holds no durable draft rows");
  return drafts;
}

it("moves tagged canonical rows to account-scoped keys in main's durable record, and keeps an unowned row at its released key", async () => {
  window.localStorage.clear();
  const session = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createWithSession(session);
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attachWithDraftAccount(
    main.service,
    main.directory,
    new ManualSendsClock(),
    session,
  );
  harness.retirements = ledger;
  main.setSignedIn("account-a", "a@example.test");
  // The desktop's record keeps each row as its own JSON string.
  const row = (text: string, accountId: string | null) =>
    JSON.stringify({
      content: doc(text),
      selection: null,
      lastTouchedAt: Date.now(),
      ...(accountId === null ? {} : { accountId }),
    });
  const active = chatDraftKey({ epicId: "task", chatId: "active-chat" });
  const inactive = chatDraftKey({ epicId: "task", chatId: "inactive-chat" });
  const legacy = chatDraftKey({ epicId: "task", chatId: "legacy-chat" });
  await main.service.setItem({
    requestId: "seed-tagged-canonical-rows",
    id: { key: COMPOSER_KEY, accountId: null },
    value: {
      version: 1,
      state: {
        drafts: {
          [active]: row("active words", "account-a"),
          [inactive]: row("inactive words", "account-b"),
          [legacy]: row("legacy words", null),
        },
        pendingSubmittedDraftDeletes: {},
      },
    },
  });
  await main.flush();

  const { renderer, edits, answered } = await openWindowWithReplies(
    main,
    ledger,
    "w2",
  );
  await answered();
  await main.flush();

  expect(
    edits.filter(
      ({ edit }) => edit?.operation?.kind === "composer-drafts-scope",
    ),
  ).toHaveLength(1);
  const durable = await durableDraftRows(main);
  expect(Object.keys(durable).sort()).toEqual(
    [
      "acct:account-a:task:active-chat",
      "acct:account-b:task:inactive-chat",
      "task:legacy-chat",
    ].sort(),
  );
  // What a rolled-back build reads: only the unowned row has an address.
  expect(
    Object.keys(durable).filter((key) => chatDraftAddressFromKey(key)),
  ).toEqual(["task:legacy-chat"]);
  expect(chatDraftAddressFromKey("task:legacy-chat")).toEqual({
    epicId: "task",
    chatId: "legacy-chat",
  });
  expect(JSON.stringify(durable["acct:account-a:task:active-chat"])).toContain(
    "active words",
  );
  expect(
    JSON.stringify(durable["acct:account-b:task:inactive-chat"]),
  ).toContain("inactive words");
  expect(JSON.stringify(durable["task:legacy-chat"])).toContain("legacy words");
  expect(
    Object.keys(
      renderer.composer.useComposerDraftStore.getState().drafts,
    ).sort(),
  ).toEqual([active, legacy].sort());
});
