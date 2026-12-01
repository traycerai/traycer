/**
 * The bot boxes' drafts and the signed-in account: the REAL
 * `BotDraftsPersistLifecycleBridge` over the real drafts store, its writer,
 * `localStorage` and the image store's roots. Each case starts the app afresh
 * (modules of its own over the same storage, as a restart leaves it), so the
 * bridge, the stores and the testing library share one set of modules.
 * Account switches over the real channel and its box are in
 * `bot-channel-question-card-moved.test.tsx`.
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
import type * as LandingImageStore from "@/lib/composer/landing-image-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { StoredBoxDrafts } from "@/lib/bots/bot-box-draft-storage";
import type { BotReplyTarget } from "@/lib/bots/bot-reply-target";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type { BotUnsentMessage } from "@/stores/bots/bot-drafts-store";
import {
  BOT_ID,
  CHANNEL,
  IMAGE_B64,
  LEGACY_BOX_DRAFTS_KEY,
  THREAD,
  boxDoc,
  hashedImage,
  hydrationAfter,
  startSignedOutApp,
  storeImageBytes,
  type App,
} from "@/stores/bots/__tests__/bot-box-draft-persist-support";

const ACCOUNT_A = "user-secret-account-a";
const ACCOUNT_B = "user-account-b";

interface Run {
  readonly app: App;
  readonly rtl: typeof import("@testing-library/react");
  readonly bridge: typeof import("@/providers/bot-drafts-persist-lifecycle-bridge");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly keys: typeof import("@/lib/persist/keys");
  readonly query: typeof import("@tanstack/react-query");
}

let running: Run | null = null;

/** The app starts over what the case stored; nothing is signed in. */
async function startOver(): Promise<Run> {
  const app = await startSignedOutApp();
  const run: Run = {
    app,
    rtl: await import("@testing-library/react"),
    bridge: await import("@/providers/bot-drafts-persist-lifecycle-bridge"),
    auth: await import("@/stores/auth/auth-store"),
    keys: await import("@/lib/persist/keys"),
    query: await import("@tanstack/react-query"),
  };
  running = run;
  return run;
}

function mountBridge(run: Run): void {
  run.rtl.render(
    <run.query.QueryClientProvider client={new run.query.QueryClient()}>
      <run.bridge.BotDraftsPersistLifecycleBridge>
        <div />
      </run.bridge.BotDraftsPersistLifecycleBridge>
    </run.query.QueryClientProvider>,
  );
}

function signInAs(run: Run, userId: string): void {
  run.rtl.act(() => {
    run.auth.useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId,
        userName: userId,
        email: `${userId}@example.com`,
        avatarUrl: null,
      },
      contextMetadata: { userId, username: userId },
    });
  });
}

/** The next read of an account's drafts finished after `action`, and what it fed has rendered. */
async function hydratedAndRenderedAfter(
  run: Run,
  action: () => void,
): Promise<void> {
  await hydrationAfter(run.app, action);
  await run.rtl.act(async () => {});
}

const IMAGE_STORE = "@/lib/composer/landing-image-store";

/** Holds every stored image's read until the returned function releases them. */
function holdImageReads(): () => void {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.doMock(IMAGE_STORE, async (importOriginal) => {
    const real = await importOriginal<typeof LandingImageStore>();
    return {
      ...real,
      getImageBytes: async (hash: string) => {
        await gate;
        return real.getImageBytes(hash);
      },
    };
  });
  onTestFinished(() => {
    vi.doUnmock(IMAGE_STORE);
  });
  return release;
}

/** The storage's reads, as they are asked: each result is the read's own answer. */
function trackStoredReads(run: Run): () => Promise<void> {
  const storage = run.app.drafts.persist.getOptions().storage;
  if (storage === undefined) throw new Error("the drafts store persists");
  const reads = vi.spyOn(storage, "getItem");
  // Resolves once every read asked so far has answered, then lets the
  // hydration those answers feed finish: a stale one fires no event of its own.
  return async () => {
    await Promise.allSettled(
      reads.mock.results.map((result) => Promise.resolve(result.value)),
    );
    await run.rtl.act(async () => {});
  };
}

