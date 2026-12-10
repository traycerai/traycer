import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { expect, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import type * as DraftStorage from "@/lib/bots/bot-box-draft-storage";
import type {
  StoredBoxDraft,
  StoredBoxDrafts,
} from "@/lib/bots/bot-box-draft-storage";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { BOT_TOKEN_CONTEXT_TYPE } from "@/lib/composer/tiptap-json-content";
import type {
  BotThreadBoxDraft,
  useBotDraftsStore,
} from "@/stores/bots/bot-drafts-store";
import { botBoxDraftsKey } from "@/lib/persist";

/**
 * What the suites of the bot boxes' kept drafts share (Tracy Bots T158): an
 * app that really starts - fresh modules over the same `localStorage` and
 * IndexedDB, as a restart leaves them - with the real drafts store, the
 * stored value as written, and documents with a mention and an inline image.
 * Nothing here imports the storage or the store statically: each start loads
 * its own.
 */

/** The account these runs sign in as, whose drafts they store and read. */
export const TEST_USER_ID = "user-test";
/** Hand-written: the key the boxes' drafts of {@link TEST_USER_ID} are stored under. */
export const BOX_DRAFTS_KEY = "traycer-gui-app:bot-box-drafts:user-test";
/** Hand-written: the key the boxes' drafts were stored under before they belonged to an account. */
export const LEGACY_BOX_DRAFTS_KEY = "traycer-gui-app:bot-box-drafts";
export const OWNER_LABEL = "Message Tracy";
export const CHANNEL = "conversation-channel";
export const THREAD = "post-1";
export const BOT_ID = "bot_01ARZ3NDEKTSV4RRFFQ69G5FAV";
export const IMAGE_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** One run of the app: the modules it loaded, and how it ends. */
export interface App {
  readonly storage: typeof DraftStorage;
  readonly drafts: typeof useBotDraftsStore;
  /** The image hashes the image store's sweeps must keep, as this run reads them. */
  readonly imageRoots: () => ReadonlySet<string>;
  /** The window goes away: this run writes nothing more. */
  readonly close: () => void;
}

let running: App | null = null;

export function stopRunningApp(): void {
  running?.close();
  running = null;
}

/**
 * The app starts over what is stored, with modules of its own; the previous
 * run, if any, has ended, and the account {@link TEST_USER_ID} is signed in.
 * Returns once the modules are loaded: the stored drafts may still be being
 * read (`hydrated`).
 */
export async function startApp(): Promise<App> {
  const app = await startSignedOutApp();
  readAsTestAccount(app);
  return app;
}

/**
 * The app starts over what is stored, as {@link startApp} does, with nobody
 * signed in: the store reads nothing until an account signs in.
 */
export async function startSignedOutApp(): Promise<App> {
  stopRunningApp();
  const app = await loadApp();
  running = app;
  return app;
}

/** What a box keeps of its draft through a retirement: the draft itself, or an empty box. */
function keptOrEmptyBox(kept: BotThreadBoxDraft | null): BotThreadBoxDraft {
  return kept ?? { text: "", content: null, seedId: 0, replyTo: null };
}

/** The first step of signing in (`BotDraftsPersistLifecycleBridge`): `userId` takes the store, which holds none of its drafts until they are read. */
export function retireDraftsStoreAs(app: App, userId: string): void {
  app.drafts.getState().retire(keptOrEmptyBox, { userId });
}

/** The second step: the store points at `userId`'s key and starts reading it. */
export function readDraftsStoreAs(app: App, userId: string): void {
  app.drafts.persist.setOptions({ name: botBoxDraftsKey(userId) });
  void app.drafts.persist.rehydrate();
}

/** Signing in as `userId`, both steps. */
export function signInDraftsStoreAs(app: App, userId: string): void {
  retireDraftsStoreAs(app, userId);
  readDraftsStoreAs(app, userId);
}

/** What signing in as {@link TEST_USER_ID} does to the store: points it at the account's key and starts reading. */
function readAsTestAccount(app: App): void {
  readDraftsStoreAs(app, TEST_USER_ID);
}

/**
 * A second window of the app, started beside the running one over the same
 * storage, with modules of its own; the caller closes it. Returns once the
 * modules are loaded, as {@link startApp} does.
 */
export async function startWindowBeside(): Promise<App> {
  const app = await loadApp();
  readAsTestAccount(app);
  return app;
}

async function loadApp(): Promise<App> {
  vi.resetModules();
  const storage = await import("@/lib/bots/bot-box-draft-storage");
  const { useBotDraftsStore: drafts } =
    await import("@/stores/bots/bot-drafts-store");
  const budget = await import("@/lib/composer/landing-image-budget");
  return {
    storage,
    drafts,
    imageRoots: budget.landingLiveImageRootHashes,
    close: storage.stopBotBoxDraftWrites,
  };
}

/** The app's drafts store has read and merged what was stored. */
export async function hydrated(app: App): Promise<App> {
  if (app.drafts.persist.hasHydrated()) return app;
  await new Promise<void>((resolve) => {
    const stop = app.drafts.persist.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
  return app;
}

/** Runs `action` and resolves once the next read of an account's drafts has finished: the listener is registered before the action, so a read that finishes inside it is not missed. */
export async function hydrationAfter(
  app: App,
  action: () => void,
): Promise<void> {
  const finished = new Promise<void>((resolve) => {
    const stop = app.drafts.persist.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
  action();
  await finished;
}

/** The first start of the app on a device holding nothing. */
export async function startFresh(): Promise<App> {
  stopRunningApp();
  localStorage.clear();
  installFreshIndexedDb();
  return hydrated(await startApp());
}

/** The app is started again over what is stored, and has read it. */
export async function restart(): Promise<App> {
  return hydrated(await startApp());
}

/** The bytes of `IMAGE_B64` stored in the image store as a draft's write leaves them; their hash. */
export async function storeImageBytes(): Promise<string> {
  const { startImageWrite } =
    await import("@/lib/composer/landing-image-store");
  const { base64ToBytes } = await import("@/lib/composer/image-base64");
  const bytes = base64ToBytes(IMAGE_B64);
  if (bytes === null) throw new Error("the fixture image decodes");
  return putAndEnd(startImageWrite(), bytes);
}

/** A paragraph of `text`, then `extras`. */
export function boxDoc(
  text: string,
  extras: ReadonlyArray<JsonContent>,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }, ...extras],
      },
    ],
  };
}

