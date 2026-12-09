import {
  holds,
  setupBotDraftPersistence,
} from "./bot-drafts-store-persist.fixture";

/**
 * The bot boxes' drafts kept on this device (Tracy Bots T158), through the
 * REAL drafts store over the real `localStorage` and a fake IndexedDB for the
 * image bytes. Every start of the app loads its modules afresh over what the
 * last run left, as a restart does: what is written after typing pauses, what
 * a start reads back, what a box does while the stored drafts are read, what
 * a window leaves for the others, and what closing Tracy, forgetting a bot
 * and a wipe do to it.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  deleteAndAwaitInvalidation,
  deleteDatabaseOutcome,
  openHoldingConnection,
  rawGet,
  stubDigestsOf,
} from "@/lib/composer/__tests__/fake-idb";
import { botBoxDraftsKey } from "@/lib/persist";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import type * as LandingImageStore from "@/lib/composer/landing-image-store";
import {
  BOT_ID,
  BOX_DRAFTS_KEY,
  IMAGE_B64,
  INLINE_IMAGE,
  boxDoc,
  hashedImage,
  hydrated,
  pastTheDebounce,
  restart,
  startApp,
  startReadingStoredDraft,
  storeDraftsAsLeft,
  storeImageBytes,
  storedDrafts,
  waitForStore,
  untilClockless,
  type App,
} from "@/stores/bots/__tests__/bot-box-draft-persist-support";

let app: App;
setupBotDraftPersistence((started) => {
  app = started;
});

describe("a box changed while the stored drafts are read", () => {
  it("writes what was typed over what was stored as typing pauses, while the stored draft's image is still being read, and the stored draft does not come back when the read ends", async () => {
    const reading = await startReadingStoredDraft("old");

    reading.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "new",
      content: null,
      held: [],
    });
    await waitForStore(
      reading,
      (stored) => stored?.[BOT_ID]?.channel?.text === "new",
    );
    expect(reading.drafts.persist.hasHydrated()).toBe(false);

    await hydrated(reading);

    expect(reading.drafts.getState().threadBoxes[BOT_ID]?.channel?.text).toBe(
      "new",
    );
    const document = storedDrafts(reading);
    expect(Object.keys(document ?? {})).toEqual([BOT_ID]);
    expect(Object.keys(document?.[BOT_ID] ?? {})).toEqual(["channel"]);
    expect(document?.[BOT_ID]?.channel?.text).toBe("new");
    const raw = localStorage.getItem(BOX_DRAFTS_KEY) ?? "";
    expect(raw).not.toContain('"hash"');
    expect(raw).not.toContain("b64content");
    app = reading;
  });

  it("keeps a box cleared during the read cleared, in memory and in storage", async () => {
    const reading = await startReadingStoredDraft("old");
    reading.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "mid",
      content: null,
      held: [],
    });
    reading.drafts
      .getState()
      .typeThreadBox(BOT_ID, "channel", { text: "", content: null, held: [] });

    await hydrated(reading);

    expect(reading.drafts.getState().threadBoxes[BOT_ID]).toBeUndefined();
    await waitForStore(
      reading,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );
    app = reading;
  });

  it("keeps a bot forgotten during the read gone, in memory and in storage", async () => {
    const reading = await startReadingStoredDraft("old");
    reading.drafts.getState().forgetBot(BOT_ID);

    await hydrated(reading);

    expect(reading.drafts.getState().threadBoxes[BOT_ID]).toBeUndefined();
    await waitForStore(
      reading,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );
    app = reading;
  });

  it("writes nothing from a read that a wipe overtook", async () => {
    const reading = await startReadingStoredDraft("old");
    reading.storage.stopBotBoxDraftWrites();
    localStorage.removeItem(BOX_DRAFTS_KEY);

    await hydrated(reading);
    reading.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "after",
      content: null,
      held: [],
    });
    window.dispatchEvent(new Event("pagehide"));
    await pastTheDebounce(reading);

    expect(reading.drafts.getState().threadBoxes[BOT_ID]?.channel?.text).toBe(
      "after",
    );
    expect(localStorage.getItem(BOX_DRAFTS_KEY)).toBeNull();
    app = reading;
  });
});

describe("what a window leaves stored", () => {
  it("keeps the images a start restored in a page-hide write made before any image is stored again", async () => {
    const hash = await storeImageBytes();
    storeDraftsAsLeft({
      [BOT_ID]: {
        channel: {
          text: "",
          content: boxDoc("", [hashedImage(hash)]),
          seedId: 1,
        },
      },
    });
    app = await restart();

    app.drafts.getState().typeThreadBox(BOT_ID, "other", {
      text: "elsewhere",
      content: null,
      held: [],
    });
    window.dispatchEvent(new Event("pagehide"));

    expect(JSON.stringify(storedDrafts(app)?.[BOT_ID]?.channel)).toContain(
      hash,
    );
    expect(storedDrafts(app)?.[BOT_ID]?.other?.text).toBe("elsewhere");
  });

  it("leaves another window's drafts alone when this one changed nothing in the boxes", async () => {
    storeDraftsAsLeft({
      [BOT_ID]: {
        channel: { text: "from the sibling", content: null, seedId: 1 },
      },
    });

    app.drafts
      .getState()
      .typeThreadBox(BOT_ID, "empty", { text: "", content: null, held: [] });
    app.drafts.getState().setAnswer(BOT_ID, "question-1", {
      chosen: ["a"],
      typed: "",
      sent: null,
      unsureSince: null,
      heldForSettlement: null,
    });
    app.drafts.getState().closeBot(BOT_ID);
    app.drafts.getState().forgetBot("a-bot-holding-nothing");
    window.dispatchEvent(new Event("pagehide"));
    await pastTheDebounce(app);

    expect(storedDrafts(app)?.[BOT_ID]?.channel?.text).toBe("from the sibling");
  });
});

describe("the image hashes the stored drafts keep alive", () => {
  const HASH = "a".repeat(64);

  it("are read from storage as it stands, whichever window wrote them", () => {
    expect(app.imageRoots().has(HASH)).toBe(false);

    storeDraftsAsLeft({
      [BOT_ID]: {
        channel: {
          text: "",
          content: boxDoc("", [hashedImage(HASH)]),
          seedId: 1,
        },
      },
    });
    expect(app.imageRoots().has(HASH)).toBe(true);

    localStorage.removeItem(BOX_DRAFTS_KEY);
    expect(app.imageRoots().has(HASH)).toBe(false);
  });

  it("cannot be named, and the read throws as unreadable with no partial set, when one account's stored drafts cannot be read", async () => {
    const hashOfA = "a".repeat(64);
    const hashOfB = "b".repeat(64);
    const keyOfA = botBoxDraftsKey("user-a");
    const storedWith = (hash: string): string =>
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT_ID]: {
              channel: {
                text: "",
                content: boxDoc("", [hashedImage(hash)]),
                seedId: 1,
              },
            },
          },
        },
        version: 1,
      });
    localStorage.setItem(keyOfA, storedWith(hashOfA));
    localStorage.setItem(botBoxDraftsKey("user-b"), storedWith(hashOfB));
    const read = Storage.prototype.getItem.bind(localStorage);
    const reads = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation((asked: string) => {
        if (asked === keyOfA) throw new Error("storage cannot be read");
        return read(asked);
      });
    onTestFinished(() => reads.mockRestore());

    const { LandingImageRootsUnreadableError } =
      await import("@/lib/composer/landing-image-budget");

    expect(() => app.imageRoots()).toThrow(LandingImageRootsUnreadableError);
  });

  it("include the ones this window's boxes hold, after storage drops them", async () => {
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );
    const hash = /"hash":"([0-9a-f]{64})"/.exec(
      localStorage.getItem(BOX_DRAFTS_KEY) ?? "",
    )?.[1];
    expect(hash).toBeDefined();

    localStorage.removeItem(BOX_DRAFTS_KEY);

    expect(app.imageRoots().has(hash ?? "")).toBe(true);
  });

  it("leave out the image of a box cleared and written at once by a page hide", async () => {
    const hash = await storeImageBytes();
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(app, (stored) =>
      JSON.stringify(stored?.[BOT_ID]?.channel).includes(hash),
    );
    expect(app.imageRoots().has(hash)).toBe(true);

    app.drafts
      .getState()
      .typeThreadBox(BOT_ID, "channel", { text: "", content: null, held: [] });
    window.dispatchEvent(new Event("pagehide"));

    expect(storedDrafts(app)?.[BOT_ID]).toBeUndefined();
    expect(app.imageRoots().has(hash)).toBe(false);
  });
});

describe("a write a newer one overtakes while it stores an image", () => {
  const IMAGE_STORE = "@/lib/composer/landing-image-store";

  /** A second image, told apart from the PNG by its first byte. */
  const GIF_IMAGE: JsonContent = {
    type: "imageAttachment",
    attrs: {
      id: "image-2",
      fileName: "dot.gif",
      mimeType: "image/gif",
      b64content: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    },
  };
  const isGif = (bytes: ImageBytes): boolean => bytes[0] === 0x47;
  const everyImage = (): boolean => true;

  interface HeldPuts {
    readonly app: App;
    /** Resolves once a write has asked for a held image's bytes to be stored. */
    readonly entered: Promise<void>;
    /** Lets the held puts store their bytes; resolves once the writes that wait on them are done. */
    readonly release: () => Promise<void>;
  }

  /** The app restarted with the puts of the images `holds` picks held until `release`. */
  async function restartWithImagePutsHeld(
    holds: (bytes: ImageBytes) => boolean,
  ): Promise<HeldPuts> {
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let enter = (): void => {};
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const puts: Array<Promise<string>> = [];
    vi.doMock(IMAGE_STORE, async (importOriginal) => {
      const real = await importOriginal<typeof LandingImageStore>();
      return {
        ...real,
        startImageWrites: () => {
          const writes = real.startImageWrites();
          return {
            open: () => {
              const write = writes.open();
              return {
                put: (bytes: ImageBytes): Promise<string> => {
                  if (!holds(bytes)) return write.put(bytes);
                  const put = gate.then(() => write.put(bytes));
                  puts.push(put);
                  enter();
                  return put;
                },
                end: () => {
                  write.end();
                },
              };
            },
          };
        },
      };
    });
    onTestFinished(() => {
      vi.doUnmock(IMAGE_STORE);
    });
    return {
      app: await restart(),
      entered,
      release: async () => {
        open();
        await Promise.all(puts);
        // A write does nothing but microtasks after its puts: an async advance of the fake clock flushes them.
        await vi.advanceTimersByTimeAsync(0);
      },
    };
  }

  /** The channel's draft of `text` and an image is being written, its image put held. */
  async function storingTypedImage(
    held: HeldPuts,
    text: string,
  ): Promise<void> {
    held.app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: text,
      content: boxDoc(text, [INLINE_IMAGE]),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      held.app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await held.entered;
  }

  it("keeps none of its images alive once a cleared box overtook it", async () => {
    const hash = await storeImageBytes();
    const held = await restartWithImagePutsHeld(everyImage);
    app = held.app;
    await storingTypedImage(held, "pic");

    app.drafts
      .getState()
      .typeThreadBox(BOT_ID, "channel", { text: "", content: null, held: [] });
    await waitForStore(
      app,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );
    await held.release();

    expect(app.imageRoots().has(hash)).toBe(false);
  });

  it.each(["pic", ""])(
    "writes the image a page hide left out once its write stores it, though nothing else changed (text %j)",
    async (text) => {
      const held = await restartWithImagePutsHeld(everyImage);
      app = held.app;
      await storingTypedImage(held, text);

      window.dispatchEvent(new Event("pagehide"));
      expect(
        JSON.stringify(storedDrafts(app)?.[BOT_ID]?.channel ?? null),
      ).not.toContain("imageAttachment");
      await held.release();

      expect(JSON.stringify(storedDrafts(app)?.[BOT_ID]?.channel)).toContain(
        '"hash"',
      );
    },
  );

  it("is not written by a second page hide over the newer draft the first one wrote", async () => {
    const held = await restartWithImagePutsHeld(everyImage);
    app = held.app;
    await storingTypedImage(held, "pic");

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "newer",
      content: null,
      held: [],
    });
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));

    expect(storedDrafts(app)?.[BOT_ID]?.channel?.text).toBe("newer");
    await held.release();
    expect(storedDrafts(app)?.[BOT_ID]?.channel?.text).toBe("newer");
  });

  it("hands an image it had stored to the page hide that overtook it, and on to the next one", async () => {
    const pngHash = await storeImageBytes();
    const held = await restartWithImagePutsHeld(isGif);
    app = held.app;
    const content = boxDoc("two", [INLINE_IMAGE, GIF_IMAGE]);
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "two",
      content: content,
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await held.entered;
    await vi.waitFor(() => {
      expect(app.imageRoots().has(pngHash)).toBe(true);
    });

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "two more",
      content: content,
      held: [],
    });
    window.dispatchEvent(new Event("pagehide"));
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "two again",
      content: content,
      held: [],
    });
    window.dispatchEvent(new Event("pagehide"));

    const stored = storedDrafts(app)?.[BOT_ID]?.channel;
    expect(stored?.text).toBe("two again");
    expect(JSON.stringify(stored?.content)).toContain(pngHash);
    await held.release();
  });
});