/**
 * Makes the real `localStorage.getItem` throw for `key`, as a browser's does
 * when storage cannot be read, until `readable` makes it readable again. Every
 * other key reads through, and `stored` reads `key` itself past the spy, so a
 * case can check what storage holds while it is unreadable.
 */
function makeKeyUnreadable(key: string): {
  readonly readable: () => void;
  readonly stored: () => string | null;
} {
  const read = Storage.prototype.getItem.bind(localStorage);
  let unreadable = true;
  const reads = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation((asked: string) => {
      if (unreadable && asked === key)
        throw new Error("storage cannot be read");
      return read(asked);
    });
  onTestFinished(() => reads.mockRestore());
  return {
    readable: () => {
      unreadable = false;
    },
    stored: () => read(key),
  };
}

function storedBox(text: string, content: JsonContent | null): string {
  return JSON.stringify({
    state: {
      threadBoxes: { [BOT_ID]: { [CHANNEL]: { text, content, seedId: 1 } } },
    },
    version: 1,
  });
}

beforeEach(() => {
  localStorage.clear();
  installFreshIndexedDb();
});

afterEach(() => {
  if (running !== null) {
    running.rtl.cleanup();
    running.auth.useAuthStore.setState({
      status: "signed-out",
      signedOutCause: "retired",
      profile: null,
      contextMetadata: null,
    });
    running.app.close();
    running = null;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("<BotDraftsPersistLifecycleBridge /> drafts stored before drafts belonged to an account", () => {
  it("removes the unscoped key when the first account signs in, and shows that account none of what it held", async () => {
    localStorage.setItem(LEGACY_BOX_DRAFTS_KEY, storedBox("Old draft", null));
    const run = await startOver();
    mountBridge(run);

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_A));

    expect(localStorage.getItem(LEGACY_BOX_DRAFTS_KEY)).toBeNull();
    expect(run.app.drafts.getState().threadBoxes).toEqual({});
  });
});

describe("<BotDraftsPersistLifecycleBridge /> what the drafts' writer logs", () => {
  it("names no account in any log line when the storage refuses a write whose error message carries the key", async () => {
    const run = await startOver();
    mountBridge(run);
    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_A));
    // Only the drafts are written while this runs; any other write is dropped.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key: string) => {
      if (key.startsWith("traycer-gui-app:bot-box-drafts")) {
        throw new Error(
          `Failed to execute 'setItem' on 'Storage': Setting the value of '${key}' exceeded the quota.`,
        );
      }
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    run.app.drafts.getState().typeThreadBox(BOT_ID, CHANNEL, {
      text: "typed",
      content: null,
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      run.app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS * 3,
    );

    const logged = [...warn.mock.calls, ...error.mock.calls];
    expect(JSON.stringify(logged)).toContain("draft write failed");
    expect(JSON.stringify(logged)).not.toContain(ACCOUNT_A);
  });
});

describe("<BotDraftsPersistLifecycleBridge /> the images an account's stored drafts name", () => {
  it("keeps them as roots of the image store's sweeps while another account is signed in", async () => {
    const run = await startOver();
    const hash = await storeImageBytes();
    localStorage.setItem(
      run.keys.botBoxDraftsKey(ACCOUNT_A),
      storedBox("Look at this", boxDoc("Look at this ", [hashedImage(hash)])),
    );
    mountBridge(run);

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    expect(run.app.imageRoots().has(hash)).toBe(true);
  });
});

describe("<BotDraftsPersistLifecycleBridge /> a read an account switch overtook", () => {
  it("shows account B nothing of account A's stored draft whose image read was still waiting at the switch, in the store or under B's key, when it answers after", async () => {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    localStorage.setItem(
      run.keys.botBoxDraftsKey(ACCOUNT_A),
      storedBox("A's own draft", boxDoc("A's own draft ", [hashedImage(hash)])),
    );
    mountBridge(run);
    signInAs(run, ACCOUNT_A);

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();

    expect(run.app.drafts.getState().threadBoxes).toEqual({});
    expect(JSON.stringify(run.app.drafts.getState())).not.toContain(
      "A's own draft",
    );
    expect(
      localStorage.getItem(run.keys.botBoxDraftsKey(ACCOUNT_B)) ?? "",
    ).not.toContain("A's own draft");
  });
});

