/**
 * An image whose node is in the body and whose bytes no server has committed
 * is kept on the device, per account, and committed the next time that
 * account opens the task there. A world is one app instance (see
 * `held-body-worlds.ts`): the owner, the journal and the registry are real;
 * the servers are scripted.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  deleteDatabaseWhenClosed,
  installFreshIndexedDb,
} from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  journalImages,
  journalKeys,
} from "@/lib/persist/test-support/held-body-journal-reader";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  BASE,
  FIRST_ACCOUNT,
  restoreLastWorld,
  SECOND_ACCOUNT,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  callsOf,
  FAKE_IMAGE_HASH,
  FAKE_IMAGE_SRC,
} from "@/lib/artifacts/test-support/fake-image";
import {
  blocks,
  drivenUntil,
  expectCommittedOnce,
  IMAGE,
  IMAGE_BYTES,
  neverAnswers,
  recordKeys,
  startOwedWorld,
  startOwedWorldWith,
  waitForOneRecord,
} from "@/lib/artifacts/test-support/owed-image-worlds";

const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));

/**
 * What the tile-side surfaces (the paste hook and the image button) are given:
 * their Prepare answers an image of this file's picture, and the test says
 * how their Finish answers. The owner outside the tile is not mocked.
 */
const tile = vi.hoisted(() => ({
  commit: vi.fn<() => Promise<unknown>>(),
  handle: null as OpenEpicStoreHandle | null,
  epicId: "",
  artifactId: "",
}));

vi.mock(
  "@/hooks/artifacts/use-artifact-image-operations",
  async (original) => ({
    ...(await original<
      typeof import("@/hooks/artifacts/use-artifact-image-operations")
    >()),
    useArtifactImageOperations: () => ({
      supported: true,
      client: null,
      prepareBytes: () =>
        Promise.resolve({
          ok: true as const,
          operationId: "op-tile",
          attachmentHash: "b".repeat(64),
          mediaType: "image/png" as const,
          src: "images/shot.png",
        }),
      prepareRemote: () =>
        Promise.resolve({
          ok: true as const,
          operationId: "op-tile-remote",
          attachmentHash: "b".repeat(64),
          mediaType: "image/png" as const,
          src: "images/shot.png",
        }),
      commit: tile.commit,
      abort: () => Promise.resolve(),
    }),
  }),
);
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "world-host",
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({
    getActiveHostId: () => "world-host",
    getRequestContextUserId: () => null,
    request: () => Promise.resolve({ ok: false }),
  }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => tile.handle,
}));
vi.mock("@/lib/epic-selectors", async (original) => ({
  ...(await original<typeof import("@/lib/epic-selectors")>()),
  useOpenEpicId: () => tile.epicId,
  useEpicArtifactRecords: () => [
    { id: tile.artifactId, name: "Spec A", type: "spec" },
  ],
}));

const TODAYS_MESSAGE = "Couldn't add the image to this artifact.";
/** The owner's first wait before it sends again on the same session. */
const RETRY_FIRST_DELAY_MS = 2_000;
/** The journal's first wait before it writes a failed image again. */
const JOURNAL_RETRY_FIRST_DELAY_MS = 1_000;
/** The bound on how long an open waits for the device copy before its body installs. */
const RESTORE_HOLD_MS = 5_000;

let locks: FakeWebLocks;
let timeouts: CapturedTimeouts | null = null;
let faulty: FaultyIndexedDb | null = null;
let serial = 0;

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
  reportableErrorToast.mockClear();
  tile.commit.mockReset();
});

afterEach(() => {
  cleanup();
  restoreLastWorld();
  locks.releaseAll();
  locks.restore();
  timeouts?.restore();
  timeouts = null;
  faulty?.restore();
  faulty = null;
  vi.unstubAllGlobals();
});

function nextName(): string {
  serial += 1;
  return `image-${String(serial)}`;
}

/** The app ends: nothing of its teardown runs, and its locks are let go. */
function endProcess(): void {
  locks.releaseAll();
}