export const MENTION: JsonContent = {
  type: "mention",
  attrs: {
    contextType: BOT_TOKEN_CONTEXT_TYPE,
    id: "<@user-1>",
    label: "Ada",
  },
};

/** An image carrying its bytes, as the box holds it. */
export const INLINE_IMAGE: JsonContent = {
  type: "imageAttachment",
  attrs: {
    id: "image-1",
    fileName: "shot.png",
    mimeType: "image/png",
    b64content: IMAGE_B64,
  },
};

/**
 * An image named by its hash, as the drafts are stored by this window: one
 * with no desktop window id keeps its images under `"default"`.
 */
export function hashedImage(hash: string): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id: "image-1",
      fileName: "shot.png",
      mimeType: "image/png",
      hash,
      partition: "default",
    },
  };
}

/**
 * A draft as a run of the app leaves it: a run from before replies (Tracy
 * Bots T166) leaves none of the `replyTo` key.
 */
type DraftAsLeft = StoredBoxDraft | Omit<StoredBoxDraft, "replyTo">;

/** Writes `drafts` where a run of the app - this window's or another's - leaves them. */
export function storeDraftsAsLeft(
  drafts: Readonly<Record<string, Readonly<Record<string, DraftAsLeft>>>>,
): void {
  localStorage.setItem(
    BOX_DRAFTS_KEY,
    JSON.stringify({ state: { threadBoxes: drafts }, version: 1 }),
  );
}