describe("<BotDraftsPersistLifecycleBridge /> a read the account signing out overtook", () => {
  it("holds nothing of account A's stored draft while signed out, or for B who signs in after, when A's own image read answers after A signed out", async () => {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    localStorage.setItem(
      run.keys.botBoxDraftsKey(ACCOUNT_A),
      storedBox("A's own draft", boxDoc("A's own draft ", [hashedImage(hash)])),
    );
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    run.rtl.act(() => {
      run.auth.useAuthStore.setState({
        status: "signed-out",
        signedOutCause: "retired",
        profile: null,
        contextMetadata: null,
      });
    });

    release();
    await readsSettled();

    expect(run.app.drafts.getState().threadBoxes).toEqual({});
    expect(JSON.stringify(run.app.drafts.getState())).not.toContain(
      "A's own draft",
    );

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    expect(run.app.drafts.getState().threadBoxes).toEqual({});
    expect(
      localStorage.getItem(run.keys.botBoxDraftsKey(ACCOUNT_B)) ?? "",
    ).not.toContain("A's own draft");
  });
});

describe("<BotDraftsPersistLifecycleBridge /> signed out", () => {
  it("writes nothing under the anonymous key when a box changes after the account signed out", async () => {
    const run = await startOver();
    mountBridge(run);
    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_A));
    run.rtl.act(() => {
      run.auth.useAuthStore.setState({
        status: "signed-out",
        signedOutCause: "retired",
        profile: null,
        contextMetadata: null,
      });
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    run.app.drafts.getState().typeThreadBox(BOT_ID, CHANNEL, {
      text: "typed signed out",
      content: null,
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      run.app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS * 3,
    );

    expect(localStorage.getItem(run.keys.botBoxDraftsKey(null))).toBeNull();
  });

  it("never reads a value stored under the anonymous key into the store when the account signs out", async () => {
    const run = await startOver();
    const anonKey = run.keys.botBoxDraftsKey(null);
    localStorage.setItem(anonKey, storedBox("Left under anon", null));
    mountBridge(run);
    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_A));

    const storage = run.app.drafts.persist.getOptions().storage;
    if (storage === undefined) throw new Error("the drafts store persists");
    const reads = vi.spyOn(storage, "getItem");
    run.rtl.act(() => {
      run.auth.useAuthStore.setState({
        status: "signed-out",
        signedOutCause: "retired",
        profile: null,
        contextMetadata: null,
      });
    });

    // A read starts at once or not at all: the storage is asked synchronously.
    expect(reads).not.toHaveBeenCalled();
    expect(run.app.drafts.getState().threadBoxes).toEqual({});
    expect(localStorage.getItem(anonKey)).toBe(
      storedBox("Left under anon", null),
    );
  });
});