describe("closing Tracy and forgetting a bot", () => {
  async function openWithDraft(): Promise<
    typeof import("@/stores/bots/tracy-surface-store").useTracySurfaceStore
  > {
    const { useTracySurfaceStore } =
      await import("@/stores/bots/tracy-surface-store");
    useTracySurfaceStore.setState({
      open: true,
      hostId: "host-1",
      botId: BOT_ID,
      visitedBotIds: [BOT_ID],
    });
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "unsent",
      content: null,
      held: [],
    });
    app.drafts.getState().setAnswer(BOT_ID, "question-1", {
      chosen: ["a"],
      typed: "",
      sent: null,
      unsureSince: null,
      heldForSettlement: null,
    });
    return useTracySurfaceStore;
  }

  it("keeps a visited bot's box draft, in memory and on the device, and drops its card answers", async () => {
    const surface = await openWithDraft();

    surface.getState().closeSurface();

    expect(app.drafts.getState().threadBoxes[BOT_ID]?.channel?.text).toBe(
      "unsent",
    );
    expect(app.drafts.getState().answers[BOT_ID]).toBeUndefined();
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );
  });

  it("drops everything of a bot that is gone, its box drafts from the device too", async () => {
    const surface = await openWithDraft();
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );

    surface.getState().forgetBot(BOT_ID, 1);

    expect(app.drafts.getState().threadBoxes[BOT_ID]).toBeUndefined();
    expect(app.drafts.getState().answers[BOT_ID]).toBeUndefined();
    await waitForStore(app, (stored) => stored?.[BOT_ID] === undefined);
  });
});

