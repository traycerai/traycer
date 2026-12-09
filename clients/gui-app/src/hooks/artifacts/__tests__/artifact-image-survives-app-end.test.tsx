/**
 * An image whose node is in the body and whose bytes no server has committed
 * is kept on the device, per account, and committed the next time that
 * account opens the task there. A world is one app instance (see
 * `held-body-worlds.ts`): the owner, the journal and the registry are real;
 * the servers are scripted.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { paragraphBodyDoc } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  deleteDatabaseWhenClosed,
  installFreshIndexedDb,
} from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { journalImages } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  BASE,
  FIRST_ACCOUNT,
  restoreLastWorld,
  SECOND_ACCOUNT,
  startWorld,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  callsOf,
  FAKE_IMAGE_HASH,
  FAKE_IMAGE_SRC,
  type FakeImageServer,
} from "@/lib/artifacts/test-support/fake-image-server";

const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));

const IMAGE_BYTES = new Uint8Array([1, 2, 3]);
/** How a body block reads in `blocks`. */
const IMAGE = `[image ${FAKE_IMAGE_SRC}]`;
const TODAYS_MESSAGE = "Couldn't add the image to this artifact.";
/** The owner's first wait before it sends again on the same session. */
const RETRY_FIRST_DELAY_MS = 2_000;

let locks: FakeWebLocks;
let timeouts: CapturedTimeouts | null = null;
let serial = 0;

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
  reportableErrorToast.mockClear();
});

afterEach(() => {
  cleanup();
  restoreLastWorld();
  locks.releaseAll();
  locks.restore();
  timeouts?.restore();
  timeouts = null;
});

function nextName(): string {
  serial += 1;
  return `image-${String(serial)}`;
}

/** The app ends: nothing of its teardown runs, and its locks are let go. */
function endProcess(): void {
  locks.releaseAll();
}

/** A body's copy of the task: one paragraph, then the image's node when `withImage`. */
function bodyOf(withImage: boolean) {
  return (
    artifactId: string,
    _initial: readonly string[],
    clientId: number,
  ): Y.Doc => {
    const doc = paragraphBodyDoc(artifactId, [BASE], clientId);
    if (!withImage) return doc;
    const image = new Y.XmlElement("image");
    image.setAttribute("src", FAKE_IMAGE_SRC);
    image.setAttribute("alt", "shot.png");
    image.setAttribute("attachmentHash", FAKE_IMAGE_HASH);
    image.setAttribute("mediaType", "image/png");
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)).insert(1, [image]);
    return doc;
  };
}

interface OwedWorld {
  readonly world: World;
  readonly server: FakeImageServer;
  /** The owner's answer for the image handed to it, once `owe` ran. */
  readonly outcome: () => Promise<string> | null;
  /** The tile hands the image to the owner, as it does once the node is in the body. */
  readonly owe: () => Promise<void>;
}

/**
 * One app instance of `userId` with the task open, a server that serves it,
 * and the image's node in its body when `withImage`. Everything that needs
 * this world's modules is built here, before another world starts.
 */
async function startOwedWorld(
  name: string,
  userId: string,
  withImage: boolean,
): Promise<OwedWorld> {
  const world = await startWorld({ name, userId, makeBody: bodyOf(withImage) });
  // The paste hook, which hands images to the owner, loads the observer that
  // keeps them on the device; the first open's restore imports it too.
  await import("@/hooks/artifacts/use-artifact-image-paste");
  await vi.dynamicImportSettled();
  const owner = await import("@/lib/artifacts/owed-artifact-images");
  const support =
    await import("@/lib/artifacts/test-support/fake-image-server");
  const server = support.createFakeImageServer();
  const handle = world.peekHandle();
  if (handle === null) throw new Error("expected the world's session");
  // The controller stamps the client it resolves on the session whenever the
  // frames are answered: it resolves this server's.
  const controllerSupport =
    await import("@/lib/registries/test-support/epic-session-controller-test-support");
  controllerSupport.installTestEpicSessionEnvironment({
    ...controllerSupport.defaultTestEpicSessionEnvironment(),
    resolveHostClient: () => server.client,
  });
  world.registry.handleHostClients.set(handle, server.client);
  act(() => handle.store.setState({ permissionRole: "editor" }));
  let outcome: Promise<string> | null = null;
  return {
    world,
    server,
    outcome: () => outcome,
    owe: async () => {
      outcome = owner.finishOwedArtifactImage({
        epicId: world.epicId,
        artifactId: world.artifactId,
        userId,
        bytes: IMAGE_BYTES,
        src: FAKE_IMAGE_SRC,
        attachmentHash: FAKE_IMAGE_HASH,
      });
      // The owner holds the body, which the scripted servers' frames serve.
      await world.rig.drive();
    },
  };
}

/** The body's blocks: a paragraph by its text, an image by its src. */
function blocks(world: World): readonly string[] {
  const fragment = world
    .peekHandle()
    ?.store.getState()
    .getArtifactFragment(world.artifactId);
  if (fragment === null || fragment === undefined)
    throw new Error("expected the body");
  return fragment.toArray().map((node) => {
    if (!(node instanceof Y.XmlElement)) throw new Error("expected a block");
    if (node.nodeName === "image")
      return `[image ${String(node.getAttribute("src"))}]`;
    const text = node.get(0);
    return text instanceof Y.XmlText ? text.toJSON() : "";
  });
}

/** The records the journal holds for the owed image: how many, by their keys' parts. */
async function recordKeys(): Promise<readonly (readonly unknown[])[]> {
  return (await journalImages()).map(({ key }) => key);
}

async function waitForOneRecord(): Promise<readonly unknown[]> {
  let keys: readonly (readonly unknown[])[] = [];
  await waitFor(async () => {
    keys = await recordKeys();
    expect(keys).toHaveLength(1);
  });
  return keys[0];
}

/** A commit that no server ever answers: the app is ended while it waits. */
function neverAnswers(): Promise<never> {
  return new Promise(() => undefined);
}

/** What a next open must do: commit the one image once, leaving one node and no record. */
async function expectCommittedOnce(next: OwedWorld): Promise<void> {
  await waitFor(() => expect(callsOf(next.server, "commit")).toBe(1));
  await waitFor(async () => expect(await recordKeys()).toEqual([]));
  expect(callsOf(next.server, "prepare")).toBe(1);
  expect(blocks(next.world)).toEqual([BASE, IMAGE]);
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
      expect(reportableErrorToast).toHaveBeenCalledTimes(1);
      expect(reportableErrorToast).toHaveBeenCalledWith(
        TODAYS_MESSAGE,
        expect.anything(),
        expect.anything(),
      );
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
});