describe("<BotDraftsPersistLifecycleBridge /> an account that retires while its stored drafts are still being read", () => {
  it("keeps A's stored text and image under A's key, with the answer moved meanwhile below them, and gives all three back when A signs in again", async () => {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    localStorage.setItem(
      keyOfA,
      storedBox("A's own draft", boxDoc("A's own draft ", [hashedImage(hash)])),
    );
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    // The move is put in the store directly: no UI can make one while the read
    // is held, because the bot tab waits for the read before it shows its box.
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.setAnswer(BOT_ID, "answer-1", {
        chosen: [],
        typed: "Hold the migration",
        sent: null,
        unsureSince: null,
        heldForSettlement: null,
      });
      drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
        block: taken.map(([, draft]) => draft.typed).join("\n"),
        notice: "Tess answered first.",
      }));
    });

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();

    const stored = localStorage.getItem(keyOfA) ?? "";
    expect(stored).toContain("A's own draft");
    expect(stored).toContain(hash);
    expect(stored).toContain("Hold the migration");
    expect(stored.indexOf("A's own draft")).toBeLessThan(
      stored.indexOf("Hold the migration"),
    );

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_A));

    const kept = JSON.stringify(
      run.app.drafts.getState().threadBoxes[BOT_ID]?.[CHANNEL],
    );
    expect(kept).toContain("A's own draft");
    expect(kept).toContain("imageAttachment");
    // In memory the image is inline, as the box holds it.
    expect(kept).toContain(IMAGE_B64);
    expect(kept).toContain("Hold the migration");
  });

  it("keeps what the person typed during the read, not A's stored draft, under A's key beside the moved answer when A retires before the read answers", async () => {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    localStorage.setItem(
      keyOfA,
      storedBox("A's own draft", boxDoc("A's own draft ", [hashedImage(hash)])),
    );
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    // The typing and the move go through the store directly: no UI can change a
    // box during the read, because the bot tab waits for the read before it
    // shows its box. (A clear is no change here: the box holds nothing yet, so
    // the store records none.)
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.typeThreadBox(BOT_ID, CHANNEL, {
        text: "Typed meanwhile",
        content: null,
        held: [],
      });
      drafts.setAnswer(BOT_ID, "answer-1", {
        chosen: [],
        typed: "Hold the migration",
        sent: null,
        unsureSince: null,
        heldForSettlement: null,
      });
      drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
        block: taken.map(([, draft]) => draft.typed).join("\n"),
        notice: "Tess answered first.",
      }));
    });

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();

    const stored = localStorage.getItem(keyOfA) ?? "";
    expect(stored).toContain("Typed meanwhile");
    expect(stored).toContain("Hold the migration");
    expect(stored).not.toContain("A's own draft");
  });

  it("keeps the person's clear, not A's stored draft, under A's key beside the moved answer when the box was typed into and cleared during the read and A retires before the read answers", async () => {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    localStorage.setItem(
      keyOfA,
      storedBox("A's own draft", boxDoc("A's own draft ", [hashedImage(hash)])),
    );
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    // The typing, the clear and the move go through the store directly: no UI
    // can change a box during the read, because the bot tab waits for the read
    // before it shows its box. The box ends changed and with no entry, which is
    // the one case where the store's "changed during the read" record decides.
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.typeThreadBox(BOT_ID, CHANNEL, {
        text: "x",
        content: null,
        held: [],
      });
      drafts.typeThreadBox(BOT_ID, CHANNEL, {
        text: "",
        content: null,
        held: [],
      });
      drafts.setAnswer(BOT_ID, "answer-1", {
        chosen: [],
        typed: "Hold the migration",
        sent: null,
        unsureSince: null,
        heldForSettlement: null,
      });
      drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
        block: taken.map(([, draft]) => draft.typed).join("\n"),
        notice: "Tess answered first.",
      }));
    });

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();

    const stored = localStorage.getItem(keyOfA) ?? "";
    expect(stored).toContain("Hold the migration");
    expect(stored).not.toContain("A's own draft");
  });
});

