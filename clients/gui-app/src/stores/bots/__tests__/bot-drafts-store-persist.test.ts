import { setupBotDraftPersistence } from "./bot-drafts-store-persist.fixture";

/**
 * The bot boxes' drafts kept on this device (Tracy Bots T158), through the
 * REAL drafts store over the real `localStorage` and a fake IndexedDB for the
 * image bytes. Every start of the app loads its modules afresh over what the
 * last run left, as a restart does: what is written after typing pauses, what
 * a start reads back, what a box does while the stored drafts are read, what
 * a window leaves for the others, and what closing Tracy, forgetting a bot
 * and a wipe do to it.
 */
import { describe, expect, it, onTestFinished, vi, type Mock } from "vitest";
import type * as ImageBase64 from "@/lib/composer/image-base64";
import type * as ReportableErrorToast from "@/lib/reportable-error-toast";
import {
  BOT_ID,
  BOX_DRAFTS_KEY,
  IMAGE_B64,
  INLINE_IMAGE,
  MENTION,
  boxDoc,
  hashedImage,
  hydrated,
  restart,
  startApp,
  startWindowBeside,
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

describe("the boxes' drafts through the persisted store", () => {
  it("stores a typed draft with its image by hash once typing pauses, and reads it back whole after a restart", async () => {
    const content = boxDoc("Ship it ", [MENTION, INLINE_IMAGE]);
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "Ship it @Ada",
      content: content,
      held: [],
    });
    expect(storedDrafts(app)).toBeNull();

    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );

    const raw = localStorage.getItem(BOX_DRAFTS_KEY) ?? "";
    expect(raw).not.toContain("b64content");
    expect(raw).toMatch(/"hash":"[0-9a-f]{64}"/);

    app = await restart();

    expect(app.drafts.getState().threadBoxes[BOT_ID]?.channel).toEqual({
      text: "Ship it @Ada",
      content,
      seedId: 0,
      replyTo: null,
    });
  });

  it("drops an image this window stored whose bytes are gone, from the box and from storage, and keeps the text; a draft left with nothing is dropped", async () => {
    const gone = "f".repeat(64);
    storeDraftsAsLeft({
      [BOT_ID]: {
        withText: {
          text: "still here",
          content: boxDoc("still here", [hashedImage(gone)]),
          seedId: 1,
        },
        imageOnly: {
          text: "",
          content: boxDoc("", [hashedImage(gone)]),
          seedId: 1,
        },
      },
    });

    app = await restart();

    const kept = app.drafts.getState().threadBoxes[BOT_ID];
    expect(kept?.withText?.text).toBe("still here");
    expect(JSON.stringify(kept?.withText?.content)).not.toContain(
      "imageAttachment",
    );
    expect(kept?.imageOnly).toBeUndefined();
    app.drafts.getState().typeThreadBox(BOT_ID, "other", {
      text: "elsewhere",
      content: null,
      held: [],
    });
    await waitForStore(app, (stored) => stored?.[BOT_ID]?.other !== undefined);
    expect(localStorage.getItem(BOX_DRAFTS_KEY)).not.toContain(gone);
  });

  it("leaves an image whose bytes cannot be read back out of the box, still reads the drafts, and keeps the image in the next write", async () => {
    const hash = await storeImageBytes();
    storeDraftsAsLeft({
      [BOT_ID]: {
        channel: {
          text: "still here",
          content: boxDoc("still here", [hashedImage(hash)]),
          seedId: 1,
        },
      },
    });
    const IMAGE_BASE64 = "@/lib/composer/image-base64";
    vi.doMock(IMAGE_BASE64, async (importOriginal) => ({
      ...(await importOriginal<typeof ImageBase64>()),
      bytesToBase64Async: () =>
        Promise.reject(new Error("base64 encode failed")),
    }));
    onTestFinished(() => {
      vi.doUnmock(IMAGE_BASE64);
    });

    app = await startApp();
    await vi.waitFor(() => {
      expect(app.drafts.persist.hasHydrated()).toBe(true);
    });

    const kept = app.drafts.getState().threadBoxes[BOT_ID]?.channel;
    expect(kept?.text).toBe("still here");
    expect(JSON.stringify(kept?.content)).not.toContain("imageAttachment");
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "after",
      content: null,
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "after",
    );
    expect(JSON.stringify(storedDrafts(app)?.[BOT_ID]?.channel)).toContain(
      hash,
    );
  });
});