describe("a window that is going away or being wiped", () => {
  it("writes a draft still waiting out the pause at once when the page is hidden, without an image not yet stored", () => {
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "unsent",
      content: boxDoc("unsent", [INLINE_IMAGE]),
      held: [],
    });
    expect(storedDrafts(app)).toBeNull();

    window.dispatchEvent(new Event("pagehide"));

    const stored = storedDrafts(app)?.[BOT_ID]?.channel;
    expect(stored?.text).toBe("unsent");
    expect(JSON.stringify(stored?.content)).not.toContain("imageAttachment");
  });

  it("writes a draft storage refused once the page is hidden", async () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      });
    onTestFinished(() => {
      setItem.mockRestore();
    });
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "unsent",
      content: null,
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await vi.waitFor(() => {
      expect(setItem).toHaveBeenCalled();
    });
    expect(storedDrafts(app)).toBeNull();

    window.dispatchEvent(new Event("pagehide"));

    expect(storedDrafts(app)?.[BOT_ID]?.channel?.text).toBe("unsent");
  });

  it("keeps a write that has not landed from landing once the stored drafts are being wiped", async () => {
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "unsent",
      content: null,
      held: [],
    });

    app.storage.stopBotBoxDraftWrites();
    await pastTheDebounce(app);
    window.dispatchEvent(new Event("pagehide"));

    expect(storedDrafts(app)).toBeNull();
  });
});