describe("<BotDraftsPersistLifecycleBridge /> a box replying to a message when its account retires", () => {
  const REPLY: BotReplyTarget = {
    messageId: "message-1",
    author: "Sam",
    line: "Ship it on Friday",
  };
  const SENT_REPLY: BotReplyTarget = {
    messageId: "message-2",
    author: "Tess",
    line: "Hold the migration",
  };

  /** A send that failed after replying to `replyTo`, offered back in its box. */
  function failedSend(
    text: string,
    replyTo: BotReplyTarget | null,
  ): BotUnsentMessage {
    return {
      text,
      wire: text,
      supersedes: null,
      content: boxDoc(text, []),
      held: [],
      replyTo,
    };
  }

  /** The drafts stored under `key`, as the account's own read parses them. */
  function storedUnder(run: Run, key: string): StoredBoxDrafts {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!isRecord(parsed) || !isRecord(parsed.state)) return {};
    return run.app.storage.storedBoxDraftsOf(parsed.state.threadBoxes);
  }

  /** A is signed in with its own drafts read; nothing is stored for it. */
  async function signedInAsA(run: Run): Promise<void> {
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    await vi.waitFor(() =>
      expect(run.app.drafts.persist.hasHydrated()).toBe(true),
    );
  }

  it("keeps the message each box's kept draft replies to under A's key when a moved answer, or a failed send that replied to another message, is folded below it", async () => {
    const run = await startOver();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    await signedInAsA(run);
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.typeThreadBox(BOT_ID, CHANNEL, {
        text: "Kept draft",
        content: null,
        held: [],
      });
      drafts.setReplyTarget(BOT_ID, CHANNEL, REPLY);
      drafts.setAnswer(BOT_ID, "answer-1", {
        chosen: [],
        typed: "Hold the migration",
        sent: null,
        unsureSince: null,
        heldForSettlement: null,
      });
      drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
        block: taken.map(([, draft]) => draft.typed).join("\n"),
        notice: "Tess answered first.",
      }));
      drafts.typeThreadBox(BOT_ID, THREAD, {
        text: "Kept in thread",
        content: null,
        held: [],
      });
      drafts.setReplyTarget(BOT_ID, THREAD, REPLY);
      drafts.offerUnsent(BOT_ID, THREAD, failedSend("Failed send", SENT_REPLY));
    });

    signInAs(run, ACCOUNT_B);

    const stored = storedUnder(run, keyOfA)[BOT_ID];
    expect(stored?.[CHANNEL]?.text).toContain("Hold the migration");
    expect(stored?.[CHANNEL]?.replyTo).toEqual(REPLY);
    expect(stored?.[THREAD]?.text).toContain("Failed send");
    expect(stored?.[THREAD]?.replyTo).toEqual(REPLY);
  });

  it("replies to the message a failed send offered back replied to when A retires holding no kept draft of the box", async () => {
    const run = await startOver();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    await signedInAsA(run);
    run.rtl.act(() => {
      run.app.drafts
        .getState()
        .offerUnsent(BOT_ID, CHANNEL, failedSend("Failed send", REPLY));
    });

    signInAs(run, ACCOUNT_B);

    const stored = storedUnder(run, keyOfA)[BOT_ID]?.[CHANNEL];
    expect(stored?.text).toContain("Failed send");
    expect(stored?.replyTo).toEqual(REPLY);
  });

  it("keeps a kept draft that replies to nothing replying to nothing when A retires with a failed send that replied to a message folded below it", async () => {
    const run = await startOver();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    await signedInAsA(run);
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.typeThreadBox(BOT_ID, CHANNEL, {
        text: "Newer draft",
        content: null,
        held: [],
      });
      drafts.offerUnsent(BOT_ID, CHANNEL, failedSend("Failed send", REPLY));
    });

    signInAs(run, ACCOUNT_B);

    const stored = storedUnder(run, keyOfA)[BOT_ID]?.[CHANNEL];
    expect(stored?.text).toContain("Newer draft");
    expect(stored?.text).toContain("Failed send");
    expect(stored?.replyTo).toBeNull();
  });
});