/** The drafts as `localStorage` holds them; `null` while nothing was written. */
export function storedDrafts(app: App): StoredBoxDrafts | null {
  const raw = localStorage.getItem(BOX_DRAFTS_KEY);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isRecord(parsed.state)) return null;
  return app.storage.storedBoxDraftsOf(parsed.state.threadBoxes);
}

/** The app starts over what is stored; the read of it has not answered yet. */
async function startWhileStoredDraftsAreRead(): Promise<App> {
  const reading = await startApp();
  expect(reading.drafts.persist.hasHydrated()).toBe(false);
  return reading;
}

/** The app starts over a stored draft whose image the read has to fetch, and has not answered yet. */
export async function startReadingStoredDraft(text: string): Promise<App> {
  const hash = await storeImageBytes();
  storeDraftsAsLeft({
    [BOT_ID]: {
      channel: { text, content: boxDoc(text, [hashedImage(hash)]), seedId: 1 },
    },
  });
  return startWhileStoredDraftsAreRead();
}

/**
 * The app starts over a stored draft of `text` holding an image another
 * window stored, which this window's image store cannot read back; the read
 * leaves the image out of the box and keeps it in storage, and has not
 * answered yet.
 */
export async function startReadingAnotherWindowsDraft(
  text: string,
): Promise<App> {
  const image = hashedImage("a".repeat(64));
  storeDraftsAsLeft({
    [BOT_ID]: {
      channel: {
        text,
        content: boxDoc(text, [
          { ...image, attrs: { ...image.attrs, partition: "window-a" } },
        ]),
        seedId: 1,
      },
    },
  });
  return startWhileStoredDraftsAreRead();
}

/**
 * Lets typing pause past the debounce, and waits until `landed` holds of what
 * is stored. Needs `vi.useFakeTimers({ toFake: ["setTimeout",
 * "clearTimeout"] })`: the write waits on the debounce, and the fake
 * IndexedDB runs on the real clock.
 */
export async function waitForStore(
  app: App,
  landed: (drafts: StoredBoxDrafts | null) => boolean,
): Promise<void> {
  await vi.advanceTimersByTimeAsync(
    app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
  );
  await vi.waitFor(() => {
    if (!landed(storedDrafts(app)))
      throw new Error("the drafts are not stored");
  });
}

/** Lets typing pause well past the debounce: whatever was going to land has. */
export async function pastTheDebounce(app: App): Promise<void> {
  await vi.advanceTimersByTimeAsync(
    app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS * 3,
  );
}

/**
 * Lets queued tasks and promises run, the clock untouched, until `condition`
 * holds. What it waits on can depend on the machine (a digest settles on a
 * thread pool, not on a turn of the event loop), so it counts no turns. The
 * wait has no bound of its own: when the case's timeout expires the case
 * fails, but the loop is not cancelled, and runs until its condition holds or
 * the file's environment is reset, which clears its pending immediates.
 */
export async function untilClockless(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Makes the real `localStorage.getItem` throw for `key` its first `reads` times, as a browser's does when storage cannot be read; every other read goes through. */
function failReadsOf(key: string, reads: number): () => void {
  const read = Storage.prototype.getItem.bind(localStorage);
  let failed = 0;
  const spy = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation((asked: string) => {
      if (asked === key && failed < reads) {
        failed += 1;
        throw new Error("storage cannot be read");
      }
      return read(asked);
    });
  const restore = (): void => spy.mockRestore();
  onTestFinished(restore);
  return restore;
}

/** The first read of `key` fails; the rest go through. */
export function failFirstReadOf(key: string): void {
  failReadsOf(key, 1);
}

/** Every read of `key` fails until the returned function restores storage. */
export function failEveryReadOf(key: string): () => void {
  return failReadsOf(key, Number.POSITIVE_INFINITY);
}

/** Storage cannot list its keys until the returned function restores it. */
export function failStorageKeys(): () => void {
  const spy = vi.spyOn(Storage.prototype, "key").mockImplementation(() => {
    throw new Error("storage cannot list its keys");
  });
  const restore = (): void => spy.mockRestore();
  onTestFinished(restore);
  return restore;
}