/** A body's image node, as the paste hook and the button insert it. */
function imageNode(): Y.XmlElement {
  const image = new Y.XmlElement("image");
  image.setAttribute("src", FAKE_IMAGE_SRC);
  image.setAttribute("alt", "shot.png");
  image.setAttribute("attachmentHash", FAKE_IMAGE_HASH);
  image.setAttribute("mediaType", "image/png");
  return image;
}

/** A real editor over a body of one paragraph, the caret at its end. */
async function buildEditor(): Promise<Editor> {
  const editorCore = await import("@/editor-core");
  const { Editor } = await import("@tiptap/core");
  const { Awareness } = await import("y-protocols/awareness");
  const ydoc = new Y.Doc();
  const editor = new Editor({
    editable: true,
    extensions: editorCore.buildArtifactExtensions({
      doc: ydoc,
      fragment: ydoc.getXmlFragment("default"),
      awareness: new Awareness(ydoc),
      user: editorCore.deriveCollabUser({ userName: "P", email: "p@x.io" }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: BASE }] }],
    },
  });
  editor.commands.setTextSelection(1 + BASE.length);
  return editor;
}

function imagesIn(editor: Editor): number {
  let images = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === "image") images += 1;
  });
  return images;
}

function expectTodaysMessageOnce(): void {
  expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  expect(reportableErrorToast).toHaveBeenCalledWith(
    TODAYS_MESSAGE,
    expect.anything(),
    expect.anything(),
  );
}

