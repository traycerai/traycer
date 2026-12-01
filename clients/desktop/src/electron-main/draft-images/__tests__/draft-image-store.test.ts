import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DraftImageStore,
  hexHashesIn,
  type DraftImagePollAnswer,
  type DraftImageRootPoll,
} from "../draft-image-store";

const logger = { info: vi.fn(), warn: vi.fn() };

function image(text: string): { hash: string; bytes: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  return { hash: createHash("sha256").update(bytes).digest("hex"), bytes };
}

let root: string;
let directory: string;

const noRoots = (): Iterable<string> => [];

async function openStore(
  roots: () => Iterable<string>,
): Promise<DraftImageStore> {
  const store = new DraftImageStore({ directory, logger });
  store.registerPersistedImageRootSource(roots);
  await store.load();
  return store;
}

function answered(rooted: readonly string[]): DraftImagePollAnswer {
  return { rooted: new Set(rooted), current: () => true };
}

const rootsNothing: DraftImageRootPoll = () => Promise.resolve(answered([]));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "draft-images-"));
  directory = join(root, "desktop-state", "draft-images");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("DraftImageStore", () => {
  it("serves an acknowledged put to a fresh store, whatever Chromium lost", async () => {
    const pasted = image("pasted");
    await (await openStore(noRoots)).put(pasted.hash, pasted.bytes);

    const reopened = await openStore(noRoots);

    expect(await reopened.get(pasted.hash)).toEqual(Buffer.from(pasted.bytes));
    expect(await readdir(directory)).toEqual([pasted.hash]);
  });

  it("refuses bytes that do not hash to the name they are put under", async () => {
    const pasted = image("pasted");
    const other = image("other");
    const store = await openStore(noRoots);

    await expect(store.put(pasted.hash, other.bytes)).rejects.toThrow(
      "do not match",
    );
    expect(await store.list()).toEqual([]);
  });

  it("drops a write a crash interrupted before its rename", async () => {
    const pasted = image("pasted");
    await openStore(noRoots);
    await writeFile(join(directory, `${pasted.hash}.abc.tmp`), pasted.bytes);

    const reopened = await openStore(noRoots);

    expect(await reopened.get(pasted.hash)).toBeNull();
    expect(await readdir(directory)).toEqual([]);
  });

  it("collects an image nothing roots and keeps the rooted and persisted ones", async () => {
    const orphan = image("orphan");
    const live = image("live");
    const stored = image("stored");
    const store = await openStore(() => [stored.hash]);
    for (const { hash, bytes } of [orphan, live, stored]) {
      await store.put(hash, bytes);
    }

    const outcome = await store.collect((candidates) => {
      expect([...candidates].sort()).toEqual([live.hash, orphan.hash].sort());
      return Promise.resolve(answered([live.hash]));
    });

    expect(outcome).toEqual({ kind: "collected", hashes: [orphan.hash] });
    expect((await readdir(directory)).sort()).toEqual(
      [live.hash, stored.hash].sort(),
    );
  });

  it("collects nothing when no window could answer", async () => {
    const orphan = image("orphan");
    const store = await openStore(noRoots);
    await store.put(orphan.hash, orphan.bytes);

    const outcome = await store.collect(() => Promise.resolve(null));

    expect(outcome).toEqual({ kind: "held", reason: "poll incomplete" });
    expect(await store.get(orphan.hash)).not.toBeNull();
  });

  it("collects nothing while a persisted root source cannot be read", async () => {
    const orphan = image("orphan");
    const store = await openStore(() => {
      throw new Error("desktop-windows.json unread");
    });
    await store.put(orphan.hash, orphan.bytes);

    const poll = vi.fn(rootsNothing);
    const outcome = await store.collect(poll);

    expect(outcome).toEqual({ kind: "held", reason: "roots unreadable" });
    expect(poll).not.toHaveBeenCalled();
    expect(await store.get(orphan.hash)).not.toBeNull();
  });

  it("keeps an image read while the windows were being asked", async () => {
    const orphan = image("orphan");
    const store = await openStore(noRoots);
    await store.put(orphan.hash, orphan.bytes);

    const outcome = await store.collect(async () => {
      await store.get(orphan.hash);
      return answered([]);
    });

    expect(outcome).toEqual({ kind: "collected", hashes: [] });
    expect(await store.get(orphan.hash)).not.toBeNull();
  });

  it("keeps an image a read reaches as the decision renames it", async () => {
    const orphan = image("orphan");
    const store = await openStore(noRoots);
    await store.put(orphan.hash, orphan.bytes);
    let read: Promise<Uint8Array | null> | null = null;

    const outcome = await store.collect(() => {
      // Answered, and read in the same turn: the read is in flight when the
      // decision starts renaming.
      read = store.get(orphan.hash);
      return Promise.resolve(answered([]));
    });

    expect(outcome).toEqual({ kind: "collected", hashes: [] });
    expect(await read).toEqual(Buffer.from(orphan.bytes));
    expect(await readdir(directory)).toEqual([orphan.hash]);
  });

  it("stops deciding once a document it did not ask appears", async () => {
    const first = image("first");
    const second = image("second");
    const store = await openStore(noRoots);
    await store.put(first.hash, first.bytes);
    await store.put(second.hash, second.bytes);
    let decisions = 0;

    const outcome = await store.collect(() =>
      Promise.resolve({
        rooted: new Set<string>(),
        // A window registers after the first rename.
        current: () => {
          decisions += 1;
          return decisions === 1;
        },
      }),
    );

    expect(outcome.kind).toBe("collected");
    expect(outcome.kind === "collected" && outcome.hashes.length).toBe(1);
    expect(await store.list()).toHaveLength(1);
  });

  it("decides nothing for a pass a clear overtook", async () => {
    const orphan = image("orphan");
    const store = await openStore(noRoots);
    await store.put(orphan.hash, orphan.bytes);

    const outcome = await store.collect(async () => {
      await store.clear();
      await store.put(orphan.hash, orphan.bytes);
      return answered([]);
    });

    expect(outcome).toEqual({ kind: "held", reason: "cleared" });
    expect(await store.get(orphan.hash)).not.toBeNull();
  });

  it("puts back an image a crash left set aside, unless a put rewrote it", async () => {
    const aside = image("aside");
    const rewritten = image("rewritten");
    await openStore(noRoots);
    await writeFile(join(directory, `${aside.hash}.collecting`), aside.bytes);
    await writeFile(join(directory, rewritten.hash), rewritten.bytes);
    await writeFile(
      join(directory, `${rewritten.hash}.collecting`),
      rewritten.bytes,
    );

    const reopened = await openStore(noRoots);

    expect((await readdir(directory)).sort()).toEqual(
      [aside.hash, rewritten.hash].sort(),
    );
    expect(await reopened.get(aside.hash)).toEqual(Buffer.from(aside.bytes));
  });

  it("clear deletes every image and the import record", async () => {
    const pasted = image("pasted");
    const store = await openStore(noRoots);
    await store.put(pasted.hash, pasted.bytes);
    await store.markImported("window-1");

    await store.clear();

    expect(await readdir(directory)).toEqual([]);
    expect(await store.importedPartitions()).toEqual([]);
  });

  it("records an imported partition durably", async () => {
    await (await openStore(noRoots)).markImported("window-1");

    expect(await (await openStore(noRoots)).importedPartitions()).toEqual([
      "window-1",
    ]);
  });
});

describe("hexHashesIn", () => {
  it("finds a hash at any depth, in keys and inside longer strings", () => {
    const a = image("a").hash;
    const b = image("b").hash;
    const c = image("c").hash;
    const found = new Set<string>();

    hexHashesIn(
      {
        landingDrafts: [{ content: { attrs: { hash: a } } }],
        [b]: true,
        canvas: `traycer-image://${c}`,
      },
      found,
    );

    expect([...found].sort()).toEqual([a, b, c].sort());
  });
});
