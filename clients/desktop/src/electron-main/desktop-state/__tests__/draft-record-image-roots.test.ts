import type { LegacyFamilyApplier } from "../desktop-state-service";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/draft-entry-operations";
import {
  DraftImageStore,
  type DraftImageRootPoll,
} from "../../draft-images/draft-image-store";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../desktop-state-service";
import { draftRecordImageRoots } from "../draft-record-image-roots";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  RecordingLogger,
} from "./desktop-state-test-support";

const START_MS = 1_700_000_000_000;
/** No live window roots anything: only persisted roots keep an image. */
const noWindowRoots: DraftImageRootPoll = () =>
  Promise.resolve({ rooted: new Set(), current: () => true });

let root: string;
let stateDirectory: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "draft-record-roots-"));
  stateDirectory = join(root, "desktop-state");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function image(text: string): { hash: string; bytes: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  return { hash: createHash("sha256").update(bytes).digest("hex"), bytes };
}

function service(fs: DesktopStateFs): DesktopStateService {
  return new DesktopStateService({
    directory: stateDirectory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock: new FakeClock(START_MS),
    logger: new RecordingLogger(),
  });
}

/** The image store as startup wires it: the draft records are a persisted root source. */
async function imageStoreOver(
  state: DesktopStateService,
): Promise<DraftImageStore> {
  const store = new DraftImageStore({
    directory: join(stateDirectory, "draft-images"),
    logger: { info: vi.fn(), warn: vi.fn() },
    ledger: state,
    clock: new FakeClock(START_MS),
  });
  store.registerPersistedImageRootSource(() => draftRecordImageRoots(state));
  await store.load();
  return store;
}

/** A window's first open after main has loaded its persisted records. */
async function openWindow(state: DesktopStateService): Promise<void> {
  await state.open({
    requestId: "open",
    importReport: { kind: "complete", values: {} },
  });
}

/** A bot-box record in the versioned file format the startup reader loads. */
async function seedBotBoxDraft(hash: string): Promise<void> {
  const route = DESKTOP_STATE_ROUTES.find(
    ({ key }) => key === BOT_BOX_DRAFTS_ROUTE_KEY,
  );
  if (route === undefined) throw new Error("bot-box draft route is missing");
  await mkdir(stateDirectory, { recursive: true });
  const body = {
    version: 1,
    state: {
      accounts: {
        "account-a": {
          threadBoxes: {
            "bot-1": {
              "anchor-1": JSON.stringify({
                text: "",
                content: {
                  type: "doc",
                  content: [
                    {
                      type: "imageAttachment",
                      attrs: { hash, partition: "w1" },
                    },
                  ],
                },
                seedId: 0,
                replyTo: null,
              }),
            },
          },
        },
      },
    },
  };
  await writeFile(
    join(stateDirectory, `${route.file}.json`),
    `${JSON.stringify(
      {
        formatVersion: 1,
        generation: 1,
        body,
      },
      null,
      2,
    )}\n`,
  );
}

describe("draft images the draft records name", () => {
  it("keeps an image only a draft record names, and collects one nothing names", async () => {
    const named = image("named by a bot draft");
    const orphan = image("named by nothing");
    await seedBotBoxDraft(named.hash);
    const state = service(nodeDesktopStateFs);
    await state.load();
    await openWindow(state);
    const images = await imageStoreOver(state);
    await images.put(named.hash, named.bytes, 0);
    await images.put(orphan.hash, orphan.bytes, 0);
    expect(await images.collect(noWindowRoots)).toEqual({
      kind: "collected",
      hashes: [orphan.hash],
    });
    expect((await images.get(named.hash)).bytes).toEqual(
      Buffer.from(named.bytes),
    );
  });

  it("collects nothing while the draft records cannot be read", async () => {
    const named = image("named by a bot draft");
    await seedBotBoxDraft(named.hash);
    const seeded = service(nodeDesktopStateFs);
    await seeded.load();
    await openWindow(seeded);
    const images = await imageStoreOver(seeded);
    await images.put(named.hash, named.bytes, 0);
    // The next launch cannot read the import ledger, so it holds every record.
    const control = new FsControl();
    control.readFileError = (path) => {
      if (basename(path) !== "import.json") return null;
      const error: NodeJS.ErrnoException = new Error("EIO");
      error.code = "EIO";
      return error;
    };
    const held = service(createTrackedFs(control));
    await held.load();
    await openWindow(held);
    const relaunched = await imageStoreOver(held);

    expect(await relaunched.collect(noWindowRoots)).toEqual({
      kind: "held",
      reason: "ledger unread",
    });
    expect(await readdir(join(stateDirectory, "draft-images"))).toContain(
      named.hash,
    );
  });

  it("keeps an image only a pending stash stage names, after a relaunch before its apply", async () => {
    const staged = image("named by a staged stash row");
    // The apply waits, as it does while main cannot read its deliveries.
    const held: LegacyFamilyApplier = {
      prepare: (batch) => Promise.resolve(batch),
      apply: () =>
        Promise.reject(new Error("the landing deliveries are not read")),
    };
    const first = service(nodeDesktopStateFs);
    first.registerLegacyFamily("stash", held);
    await first.load();
    await first.recoverLegacy();
    const images = await imageStoreOver(first);
    await images.put(staged.hash, staged.bytes, 0);
    expect(
      await first.importLegacy({
        family: "stash",
        scan: {
          kind: "complete",
          batch: {
            windowId: "w1",
            rows: [
              {
                id: "stash-a",
                content: {
                  type: "doc",
                  content: [
                    { type: "imageAttachment", attrs: { hash: staged.hash } },
                  ],
                },
                selection: null,
                lastTouchedAt: 0,
                settings: null,
                runSettingsKey: null,
                workspace: null,
                closed: null,
              },
            ],
          },
        },
      }),
    ).toEqual({ kind: "unsettled" });

    const next = service(nodeDesktopStateFs);
    next.registerLegacyFamily("stash", held);
    await next.load();
    await next.recoverLegacy();
    await openWindow(next);
    const relaunched = await imageStoreOver(next);
    expect(await relaunched.collect(noWindowRoots)).toEqual({
      kind: "collected",
      hashes: [],
    });
    expect((await relaunched.get(staged.hash)).bytes).toEqual(
      Buffer.from(staged.bytes),
    );
  });

  it("collects nothing before the draft records have loaded", async () => {
    const state = service(nodeDesktopStateFs);
    const images = await imageStoreOver(state);

    expect(await images.collect(noWindowRoots)).toEqual({
      kind: "held",
      reason: "ledger unread",
    });
  });
});