describe("an owed artifact image survives the app being ended", () => {
  it("an image whose commit waits when the app is ended is committed once on the next open, with exactly one node", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    first.server.commit = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
    await waitForOneRecord();
    endProcess();

    const second = await startOwedWorld(name, FIRST_ACCOUNT, true);

    await expectCommittedOnce(second);
  }, 20_000);

  it("the same case on another account does not use the record; the owner's next open commits it once", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    first.server.commit = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
    const [record] = [await waitForOneRecord()];
    endProcess();

    const other = await startOwedWorld(name, SECOND_ACCOUNT, true);
    await other.world.rig.drive();
    expect(other.server.calls).toEqual([]);
    expect(blocks(other.world)).toEqual([BASE, IMAGE]);
    expect(await recordKeys()).toEqual([record]);
    endProcess();

    const owner = await startOwedWorld(name, FIRST_ACCOUNT, true);

    await expectCommittedOnce(owner);
  }, 20_000);

  it("a quit while the owner's Prepare is unanswered leaves the image owed, and the next launch commits it once", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    first.server.prepare = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "prepare")).toBe(1));
    await waitForOneRecord();
    expect(callsOf(first.server, "commit")).toBe(0);
    endProcess();

    const second = await startOwedWorld(name, FIRST_ACCOUNT, true);

    await expectCommittedOnce(second);
  }, 20_000);

  it.each(["io-error", "budget-exceeded"] as const)(
    "a Prepare refused with %s keeps the record, and after the app is ended the next open commits it once",
    async (state) => {
      const name = nextName();
      timeouts = captureTimeouts(
        [RETRY_FIRST_DELAY_MS],
        "owed-artifact-images",
      );
      const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
      first.server.prepare = () => ({
        ok: false,
        state,
        message: "The server could not take it.",
      });
      await first.owe();
      // The owner is waiting to send again, not settled.
      await waitFor(() =>
        expect(timeouts?.pending(RETRY_FIRST_DELAY_MS)).toBe(1),
      );
      expect(callsOf(first.server, "prepare")).toBe(1);
      await waitForOneRecord();
      endProcess();

      const second = await startOwedWorld(name, FIRST_ACCOUNT, true);

      await expectCommittedOnce(second);
      expect(callsOf(first.server, "prepare")).toBe(1);
    },
    20_000,
  );

  describe("an image that settles leaves no record", () => {
    /** The next open of the task, in a new app instance, sends nothing. */
    async function expectNextOpenSendsNothing(name: string): Promise<void> {
      endProcess();
      const next = await startOwedWorld(name, FIRST_ACCOUNT, true);
      await next.world.rig.drive();
      expect(next.server.calls).toEqual([]);
      expect(await recordKeys()).toEqual([]);
    }

    it("committed", async () => {
      const name = nextName();
      const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
      await first.owe();

      await expect(first.outcome()).resolves.toBe("committed");
      await waitFor(async () => expect(await recordKeys()).toEqual([]));
      expect(callsOf(first.server, "commit")).toBe(1);
      await expectNextOpenSendsNothing(name);
    }, 20_000);

    it("refused: a refusal of the picture removes the node and shows today's message once", async () => {
      const name = nextName();
      const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
      first.server.prepare = () => ({
        ok: false,
        state: "invalid-image",
        message: "The image could not be read.",
      });
      await first.owe();

      await expect(first.outcome()).resolves.toBe("refused");
      await waitFor(async () => expect(await recordKeys()).toEqual([]));
      expect(blocks(first.world)).toEqual([BASE]);
      expectTodaysMessageOnce();
      await expectNextOpenSendsNothing(name);
    }, 20_000);

    it("removed: the person deleted the node", async () => {
      const name = nextName();
      const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
      const fragment = first.world
        .peekHandle()
        ?.store.getState()
        .getArtifactFragment(first.world.artifactId);
      if (fragment === null || fragment === undefined)
        throw new Error("expected the body");
      fragment.delete(1, 1);
      expect(blocks(first.world)).toEqual([BASE]);
      await first.owe();

      await expect(first.outcome()).resolves.toBe("removed");
      await waitFor(async () => expect(await recordKeys()).toEqual([]));
      expect(first.server.calls).toEqual([]);
      await expectNextOpenSendsNothing(name);
    }, 20_000);
  });

  it("sign-out keeps the record; the same account's next open commits it once", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    first.server.commit = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
    const record = await waitForOneRecord();

    render(createElement(first.world.Bridge, { children: null }));
    act(() => first.world.authStore.getState().setSignedOut());
    await waitFor(() =>
      expect(first.world.peekSession(first.world.epicId)).toBeNull(),
    );
    await journalImages();
    expect(await recordKeys()).toEqual([record]);
    endProcess();

    const second = await startOwedWorld(name, FIRST_ACCOUNT, true);

    await expectCommittedOnce(second);
  }, 20_000);

  it("the person's discard deletes the record; the next open sends nothing", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    first.server.commit = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
    await waitForOneRecord();

    first.world.registry.drainEpicUnsyncedEdits(first.world.epicId);

    await waitFor(async () => expect(await recordKeys()).toEqual([]));
    endProcess();
    const second = await startOwedWorld(name, FIRST_ACCOUNT, true);
    await second.world.rig.drive();
    expect(second.server.calls).toEqual([]);
    expect(await recordKeys()).toEqual([]);
  }, 20_000);

  it("a second window with the task open takes nothing of a live window's owed image; when the first releases the task, the second commits it once", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    first.server.commit = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
    const record = await waitForOneRecord();
    const second = await startOwedWorld(name, FIRST_ACCOUNT, true);

    await second.world.rig.drive();
    expect(second.server.calls).toEqual([]);
    expect(await recordKeys()).toEqual([record]);

    first.world.registry.releaseOpenEpicSession(first.world.epicId);

    await expectCommittedOnce(second);
    expect(callsOf(first.server, "commit")).toBe(1);
  }, 20_000);

  it("an image owed after another window's Clear is kept again, and the next open commits it once", async () => {
    const name = nextName();
    const cleared = await startOwedWorld(name, FIRST_ACCOUNT, true);
    const kept = await startOwedWorld(name, FIRST_ACCOUNT, true);
    await kept.world.rig.drive();
    // Clear local app state in another window deletes the journal's database.
    await deleteDatabaseWhenClosed("traycer-gui-app:held-body-journal");
    expect(await recordKeys()).toEqual([]);

    kept.server.commit = neverAnswers;
    await kept.owe();
    await waitFor(() => expect(callsOf(kept.server, "commit")).toBe(1));
    await waitForOneRecord();
    endProcess();

    const next = await startOwedWorld(name, FIRST_ACCOUNT, true);

    await expectCommittedOnce(next);
    expect(cleared.server.calls).toEqual([]);
  }, 20_000);

  describe("an image is kept from the moment its node is in the body", () => {
    it("through the real paste hook: the node goes in, Finish never answers, the app ends, and the next open commits once", async () => {
      const name = nextName();
      const first = await startOwedWorld(name, FIRST_ACCOUNT, false);
      tile.commit.mockImplementation(neverAnswers);
      const editor = await buildEditor();
      const { useArtifactImagePaste } =
        await import("@/hooks/artifacts/use-artifact-image-paste");
      const hook = renderHook(() =>
        useArtifactImagePaste(
          editor,
          first.world.epicId,
          first.world.artifactId,
          {
            canInsert: () => true,
            subscribe: () => () => undefined,
          },
        ),
      );

      act(() => {
        hook.result.current.paste.attachImageFiles([
          new File([IMAGE_BYTES], "shot.png", { type: "image/png" }),
        ]);
      });

      await waitFor(() => expect(tile.commit).toHaveBeenCalledTimes(1));
      expect(imagesIn(editor)).toBe(1);
      await waitForOneRecord();
      endProcess();

      const second = await startOwedWorld(name, FIRST_ACCOUNT, true);

      await expectCommittedOnce(second);
    }, 20_000);

    it("through the image button's client-bytes path: the node goes in, the commit never answers, the app ends, and the next open commits once", async () => {
      const name = nextName();
      const first = await startOwedWorld(name, FIRST_ACCOUNT, false);
      tile.commit.mockImplementation(neverAnswers);
      tile.handle = first.world.peekHandle();
      tile.epicId = first.world.epicId;
      tile.artifactId = first.world.artifactId;
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(new Response(IMAGE_BYTES, { status: 200 })),
        ),
      );
      const { AddImageToArtifactButton } =
        await import("@/components/artifacts/add-image-to-artifact-button");
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AddImageToArtifactButton
            source={{ kind: "client", url: "blob:http://localhost/img" }}
            alt="shot"
            className={undefined}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /add image to artifact/i }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

      await waitFor(async () => {
        await first.world.rig.drive();
        expect(tile.commit).toHaveBeenCalledTimes(1);
      });
      expect(
        blocks(first.world).filter((block) => block === IMAGE),
      ).toHaveLength(1);
      await waitForOneRecord();
      endProcess();

      // The node is in the words kept for it, not in the published body.
      const second = await startOwedWorld(name, FIRST_ACCOUNT, false);

      await expectCommittedOnce(second);
    }, 20_000);

    it("kept words whose restored text holds the image's node: the next open places the words, then commits the image once, and the record goes only after the commit", async () => {
      const name = nextName();
      const first = await startOwedWorld(name, FIRST_ACCOUNT, false);
      // The node is typed into the body: it is only in the words kept for it.
      await first.world.rig.type((fragment) =>
        fragment.insert(fragment.length, [imageNode()]),
      );
      await waitFor(async () =>
        expect((await journalKeys()).length).toBeGreaterThan(0),
      );
      first.server.commit = neverAnswers;
      await first.owe();
      await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
      await waitForOneRecord();
      endProcess();

      const second = await startOwedWorld(name, FIRST_ACCOUNT, false);

      await waitFor(() => expect(callsOf(second.server, "commit")).toBe(1));
      expect(blocks(second.world)).toEqual([BASE, IMAGE]);
      await waitFor(async () => expect(await recordKeys()).toEqual([]));
      expect(callsOf(second.server, "prepare")).toBe(1);
    }, 20_000);
  });

  it("a slow first open: the words' take answers after the bound, the body installs without them, and the image is not taken to settle removed; the next open places the words and commits it once", async () => {
    const name = nextName();
    const first = await startOwedWorld(name, FIRST_ACCOUNT, false);
    // The node is typed into the body: it is only in the words kept for it.
    await first.world.rig.type((fragment) =>
      fragment.insert(fragment.length, [imageNode()]),
    );
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(0),
    );
    first.server.commit = neverAnswers;
    await first.owe();
    await waitFor(() => expect(callsOf(first.server, "commit")).toBe(1));
    await waitForOneRecord();
    endProcess();

    // The journal answers no read until the bound of the open has passed.
    const release = locks.holdQueries();
    const held = (timeouts = captureTimeouts(
      [RESTORE_HOLD_MS],
      "open-epic/session-registry.ts",
    ));
    const opening = startOwedWorld(name, FIRST_ACCOUNT, false);
    await waitFor(() =>
      expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
    );
    held.fire(RESTORE_HOLD_MS);
    const second = await opening;
    release();

    await drivenUntil(second.world, () =>
      expect(blocks(second.world)).toEqual([BASE]),
    );
    await second.world.rig.drive();
    // The words were given back unplaced: the image waits with them.
    expect(second.server.calls).toEqual([]);
    expect(await recordKeys()).toHaveLength(1);
    endProcess();

    const third = await startOwedWorld(name, FIRST_ACCOUNT, false);

    await waitFor(() => expect(callsOf(third.server, "commit")).toBe(1));
    expect(blocks(third.world)).toEqual([BASE, IMAGE]);
    await waitFor(async () => expect(await recordKeys()).toEqual([]));
    expect(callsOf(third.server, "prepare")).toBe(1);
  }, 20_000);

  describe("an image the button adds from a web address", () => {
    /** The button adds the remote image to the world's task, and its commit never answers. */
    async function addRemoteImage(name: string): Promise<void> {
      const first = await startOwedWorld(name, FIRST_ACCOUNT, false);
      tile.commit.mockImplementation(neverAnswers);
      tile.handle = first.world.peekHandle();
      tile.epicId = first.world.epicId;
      tile.artifactId = first.world.artifactId;
      const { AddImageToArtifactButton } =
        await import("@/components/artifacts/add-image-to-artifact-button");
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AddImageToArtifactButton
            source={{ kind: "remote", url: "https://example.test/shot.png" }}
            alt="shot"
            className={undefined}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /add image to artifact/i }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));
      await waitFor(async () => {
        await first.world.rig.drive();
        expect(tile.commit).toHaveBeenCalledTimes(1);
      });
      await waitForOneRecord();
      endProcess();
    }

    it("the next open prepares it again from its address and commits once, with one node", async () => {
      const name = nextName();
      await addRemoteImage(name);

      // The node is in the words kept for it, not in the published body.
      const second = await startOwedWorld(name, FIRST_ACCOUNT, false);

      await expectCommittedOnce(second);
      expect(second.server.calls.map((call) => call.source)).toEqual([
        "remote",
        undefined,
      ]);
    }, 20_000);

    it("the next open's prepare refused as a picture (the source is gone) follows the refused-picture path: the record is gone, and a further launch sends nothing", async () => {
      const name = nextName();
      await addRemoteImage(name);

      const second = await startOwedWorldWith(
        name,
        FIRST_ACCOUNT,
        false,
        (server) => {
          server.prepare = () => ({
            ok: false,
            state: "invalid-image",
            message: "The image could not be read.",
          });
        },
      );

      await drivenUntil(second.world, () =>
        expect(callsOf(second.server, "prepare")).toBe(1),
      );
      await waitFor(async () => expect(await recordKeys()).toEqual([]));
      expectTodaysMessageOnce();
      expect(callsOf(second.server, "commit")).toBe(0);
      endProcess();

      const further = await startOwedWorld(name, FIRST_ACCOUNT, false);
      await further.world.rig.drive();
      expect(further.server.calls).toEqual([]);
    }, 20_000);
  });

  it("an image kept in memory only stays owed here through a hand-off: the window's owner commits it when the task reopens", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("pending-images");
    timeouts = captureTimeouts([RETRY_FIRST_DELAY_MS], "owed-artifact-images");
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    // The image's put ends with a full disk: only this window owes it.
    faulty.armQuota((write) => write === 1);
    const accepts = first.server.prepare;
    let prepares = 0;
    first.server.prepare = () => {
      prepares += 1;
      return prepares === 1
        ? {
            ok: false,
            state: "io-error",
            message: "The server could not take it.",
          }
        : accepts();
    };
    await first.owe();
    await waitFor(() =>
      expect(timeouts?.pending(RETRY_FIRST_DELAY_MS)).toBe(1),
    );
    expect(await recordKeys()).toEqual([]);

    // The task's last tab closes: the hand-off has no record to carry.
    first.world.registry.releaseOpenEpicSession(first.world.epicId);
    await first.reopen();

    await drivenUntil(first.world, () =>
      expect(callsOf(first.server, "commit")).toBe(1),
    );
    await expect(first.outcome()).resolves.toBe("committed");
    expect(callsOf(first.server, "prepare")).toBe(2);
  }, 20_000);

  it("an image whose put the device has no room for does not hold back the words, is not tried again, and is still committed by the owner", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("pending-images");
    timeouts = captureTimeouts([JOURNAL_RETRY_FIRST_DELAY_MS], null);
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    // The image's put is the next write transaction; it ends with a full disk.
    faulty.armQuota((write) => write === 1);

    await first.owe();
    await expect(first.outcome()).resolves.toBe("committed");
    await first.world.rig.type(first.world.edits.append(0, "words"));

    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(0),
    );
    expect(await recordKeys()).toEqual([]);
    // No second put for the image is waiting to be tried.
    expect(timeouts.pending(JOURNAL_RETRY_FIRST_DELAY_MS)).toBe(0);
    expect(callsOf(first.server, "commit")).toBe(1);
  }, 20_000);

  describe("a hand-off of the task", () => {
    it("stands the first window's owner down: the second commits the image once, and the first answers handed-off and sends nothing more for it", async () => {
      const name = nextName();
      timeouts = captureTimeouts(
        [RETRY_FIRST_DELAY_MS],
        "owed-artifact-images",
      );
      const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
      // The first window's server cannot take the bytes now: its owner waits.
      first.server.prepare = () => ({
        ok: false,
        state: "io-error",
        message: "The server could not take it.",
      });
      await first.owe();
      await waitFor(() =>
        expect(timeouts?.pending(RETRY_FIRST_DELAY_MS)).toBe(1),
      );
      await waitForOneRecord();
      const second = await startOwedWorld(name, FIRST_ACCOUNT, true);
      await second.world.rig.drive();
      expect(second.server.calls).toEqual([]);

      first.world.registry.releaseOpenEpicSession(first.world.epicId);

      await expectCommittedOnce(second);
      // The first window's owner stood down: it answers `handed-off`, sent
      // nothing more, and showed no message.
      await expect(first.outcome()).resolves.toBe("handed-off");
      expect(first.server.calls.map((call) => call.method)).toEqual([
        "prepare",
      ]);
      expect(reportableErrorToast).not.toHaveBeenCalled();
    }, 20_000);

    it("is not needed for a sign-out: the same account's re-open does not take over the image its owner still owes", async () => {
      const name = nextName();
      timeouts = captureTimeouts(
        [RETRY_FIRST_DELAY_MS],
        "owed-artifact-images",
      );
      const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
      const accepts = first.server.prepare;
      let prepares = 0;
      first.server.prepare = () => {
        prepares += 1;
        return prepares === 1
          ? {
              ok: false,
              state: "io-error",
              message: "The server could not take it.",
            }
          : accepts();
      };
      await first.owe();
      await waitFor(() =>
        expect(timeouts?.pending(RETRY_FIRST_DELAY_MS)).toBe(1),
      );
      const record = await waitForOneRecord();

      render(createElement(first.world.Bridge, { children: null }));
      act(() => first.world.authStore.getState().setSignedOut());
      await waitFor(() =>
        expect(first.world.peekSession(first.world.epicId)).toBeNull(),
      );
      await journalImages();
      expect(await recordKeys()).toEqual([record]);

      // The same account signs in again in the same app instance.
      await first.reopen();
      await drivenUntil(first.world, () =>
        expect(callsOf(first.server, "commit")).toBe(1),
      );
      await expect(first.outcome()).resolves.toBe("committed");
      await waitFor(async () => expect(await recordKeys()).toEqual([]));
      // Its own retry, and nothing a restore added.
      expect(callsOf(first.server, "prepare")).toBe(2);
      expect(callsOf(first.server, "commit")).toBe(1);
      endProcess();
      const next = await startOwedWorld(name, FIRST_ACCOUNT, true);
      await next.world.rig.drive();
      expect(next.server.calls).toEqual([]);
    }, 20_000);
  });
});