describe("a wipe of the image database under a running window", () => {
  const IMAGES_DB = "traycer-gui-app:default:landing-images";

  afterEach(() => {
    holds.afterByteWrite = null;
    holds.byteWritten = (): void => undefined;
  });

  function storedHash(): string {
    return (
      /"hash":"([0-9a-f]{64})"/.exec(
        localStorage.getItem(BOX_DRAFTS_KEY) ?? "",
      )?.[1] ?? ""
    );
  }

  it("stores a draft's image again when the person types in the box after another window deleted the image database", async () => {
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );
    const hash = storedHash();
    expect(hash).not.toBe("");

    // Before anything that could wait on the deletion.
    expect(await deleteDatabaseOutcome(IMAGES_DB)).toBe("deleted");

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic more",
      content: boxDoc("pic more", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic more",
    );
    expect(localStorage.getItem(BOX_DRAFTS_KEY) ?? "").toContain(hash);
    expect(await rawGet(IMAGES_DB, "bytes", hash)).toBeDefined();
  });

  it("writes a draft again, and stores its image again, when the image database was deleted while the write was storing that image", async () => {
    let release = (): void => undefined;
    holds.afterByteWrite = new Promise<void>((resolve) => {
      release = resolve;
    });
    const byteWritten = new Promise<void>((resolve) => {
      holds.byteWritten = resolve;
    });
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await byteWritten;

    expect(await deleteDatabaseOutcome(IMAGES_DB)).toBe("deleted");
    holds.afterByteWrite = null;
    release();

    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic",
    );
    expect(await rawGet(IMAGES_DB, "bytes", storedHash())).toBeDefined();
  });

  it("holds the hash a rescheduled write stores again after the overtaken run ended its own write", async () => {
    const IMAGE_STORE = "@/lib/composer/landing-image-store";
    // Each put answers once its gate opens, after the real put has run: the
    // first for the run the deletion overtakes, the second for the run it
    // reschedules.
    const opens: Array<() => void> = [];
    const gates = [0, 1].map(
      () =>
        new Promise<void>((resolve) => {
          opens.push(resolve);
        }),
    );
    let puts = 0;
    let stored = (): void => undefined;
    const rescheduledStored = new Promise<void>((resolve) => {
      stored = resolve;
    });
    let overtakenEnded = (): void => undefined;
    const ended = new Promise<void>((resolve) => {
      overtakenEnded = resolve;
    });
    vi.doMock(IMAGE_STORE, async (importOriginal) => {
      const real = await importOriginal<typeof LandingImageStore>();
      return {
        ...real,
        startImageWrites: () => {
          const writes = real.startImageWrites();
          return {
            open: () => {
              const write = writes.open();
              return {
                put: async (bytes: ImageBytes): Promise<string> => {
                  const at = puts;
                  puts += 1;
                  const hash = await write.put(bytes);
                  if (at === 1) stored();
                  await gates[at];
                  return hash;
                },
                end: () => {
                  write.end();
                  overtakenEnded();
                },
              };
            },
          };
        },
      };
    });
    onTestFinished(() => {
      vi.doUnmock(IMAGE_STORE);
    });
    app = await restart();
    const images = await import("@/lib/composer/landing-image-store");
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    expect(await deleteDatabaseOutcome(IMAGES_DB)).toBe("deleted");

    // The overtaken write settles and ends its write first.
    opens[0]();
    await ended;
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await rescheduledStored;

    const held = images.writeHeldHashKeys();
    expect(held).toHaveLength(1);

    opens[1]();
    await waitForStore(
      app,
      (document) => document?.[BOT_ID]?.channel?.text === "pic",
    );
    expect(held).toEqual([storedHash()]);
    expect(images.writeHeldHashKeys()).toEqual([]);
  });

  it("stores a draft's image again, and keeps it on reload, when the image database was deleted while the stored draft's image was being read back", async () => {
    const hash = await storeImageBytes();
    storeDraftsAsLeft({
      [BOT_ID]: {
        channel: {
          text: "pic",
          content: boxDoc("pic", [hashedImage(hash)]),
          seedId: 1,
        },
      },
    });
    const connection = await openHoldingConnection(IMAGES_DB, "bytes");
    const held = connection.hold(hash);
    onTestFinished(() => held.release());
    await held.started;
    // The start reads the image back from the disk-only bytes, queued behind the held transaction.
    app = await startApp();
    const images = await import("@/lib/composer/landing-image-store");

    const deletion = deleteAndAwaitInvalidation(
      IMAGES_DB,
      images.onLandingImagesDeleted,
    );
    await deletion.invalidated;
    expect(images.hasLandingImageBytes(hash)).toBe(false);
    held.release();
    await hydrated(app);
    await deletion.removed;

    expect(images.hasLandingImageBytes(hash)).toBe(false);
    expect(
      JSON.stringify(app.drafts.getState().threadBoxes[BOT_ID]?.channel),
    ).toContain(IMAGE_B64);
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic more",
      content: boxDoc("pic more", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic more",
    );
    expect(storedHash()).toBe(hash);
    expect(await rawGet(IMAGES_DB, "bytes", hash)).toBeDefined();

    app = await restart();

    expect(
      JSON.stringify(app.drafts.getState().threadBoxes[BOT_ID]?.channel),
    ).toContain(IMAGE_B64);
  });

  it("keeps a draft's image through a deletion that overtakes the put storing it, which the writer's retry joins", async () => {
    const hash = await storeImageBytes();
    // A start of its own, so the image is on disk alone and the put's read finds it there.
    app = await restart();
    const { base64ToBytes } = await import("@/lib/composer/image-base64");
    const bytes = base64ToBytes(IMAGE_B64);
    if (bytes === null) throw new Error("the fixture image decodes");
    // The retry reaches the put in microtasks, so it joins the first put's
    // flight, which the held transaction keeps running, whatever the machine.
    await stubDigestsOf([bytes]);
    const images = await import("@/lib/composer/landing-image-store");
    const connection = await openHoldingConnection(IMAGES_DB, "bytes");
    const held = connection.hold(hash);
    onTestFinished(() => held.release());
    await held.started;
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await vi.waitFor(() =>
      expect(images.sessionImageBytes(hash)).not.toBeNull(),
    );

    const deletion = deleteAndAwaitInvalidation(
      IMAGES_DB,
      images.onLandingImagesDeleted,
    );
    await deletion.invalidated;
    // The writer's own retry of the write the deletion overtook.
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    held.release();
    await deletion.removed;

    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic",
    );
    expect(storedHash()).toBe(hash);
    // The session answers for the bytes until it lets go.
    images.releaseSession(hash);
    expect(await rawGet(IMAGES_DB, "bytes", hash)).toBeDefined();

    app = await restart();

    expect(
      JSON.stringify(app.drafts.getState().threadBoxes[BOT_ID]?.channel),
    ).toContain(IMAGE_B64);
  });
});