describe("<BotDraftsPersistLifecycleBridge /> a storage that cannot be read", () => {
  function storedBoxes(
    entries: Record<string, { text: string; content: JsonContent | null }>,
  ): string {
    return JSON.stringify({
      state: {
        threadBoxes: {
          [BOT_ID]: Object.fromEntries(
            Object.entries(entries).map(([key, draft]) => [
              key,
              { ...draft, seedId: 1 },
            ]),
          ),
        },
      },
      version: 1,
    });
  }

  it("writes nothing over A's drafts while their storage cannot be read, and merges the person's typing into them once it can", async () => {
    const run = await startOver();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    localStorage.setItem(
      keyOfA,
      storedBoxes({
        [CHANNEL]: { text: "one", content: null },
        other: { text: "two", content: null },
      }),
    );
    mountBridge(run);
    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_A));
    const { readable, stored } = makeKeyUnreadable(keyOfA);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    run.rtl.act(() => {
      run.app.drafts.getState().typeThreadBox(BOT_ID, CHANNEL, {
        text: "typed",
        content: null,
        held: [],
      });
    });
    await vi.advanceTimersByTimeAsync(
      run.app.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS * 3,
    );

    const unwritten = stored() ?? "";
    expect(unwritten).toContain('"text":"one"');
    expect(unwritten).toContain('"text":"two"');
    expect(unwritten).not.toContain("typed");

    readable();
    window.dispatchEvent(new Event("pagehide"));

    const merged = localStorage.getItem(keyOfA) ?? "";
    expect(merged).toContain('"text":"typed"');
    expect(merged).toContain('"text":"two"');
    expect(merged).not.toContain('"text":"one"');
  });

  it("leaves every one of A's stored drafts exactly as they were when A retires during the read and their storage cannot be read", async () => {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    localStorage.setItem(
      keyOfA,
      storedBoxes({
        [CHANNEL]: {
          text: "A's own draft",
          content: boxDoc("A's own draft ", [hashedImage(hash)]),
        },
        other: { text: "two", content: null },
      }),
    );
    const before = localStorage.getItem(keyOfA);
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    // The move goes through the store directly: no UI can make one during the
    // read, because the bot tab waits for the read before it shows its box.
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.setAnswer(BOT_ID, "answer-1", {
        chosen: [],
        typed: "Hold the migration",
        sent: null,
        unsureSince: null,
        heldForSettlement: null,
      });
      drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
        block: taken.map(([, draft]) => draft.typed).join("\n"),
        notice: "Tess answered first.",
      }));
    });
    const { readable } = makeKeyUnreadable(keyOfA);

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();
    readable();

    expect(localStorage.getItem(keyOfA)).toBe(before);
  });

  /** A's stored draft of the channel box (text, image) and a second box `other`, read while A is signed in and B signs in after a move meanwhile: the fixture of both cases below. */
  async function aWithAMovedAnswerBeforeB(): Promise<{
    readonly run: Run;
    readonly release: () => void;
    readonly readsSettled: () => Promise<void>;
    readonly keyOfA: string;
    readonly before: string | null;
  }> {
    const release = holdImageReads();
    const run = await startOver();
    const readsSettled = trackStoredReads(run);
    const hash = await storeImageBytes();
    const keyOfA = run.keys.botBoxDraftsKey(ACCOUNT_A);
    localStorage.setItem(
      keyOfA,
      storedBoxes({
        [CHANNEL]: {
          text: "A's own draft",
          content: boxDoc("A's own draft ", [hashedImage(hash)]),
        },
        other: { text: "two", content: null },
      }),
    );
    const before = localStorage.getItem(keyOfA);
    mountBridge(run);
    signInAs(run, ACCOUNT_A);
    // The move goes through the store directly: no UI can make one during the
    // read, because the bot tab waits for the read before it shows its box.
    run.rtl.act(() => {
      const drafts = run.app.drafts.getState();
      drafts.setAnswer(BOT_ID, "answer-1", {
        chosen: [],
        typed: "Hold the migration",
        sent: null,
        unsureSince: null,
        heldForSettlement: null,
      });
      drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
        block: taken.map(([, draft]) => draft.typed).join("\n"),
        notice: "Tess answered first.",
      }));
    });
    return { run, release, readsSettled, keyOfA, before };
  }

  it("keeps A's stored text, image and second box under A's key, with the answer moved meanwhile folded onto them, when the retirement's read of A's key succeeds", async () => {
    const { run, release, readsSettled, keyOfA, before } =
      await aWithAMovedAnswerBeforeB();

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();

    const stored = localStorage.getItem(keyOfA) ?? "";
    expect(stored).toContain("A's own draft");
    expect(stored).toContain('"hash":"');
    expect(stored).toContain("Hold the migration");
    expect(stored).toContain('"text":"two"');
    expect(stored).not.toBe(before);
  });

  it("leaves A's stored text and image in place when the one read of A's key that throws is the retirement's own, and every later read of it succeeds", async () => {
    const { run, release, readsSettled, keyOfA, before } =
      await aWithAMovedAnswerBeforeB();
    // Armed only once the move is made, so the first read of A's key from here
    // on is the retirement's: the throw is taken once, and its stack names the
    // reader, which is how this case shows it hit `storedBotBoxDrafts`. The
    // final read of A's key below goes through the spy too, so it shows that
    // later reads succeed.
    const read = Storage.prototype.getItem.bind(localStorage);
    const thrownFrom: string[] = [];
    const reads = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation((asked: string) => {
        if (asked === keyOfA) {
          if (thrownFrom.length === 0) {
            thrownFrom.push(new Error("storage cannot be read").stack ?? "");
            throw new Error("storage cannot be read");
          }
        }
        return read(asked);
      });
    onTestFinished(() => reads.mockRestore());

    await hydratedAndRenderedAfter(run, () => signInAs(run, ACCOUNT_B));
    release();
    await readsSettled();

    expect(thrownFrom).toHaveLength(1);
    expect(thrownFrom[0]).toContain("storedBotBoxDrafts");
    expect(localStorage.getItem(keyOfA)).toBe(before);
  });
});