describe("two windows over one device's storage", () => {
  /** The app runs in the desktop window `windowId`, whose image store is its own. */
  function inWindow(windowId: string): void {
    vi.stubGlobal("runnerHost", { windows: { windowId } });
  }

  /**
   * Window A stores the channel's draft of `text` and an image; window B,
   * which cannot read its bytes, starts.
   */
  async function storedByAThenStartB(text: string): Promise<void> {
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    inWindow("window-a");
    app = await restart();
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: text,
      content: boxDoc(text, [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(app, (stored) =>
      JSON.stringify(stored?.[BOT_ID]?.channel).includes('"hash"'),
    );
    inWindow("window-b");
    app = await restart();
    expect(
      JSON.stringify(
        app.drafts.getState().threadBoxes[BOT_ID]?.channel ?? null,
      ),
    ).not.toContain("imageAttachment");
  }

  it("keeps the image one window stored through another's edits, for the first window to read back", async () => {
    await storedByAThenStartB("pic");

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic, edited",
      content: boxDoc("pic, edited", []),
      held: [],
    });
    app.drafts.getState().typeThreadBox(BOT_ID, "other", {
      text: "elsewhere",
      content: null,
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic, edited",
    );

    inWindow("window-a");
    app = await restart();
    const channel = app.drafts.getState().threadBoxes[BOT_ID]?.channel;
    expect(channel?.text).toBe("pic, edited");
    expect(JSON.stringify(channel?.content)).toContain(IMAGE_B64);
  });

  it("drops that image once the other window's person clears the box", async () => {
    await storedByAThenStartB("pic");

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic, edited",
      content: boxDoc("pic, edited", []),
      held: [],
    });
    app.drafts
      .getState()
      .typeThreadBox(BOT_ID, "channel", { text: "", content: null, held: [] });
    app.drafts.getState().typeThreadBox(BOT_ID, "other", {
      text: "elsewhere",
      content: null,
      held: [],
    });
    await waitForStore(app, (stored) => stored?.[BOT_ID]?.other !== undefined);

    expect(storedDrafts(app)?.[BOT_ID]?.channel).toBeUndefined();
  });

  it("drops a box that held only the other window's image once this window's person types in it and clears it", async () => {
    await storedByAThenStartB("");

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "hi",
      content: boxDoc("hi", []),
      held: [],
    });
    app.drafts
      .getState()
      .typeThreadBox(BOT_ID, "channel", { text: "", content: null, held: [] });
    await waitForStore(
      app,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );
  });

  it("drops a box holding only the other window's image once this window forgets its bot", async () => {
    await storedByAThenStartB("");
    expect(app.drafts.getState().threadBoxes[BOT_ID]).toBeUndefined();

    app.drafts.getState().forgetBot(BOT_ID);

    await waitForStore(
      app,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );
  });

  it("carries that image in one paragraph however often the other window reads and edits the draft", async () => {
    await storedByAThenStartB("pic");

    for (const edit of ["one", "two", "three"]) {
      const kept = app.drafts.getState().threadBoxes[BOT_ID]?.channel;
      const text = `${kept?.text ?? ""} ${edit}`;
      app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
        text: text,
        content: kept?.content ?? null,
        held: [],
      });
      await waitForStore(
        app,
        (stored) => stored?.[BOT_ID]?.channel?.text === text,
      );
      app = await restart();
    }

    const content = storedDrafts(app)?.[BOT_ID]?.channel?.content;
    expect(content?.content?.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
    ]);
    expect(JSON.stringify(content)).toContain('"hash"');
  });

  it("charges an image pasted here that another window's draft holds against this window's image budget", async () => {
    const toast = watchRefusalToast();
    await storedByAThenStartB("pic");
    await fillImageBudget();

    app.drafts.getState().typeThreadBox(BOT_ID, "other", {
      text: "same pic",
      content: boxDoc("same pic", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(app, (stored) => stored?.[BOT_ID]?.other !== undefined);

    expect(JSON.stringify(storedDrafts(app)?.[BOT_ID]?.other)).not.toContain(
      "imageAttachment",
    );
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

describe("two windows open at once over one device's storage", () => {
  /** A second window beside the running one, read and ready; closed when the test ends. */
  async function windowBeside(): Promise<App> {
    const beside = await hydrated(await startWindowBeside());
    onTestFinished(beside.close);
    return beside;
  }

  it("keeps a box another window saved when this one saves and clears its own", async () => {
    const a = app;
    const b = await windowBeside();

    a.drafts
      .getState()
      .typeThreadBox(BOT_ID, "x", { text: "from A", content: null, held: [] });
    await waitForStore(a, (stored) => stored?.[BOT_ID]?.x !== undefined);
    b.drafts
      .getState()
      .typeThreadBox(BOT_ID, "y", { text: "from B", content: null, held: [] });
    await waitForStore(b, (stored) => stored?.[BOT_ID]?.y !== undefined);
    expect(storedDrafts(b)?.[BOT_ID]?.x?.text).toBe("from A");

    b.drafts
      .getState()
      .typeThreadBox(BOT_ID, "y", { text: "", content: null, held: [] });
    await waitForStore(
      b,
      (stored) => stored !== null && stored[BOT_ID]?.y === undefined,
    );

    expect(storedDrafts(b)?.[BOT_ID]?.x?.text).toBe("from A");
  });

  it("does not bring back a box another window cleared when this one saves another", async () => {
    app.drafts
      .getState()
      .typeThreadBox(BOT_ID, "x", { text: "from A", content: null, held: [] });
    await waitForStore(app, (stored) => stored?.[BOT_ID]?.x !== undefined);
    const a = app;
    const b = await windowBeside();
    expect(b.drafts.getState().threadBoxes[BOT_ID]?.x?.text).toBe("from A");

    b.drafts
      .getState()
      .typeThreadBox(BOT_ID, "x", { text: "", content: null, held: [] });
    await waitForStore(
      b,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );
    a.drafts.getState().typeThreadBox(BOT_ID, "z", {
      text: "from A again",
      content: null,
      held: [],
    });
    await waitForStore(a, (stored) => stored?.[BOT_ID]?.z !== undefined);

    expect(storedDrafts(a)?.[BOT_ID]?.x).toBeUndefined();
  });

  it.each(["pic", ""])(
    "does not bring back a box another window cleared that this one wrote without its image (text %j)",
    async (text) => {
      app.drafts.getState().typeThreadBox(BOT_ID, "x", {
        text: text,
        content: boxDoc(text, [INLINE_IMAGE]),
        held: [],
      });
      window.dispatchEvent(new Event("pagehide"));
      expect(
        JSON.stringify(storedDrafts(app)?.[BOT_ID]?.x ?? null),
      ).not.toContain("imageAttachment");
      const a = app;
      const b = await windowBeside();

      // An image-only draft reads back as nothing there: typing is what a clear needs first.
      b.drafts.getState().typeThreadBox(BOT_ID, "x", {
        text: "hi",
        content: boxDoc("hi", []),
        held: [],
      });
      b.drafts
        .getState()
        .typeThreadBox(BOT_ID, "x", { text: "", content: null, held: [] });
      await waitForStore(
        b,
        (stored) => stored !== null && stored[BOT_ID] === undefined,
      );
      a.drafts.getState().typeThreadBox(BOT_ID, "z", {
        text: "from A",
        content: null,
        held: [],
      });
      await waitForStore(a, (stored) => stored?.[BOT_ID]?.z !== undefined);

      expect(storedDrafts(a)?.[BOT_ID]?.x).toBeUndefined();
    },
  );

  it("drops a bot's boxes another window saved, and their images' roots, when this window forgets the bot holding none of them", async () => {
    const a = app;
    const b = await windowBeside();
    b.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "from B",
      content: boxDoc("from B", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(b, (stored) =>
      JSON.stringify(stored?.[BOT_ID]?.channel ?? null).includes('"hash"'),
    );
    const hash =
      /"hash":"([0-9a-f]{64})"/.exec(JSON.stringify(storedDrafts(a)))?.[1] ??
      "";
    expect(a.imageRoots().has(hash)).toBe(true);
    expect(a.drafts.getState().threadBoxes[BOT_ID]).toBeUndefined();

    a.drafts.getState().forgetBot(BOT_ID);
    await waitForStore(
      a,
      (stored) => stored !== null && stored[BOT_ID] === undefined,
    );

    expect(a.imageRoots().has(hash)).toBe(false);
  });

  it("leaves a box another window wrote ahead of its only image for that window to finish, when this one takes its own gone image out of storage", async () => {
    storeDraftsAsLeft({
      [BOT_ID]: {
        x: {
          text: "",
          content: boxDoc("", [hashedImage("f".repeat(64))]),
          seedId: 1,
        },
      },
    });
    app = await restart();
    const a = app;
    const b = await windowBeside();

    b.drafts.getState().typeThreadBox(BOT_ID, "x", {
      text: "",
      content: boxDoc("", [INLINE_IMAGE]),
      held: [],
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(storedDrafts(b)?.[BOT_ID]?.x?.text).toBe("");
    a.drafts
      .getState()
      .typeThreadBox(BOT_ID, "z", { text: "from A", content: null, held: [] });
    await waitForStore(a, (stored) => stored?.[BOT_ID]?.z !== undefined);
    b.drafts
      .getState()
      .typeThreadBox(BOT_ID, "y", { text: "from B", content: null, held: [] });
    await waitForStore(b, (stored) => stored?.[BOT_ID]?.y !== undefined);

    expect(JSON.stringify(storedDrafts(b)?.[BOT_ID]?.x ?? null)).toContain(
      '"hash"',
    );
  });
});

/**
 * The refusal the person sees, watched: in force for every start after this
 * call, until the test ends.
 */
function watchRefusalToast(): Mock {
  const REPORTABLE_TOAST = "@/lib/reportable-error-toast";
  const toast = vi.fn();
  vi.doMock(REPORTABLE_TOAST, async (importOriginal) => ({
    ...(await importOriginal<typeof ReportableErrorToast>()),
    reportableErrorToast: toast,
  }));
  onTestFinished(() => {
    vi.doUnmock(REPORTABLE_TOAST);
  });
  return toast;
}

/**
 * Another paste or import holds the whole image budget of the running app's
 * window, once its image store has measured what it holds.
 */
async function fillImageBudget(): Promise<{ readonly release: () => void }> {
  const { awaitLandingImageSizes } =
    await import("@/lib/composer/landing-image-store");
  await awaitLandingImageSizes();
  const budget = await import("@/lib/composer/landing-image-budget");
  const elsewhere = budget.tryReserveLandingImageBudget([
    { hash: null, bytes: budget.LANDING_IMAGE_BUDGET_BYTES },
  ]);
  if (elsewhere === null) throw new Error("the budget is not empty");
  return elsewhere;
}

describe("the image budget a draft's images are stored under", () => {
  it("writes a draft without an image the budget refuses, tells the person once, and stores the image once there is room", async () => {
    const toast = watchRefusalToast();
    app = await restart();
    const elsewhere = await fillImageBudget();

    const content = boxDoc("pic", [INLINE_IMAGE]);
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: content,
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );
    expect(localStorage.getItem(BOX_DRAFTS_KEY)).not.toContain(
      "imageAttachment",
    );
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic more",
      content: content,
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic more",
    );
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(
      "Couldn't add the image.",
      expect.anything(),
      expect.anything(),
    );

    elsewhere.release();
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic again",
      content: content,
      held: [],
    });
    await waitForStore(app, (stored) =>
      JSON.stringify(stored?.[BOT_ID]?.channel).includes('"hash"'),
    );
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("tells the person again about an image pasted again after the refused one was removed", async () => {
    const toast = watchRefusalToast();
    app = await restart();
    await fillImageBudget();

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel !== undefined,
    );
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "no pic",
      content: boxDoc("no pic", []),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "no pic",
    );
    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await waitForStore(
      app,
      (stored) => stored?.[BOT_ID]?.channel?.text === "pic",
    );

    expect(toast).toHaveBeenCalledTimes(2);
  });

  it("rejects nothing unhandled, keeps the box's image in the store and tells the person nothing, when the image roots cannot be read as the write admits the image", async () => {
    const toast = watchRefusalToast();
    app = await restart();
    const budget = await import("@/lib/composer/landing-image-budget");
    let reads = 0;
    budget.registerExtraImageRootSource({
      hashes: () => {
        reads += 1;
        throw new Error("the image roots cannot be read");
      },
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    onTestFinished(() => {
      process.off("unhandledRejection", onUnhandled);
    });

    app.drafts.getState().typeThreadBox(BOT_ID, "channel", {
      text: "pic",
      content: boxDoc("pic", [INLINE_IMAGE]),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(300);
    await untilClockless(() => reads > 0);
    // A rejection nothing handles is reported once the turn that made it ends.
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(unhandled).toEqual([]);
    expect(
      JSON.stringify(app.drafts.getState().threadBoxes[BOT_ID]?.channel),
    ).toContain(IMAGE_B64);
    expect(toast).not.toHaveBeenCalled();
  });
});