describe("a page hide that left an image out of a draft, and the page stays", () => {
  const IMAGE_STORE = "@/lib/composer/landing-image-store";
  const IMAGES_DB = "traycer-gui-app:default:landing-images";

  /** Lets the held put write its bytes and end. */
  let releaseHeldPut = (): void => undefined;

  beforeEach(() => {
    holds.byteWrites = 0;
  });

  afterEach(() => {
    releaseHeldPut();
    holds.beforeByteWrite = null;
    holds.byteWriteAsked = (): void => undefined;
    holds.byteWrites = 0;
  });

  interface CountedPuts {
    readonly app: App;
    /** How many puts of an image have been asked for. */
    readonly asked: () => number;
    /** How many digests had settled as each put was asked for, in order. */
    readonly settledAtEntry: () => ReadonlyArray<number>;
    /** How many puts of an image have ended. */
    readonly ended: () => number;
  }

  /** The app restarted with every put of an image counted when it is asked for and when it ends; the puts themselves are the real ones. */
  async function restartCountingPuts(
    settledDigests: () => number,
  ): Promise<CountedPuts> {
    const settledAtEntry: number[] = [];
    let ended = 0;
    vi.doMock(IMAGE_STORE, async (importOriginal) => {
      const real = await importOriginal<typeof LandingImageStore>();
      return {
        ...real,
        startImageWrites: () => {
          const writes = real.startImageWrites();
          return {
            open: () => {
              const write = writes.open();
              return {
                put: (bytes: ImageBytes): Promise<string> => {
                  settledAtEntry.push(settledDigests());
                  return write.put(bytes).finally(() => {
                    ended += 1;
                  });
                },
                end: () => {
                  write.end();
                },
              };
            },
          };
        },
      };
    });
    onTestFinished(() => {
      vi.doUnmock(IMAGE_STORE);
    });
    return {
      app: await restart(),
      asked: () => settledAtEntry.length,
      settledAtEntry: () => settledAtEntry,
      ended: () => ended,
    };
  }

  /**
   * Counts the digests that have settled. Each put takes one inside
   * `LandingImageWrite.put` before it can look for a put of the same image in flight.
   */
  function countSettledDigests(): () => number {
    const real = crypto.subtle.digest.bind(crypto.subtle);
    let settled = 0;
    const spy = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementation(async (algorithm, data) => {
        const digest = await real(algorithm, data);
        settled += 1;
        return digest;
      });
    onTestFinished(() => spy.mockRestore());
    return () => settled;
  }

  function typeImage(target: App, text: string): void {
    target.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text,
      content: boxDoc(text, [INLINE_IMAGE]),
      held: [],
    });
  }

  function storedChannel(target: App): string {
    return JSON.stringify(storedDrafts(target)?.[BOT_ID]?.channel ?? null);
  }

  /**
   * The channel's draft of an image is being written, the image's put held
   * inside the image store before its bytes are written, and a newer draft of
   * the same image waits: the page hides, and the newer draft is written
   * without the image.
   */
  async function pageHidesOverAHeldPut(counted: CountedPuts): Promise<void> {
    const asked = new Promise<void>((resolve) => {
      holds.byteWriteAsked = resolve;
    });
    holds.beforeByteWrite = new Promise<void>((resolve) => {
      releaseHeldPut = resolve;
    });
    typeImage(counted.app, "pic");
    await vi.advanceTimersByTimeAsync(300);
    await asked;
    typeImage(counted.app, "pic again");

    window.dispatchEvent(new Event("pagehide"));

    expect(storedChannel(counted.app)).toContain("pic again");
    expect(storedChannel(counted.app)).not.toContain("imageAttachment");
  }

  /** The image's hash as the stored draft names it, once it does. */
  function namedHash(target: App): string | null {
    return /"hash":"([0-9a-f]{64})"/.exec(storedChannel(target))?.[1] ?? null;
  }

  it("writes the image from a put of its own, which finds the bytes the held put wrote, when the held put has ended first", async () => {
    const counted = await restartCountingPuts(countSettledDigests());
    app = counted.app;
    await pageHidesOverAHeldPut(counted);

    releaseHeldPut();
    await untilClockless(() => counted.ended() === 1);
    await vi.advanceTimersByTimeAsync(300);
    await untilClockless(
      () => counted.ended() === 2 && namedHash(app) !== null,
    );

    const hash = namedHash(app) ?? "";
    expect(app.imageRoots().has(hash)).toBe(true);
    expect(await rawGet(IMAGES_DB, "bytes", hash)).toBeDefined();
    // Sequential puts: the second finds the first's bytes stored.
    expect(holds.byteWrites).toBe(1);
  });

  it("writes the image through the follow-up write whose put joins the put still in flight: the bytes are written once, and the image keeps its roots and bytes", async () => {
    const settledDigests = countSettledDigests();
    const counted = await restartCountingPuts(settledDigests);
    app = counted.app;
    await pageHidesOverAHeldPut(counted);

    await vi.advanceTimersByTimeAsync(300);
    await untilClockless(() => counted.asked() === 2);
    // The follow-up's put is in: the next digest to settle is its own, inside
    // `LandingImageWrite.put`, which comes just before it looks for a put of the image in
    // flight. The first put, still waiting to write its bytes, is what it finds.
    const entered = counted.settledAtEntry()[1];
    await untilClockless(() => settledDigests() > entered);
    expect(holds.byteWrites).toBe(0);

    releaseHeldPut();
    await untilClockless(() => counted.ended() === 2);
    await untilClockless(() => namedHash(app) !== null);

    const hash = namedHash(app) ?? "";
    expect(app.imageRoots().has(hash)).toBe(true);
    expect(await rawGet(IMAGES_DB, "bytes", hash)).toBeDefined();
    // One flight: a follow-up that did not join would write them again.
    expect(holds.byteWrites).toBe(1);
  });

  it("holds the hash a write retried after a failed land puts again, in a write of its own", async () => {
    // The first put fails and the second answers once its gate opens, after
    // the real put has run.
    let puts = 0;
    let stored = (): void => undefined;
    const retriedStored = new Promise<void>((resolve) => {
      stored = resolve;
    });
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    vi.doMock(IMAGE_STORE, async (importOriginal) => {
      const real = await importOriginal<typeof LandingImageStore>();
      return {
        ...real,
        startImageWrites: () => {
          const writes = real.startImageWrites();
          return {
            open: () => {
              const write = writes.open();
              return {
                put: async (bytes: ImageBytes): Promise<string> => {
                  puts += 1;
                  if (puts === 1) throw new Error("the first put fails");
                  const hash = await write.put(bytes);
                  stored();
                  await gate;
                  return hash;
                },
                end: () => {
                  write.end();
                },
              };
            },
          };
        },
      };
    });
    onTestFinished(() => {
      vi.doUnmock(IMAGE_STORE);
    });
    app = await restart();
    const images = await import("@/lib/composer/landing-image-store");
    // The first land is refused, so the write waits again.
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      });
    onTestFinished(() => {
      setItem.mockRestore();
    });
    typeImage(app, "pic");
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await vi.waitFor(() => {
      expect(setItem).toHaveBeenCalled();
    });
    expect(storedDrafts(app)).toBeNull();

    // The hide lands it without the image its put left out, and schedules it again.
    window.dispatchEvent(new Event("pagehide"));
    expect(storedDrafts(app)?.[BOT_ID]?.channel?.text).toBe("pic");
    await vi.advanceTimersByTimeAsync(
      app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await retriedStored;

    const held = images.writeHeldHashKeys();
    expect(held).toHaveLength(1);

    open();
    await untilClockless(() => namedHash(app) !== null);
    expect(held).toEqual([namedHash(app)]);
    expect(images.writeHeldHashKeys()).toEqual([]);
  });
});
