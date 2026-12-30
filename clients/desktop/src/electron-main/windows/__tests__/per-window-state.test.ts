import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
} from "../../../ipc-contracts/window-types";
import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { parsePerWindowStatePatch } from "../../ipc/ipc-parsers";
import * as durableFile from "../../app/durable-file-write";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { FakeClock } from "../../desktop-state/__tests__/desktop-state-test-support";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import {
  LANDING_SENDS_FILE_NAME,
  LandingSendStore,
} from "../../desktop-state/landing-send-store";
import { nodeUndeliveredSendsFs } from "../../desktop-state/undelivered-sends-store";
import {
  landingTiming,
  LandingWriteTiming,
} from "../../desktop-state/landing-write-timing";
import {
  DesktopStateStore,
  type PendingLandingReturnLookup,
} from "../desktop-state-store";
import { EpicWindowOwnership } from "../epic-window-ownership";
import {
  createEmptyPerWindowSnapshot,
  PerWindowState,
  type PerWindowStateChange,
} from "../per-window-state";
import { landingStagingShown } from "../landing-staging-shown";
import { landingDraftIntroSchema } from "@traycer-clients/shared/landing-draft-intro";
import { parseJsonValue } from "../../../ipc-contracts/window-state-parsers";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";

const logger = {
  warn: vi.fn(),
  error: vi.fn(),
};

const DRAFT_SETTINGS_PAYLOAD = {
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
} as const;

// Every case drives real, fsynced state-file writes; under a loaded machine
// that disk work alone can pass the default 5 s. Cases await each write's own
// completion, so this budget bounds disk time and is never a wait.
vi.setConfig({ testTimeout: 30_000 });

let tempDir: string;

let retirementRun: Promise<void> | null = null;

beforeEach(async ({ signal }) => {
  const directory = await mkdtemp(join(tmpdir(), "traycer-desktop-state-"));
  signal.throwIfAborted();
  tempDir = directory;
  logger.warn.mockClear();
  logger.error.mockClear();
  return async () => {
    const work = retirementRun;
    retirementRun = null;
    if (work !== null) {
      // A timeout can start cleanup before acquisition or the body unwinds.
      const passed = await work.then(
        () => true,
        () => false,
      );
      if (!passed || signal.aborted) return;
    }
    await rm(directory, { recursive: true, force: true });
  };
});

describe("PerWindowState + EpicWindowOwnership persistence", () => {
  async function openReturnWindows(
    input: string | { filePath: string; signal: AbortSignal },
  ) {
    const filePath = typeof input === "string" ? input : input.filePath;
    const signal = typeof input === "string" ? null : input.signal;
    signal?.throwIfAborted();
    const session = new DesktopAuthSession();
    session.setVerified(
      {
        status: "signed-in",
        token: "synthetic-alice",
        profile: {
          userId: "alice",
          userName: "Alice",
          email: "alice@example.test",
        },
        credentialVersion: 0,
      },
      session.beginSet(),
    );
    const accounts = new DesktopStateAdmissions(session);
    const options = {
      directory: join(dirname(filePath), "preferences"),
      clock: systemDesktopStateClock,
      logger: { ...logger, info: vi.fn() },
    };
    const preferences = new DesktopStateService({
      ...options,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
    });
    const store = new DesktopStateStore({ filePath, logger });
    const dispose = [() => accounts.dispose()];
    const errors: unknown[] = [];
    const stop = () => {
      for (const release of dispose.splice(0).reverse()) {
        try {
          release();
        } catch (error) {
          errors.push(error);
        }
      }
    };
    const close = async () => {
      signal?.removeEventListener("abort", stop);
      stop();
      for (const service of [store, preferences]) {
        try {
          await service.flush();
        } catch (error) {
          errors.push(error);
        }
      }
      if (
        signal !== null &&
        (!store.isDrained() ||
          !preferences.isDrained() ||
          preferences.unsavedStores().length !== 0)
      )
        errors.push(new Error("staged retirement writes still outstanding"));
      if (errors.length > 0)
        throw new AggregateError(errors, "return window cleanup incomplete");
    };
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await preferences.load();
      signal?.throwIfAborted();
      await store.load();
      signal?.throwIfAborted();
      dispose.push(store.bindClearFence(preferences));
      const windows = new PerWindowState(store);
      dispose.push(windows.followAccounts(accounts));
      const sendFs = { ...nodeUndeliveredSendsFs };
      const retryClock = signal === null ? null : new FakeClock(1);
      const sends = new LandingSendStore({
        ...options,
        clock: retryClock ?? options.clock,
        fs: sendFs,
        ledger: preferences,
      });
      dispose.push(() => sends.dispose());
      windows.followAcceptedClear(() => preferences.publishedClearRevision());
      windows.bindDeliveredLandingDrafts(sends);
      const bind = async (windowId: string) => {
        signal?.throwIfAborted();
        const { admissionId } = accounts.current();
        expect(accounts.bind(windowId, admissionId, "alice", 0)).toBe(true);
        expect(
          await windows.bindLandingAccount(windowId, "alice", admissionId),
        ).toBe(true);
        signal?.throwIfAborted();
      };
      return {
        accounts,
        bind,
        close,
        logger: options.logger,
        preferences,
        retryClock,
        sendFs,
        sends,
        session,
        store,
        windows,
      };
    } catch (error) {
      try {
        await close();
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          "return window setup and cleanup failed",
        );
      }
      throw error;
    }
  }

  it("checks a pending return against the saved owner before a sibling binds and after a move", async () => {
    const filePath = join(tempDir, "desktop-windows.json");
    const draft = {
      id: "returned",
      content: { type: "doc", content: [{ type: "paragraph" }] },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: true,
    };
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    await seed.mountLandingAccount(
      credentialAccountHash("alice"),
      () => true,
      () => true,
    );
    await seed.setWindowSnapshots(
      { owner: { ...createEmptyPerWindowSnapshot(), landingDrafts: [draft] } },
      [],
      null,
    );
    await seed.flush();

    const { accounts, bind, close, preferences, sends, store, windows } =
      await openReturnWindows(filePath);
    const matches = (
      saved: PerWindowLandingDraft,
      live: PerWindowLandingDraft,
    ) =>
      saved.closed === true &&
      isDeepStrictEqual(saved.content, draft.content) &&
      isDeepStrictEqual(saved, live);
    const check = (accountId: string) =>
      windows.checkPendingLandingReturn(
        "reader",
        accountId,
        0,
        draft.id,
        matches,
      );
    try {
      await bind("reader");
      expect(check("alice").kind).toBe("held");
      sends.load();
      await store.flush();
      expect(windows.get("owner").landingDrafts).toEqual([]);
      expect(check("alice")).toEqual({
        kind: "match",
        windowId: "owner",
        ownershipEpoch: null,
      });
      const notice = vi.fn();
      windows.on("change", notice);
      try {
        expect(
          windows.restorePendingLandingReturn(
            "reader",
            "alice",
            0,
            "owner",
            draft,
          ),
        ).toBe(true);
        expect(notice).not.toHaveBeenCalled();
      } finally {
        windows.off("change", notice);
      }
      expect(check("bob").kind).toBe("held");
      accounts.forgetWindow("reader");
      expect(check("alice").kind).toBe("held");
      await bind("reader");
      await bind("owner");
      const move = windows.moveLandingDraft("owner", "reader", draft.id);
      if (move === null) throw new Error("expected draft move");
      await move.accepted;
      await store.flush();
      const opened = windows.get("reader").landingDrafts[0];
      if (opened === undefined) throw new Error("missing moved draft");
      expect(opened.closed).toBe(false);
      expect(
        windows.restorePendingLandingReturn(
          "reader",
          "alice",
          0,
          "reader",
          opened,
        ),
      ).toBe(false);
      expect(check("alice").kind).toBe("held");

      const rollback = windows.rollbackLandingDraftMove(move);
      if (rollback === null) throw new Error("expected draft rollback");
      await rollback;
      await store.flush();
      const restored = windows.get("owner").landingDrafts[0];
      if (restored?.ownershipEpoch === undefined)
        throw new Error("missing rollback epoch");
      const beforeReset = check("alice");
      expect(beforeReset).toEqual({
        kind: "match",
        windowId: "owner",
        ownershipEpoch: restored.ownershipEpoch,
      });

      accounts.renewCurrentAccount();
      await bind("reader");
      expect(store.lookupPendingLandingReturn("alice", draft.id)).toEqual({
        kind: "saved",
        windowId: "owner",
        saved: restored,
        live: restored,
      });
      expect(check("alice").kind).toBe("held");
      await bind("owner");
      expect(check("alice")).toEqual(beforeReset);

      await preferences.clear({ requestId: "clear-after-return" });
      expect(check("alice").kind).toBe("held");
      expect(windows.get("owner").landingDrafts).toEqual([]);
    } finally {
      await close();
    }
  });

  describe("closing an authored landing draft", () => {
    const text = (value: string) => ({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: value }] },
      ],
    });
    const original = {
      ...pendingReturnDraft("shared"),
      closed: false,
      mirrorHostId: "host",
      content: text("fix"),
    };
    const target = {
      kind: "new",
      configuration: { kind: "personal" },
      name: "sandbox",
      wakeString: null,
      shape: {
        os: "linux",
        region: "us",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        idleMinutes: 30,
        destroyAfterRestingMinutes: null,
      },
    };
    const edited = {
      ...original,
      content: text("fix login today"),
      authoredDigest: "b".repeat(64),
      localContentEditId: "acknowledged",
      lastTouchedAt: 2,
    };
    function retire(
      windows: PerWindowState,
      sends: LandingSendStore,
      admission: number,
      writer: PerWindowLandingDraft,
    ) {
      const id = writer.id;
      return sends.call(
        {
          kind: "retire-draft",
          draftId: id,
          clearRevision: 0,
          hostDeleted: false,
          hostDelivered: true,
          deleteTarget: { hostId: "host", accountId: "alice" },
          confirmedAccountId: "alice",
          confirmedSource: {
            kind: "row",
            submittedFingerprint: landingSiblingFingerprint(writer),
            clearRevision: 0,
            writeAdmissionId: admission,
            ownershipEpoch: null,
          },
        },
        "writer",
        {
          canRetireConfirmed: (draft, account, source) =>
            windows.canRetireConfirmedLandingDraft(
              "writer",
              draft,
              account,
              source,
            ),
        },
      );
    }

    async function pair(path: string, signal: AbortSignal, bindPeer: boolean) {
      const world = await openReturnWindows({ filePath: path, signal });
      const { windows, accounts, sends, bind, session } = world;
      const admission = accounts.current().admissionId;
      sends.bindDraftAccountSession(session);
      sends.load();
      await bind("writer");
      if (bindPeer) await bind("peer");
      const create = (windowId: string, draft: PerWindowLandingDraft) =>
        windows.update(windowId, {
          landingAdmissionId: admission,
          landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
        });
      const set = (sequence: number, row: PerWindowLandingDraft) =>
        windows.update("peer", {
          landingAdmissionId: admission,
          landingDraftEdits: [
            {
              kind: "set",
              draftId: row.id,
              ownershipEpoch: null,
              clearRevision: 0,
              siblingSequence: sequence,
              siblingDraft: row,
              fields: {
                content: row.content,
                authoredDigest: row.authoredDigest ?? null,
                localContentEdit: true,
                localContentEditId: row.localContentEditId,
              },
            },
          ],
        });
      return { ...world, admission, create, set };
    }

    it.for([
      "ordinary",
      "sandbox",
      "bind during retirement",
      "authored create",
      "sandbox authored create",
    ])(
      "saves a sibling edit when the first projection follows Send (%s)",
      async (lane, { signal }) => {
        const path = join(tempDir, "first.json");
        const late = lane === "bind during retirement";
        const sandbox = lane.startsWith("sandbox");
        const { windows, sends, admission, create, set, bind, store, close } =
          await pair(path, signal, !late);
        const { id } = original;
        try {
          await create("writer", original);
          await store.flush();
          const removed: string[] = [];
          windows.on("change", ({ windowId, snapshot }) => {
            if (windowId === "peer")
              removed.push(...(snapshot.landingDraftsRemoved ?? []));
          });
          if (sandbox) {
            windows.bindPendingLandingSource(
              (_w, _a, _c, draft) => draft === id,
            );
            expect(
              await windows.removeStagedLandingDraft(
                "pending",
                "writer",
                "alice",
                admission,
                0,
                original,
                () => true,
              ),
            ).toBe(true);
          } else {
            expect(
              retire(windows, sends, admission, original).response.kind,
            ).toBe("draft-retired");
            if (late) await bind("peer");
            await windows.removeDeliveredLandingDraft(id, "writer");
          }
          const read = () =>
            sends.call({ kind: "landing-sibling", draftId: id }, "peer", {})
              .response;
          expect(read()).toMatchObject({
            recovery: { kept: false, savedEditId: null },
          });
          expect(removed).toContain(id);
          if (lane.endsWith("authored create")) {
            await create("peer", edited);
          } else {
            await create("peer", { ...original, closedOnThisDevice: true });
            expect(windows.get("peer").landingDrafts).toEqual([]);
            const ack = await set(1, edited);
            expect(ack.landingSiblingSaves).toMatchObject([
              { draftId: id, sequence: 1, editId: edited.localContentEditId },
            ]);
          }
          const rows = windows.get("peer").landingDrafts;
          expect(rows.map((row) => row.content)).toEqual([edited.content]);
          expect(rows[0]?.id).not.toBe(id);
          expect(read()).toMatchObject({
            recovery: { kept: true, successorId: rows[0]?.id },
          });
        } finally {
          await close();
        }
        const cold = await pair(path, signal, true);
        try {
          expect(
            cold.windows.get("peer").landingDrafts.map((row) => row.content),
          ).toEqual([edited.content]);
        } finally {
          await cold.close();
        }
      },
    );

    it("replays the retirement when a peer first bound during the failed ledger write", async ({
      signal,
    }) => {
      const path = join(tempDir, "unplanned.json");
      const world = await pair(path, signal, false);
      const { windows, store, admission, create, sends, retryClock } = world;
      try {
        if (!retryClock) throw new Error("missing clock");
        await create("writer", original);
        await store.flush();
        const rename = vi
          .spyOn(world.sendFs, "rename")
          .mockImplementationOnce(() => {
            throw new Error("disk");
          });
        try {
          expect(
            retire(windows, sends, admission, original).response.kind,
          ).toBe("unavailable");
        } finally {
          rename.mockRestore();
        }
        await world.bind("peer");
        await create("peer", edited);
        await store.flush();
        retryClock.advance(1000);
        expect(sends.retiredState(original.id)).toBe("retired");
        // Stop between ledger commit and the window-file rewrite.
        expect(store.getWindowSnapshots().peer?.landingDrafts[0]?.id).toBe(
          original.id,
        );
      } finally {
        await world.close();
      }
      const cold = await pair(path, signal, true);
      try {
        const rows = cold.windows.get("peer").landingDrafts;
        expect(rows).toMatchObject([{ content: edited.content }]);
        expect(rows[0]?.id).not.toBe(original.id);
        expect(rows[0]?.keptSource).toEqual({
          draftId: original.id,
          digest: edited.authoredDigest,
        });
        expect(cold.windows.get("writer").landingDrafts).toEqual([]);
      } finally {
        await cold.close();
      }
    });

    it("keeps the original copy and last seven distinct redirects across restart", async ({
      signal,
    }) => {
      const path = join(tempDir, "redirected.json");
      const world = await pair(path, signal, true);
      const { windows, sends, admission, create, set, store } = world;
      const digest = (n: number) => n.toString(16).repeat(64);
      const expected = {
        draftId: original.id,
        digest: digest(4),
        earlier: [11, 3, 5, 6, 7, 8, 9].map(digest),
      };
      try {
        await create("writer", original);
        await create("peer", edited);
        await store.flush();
        expect(retire(windows, sends, admission, original).response.kind).toBe(
          "draft-retired",
        );
        await windows.removeDeliveredLandingDraft(original.id, "writer");
        for (const [i, n] of [1, 2, 3, 4, 5, 6, 7, 8, 9, 4].entries()) {
          await set(i + 1, {
            ...edited,
            content: text(String(n)),
            authoredDigest: digest(n),
            localContentEditId: "late-" + i,
          });
        }
        const kept = windows.get("peer").landingDrafts[0];
        if (!kept) throw new Error("missing sibling");
        expect(kept.keptSource).toEqual(expected);
        await set(11, {
          ...kept,
          content: text("direct edit"),
          authoredDigest: digest(0),
          localContentEditId: "direct",
        });
        await store.flush();
        expect(windows.get("peer").landingDrafts[0]).toMatchObject({
          keptSource: expected,
          content: text("direct edit"),
        });
      } finally {
        await world.close();
      }
      const cold = await pair(path, signal, true);
      try {
        expect(cold.windows.get("peer").landingDrafts[0]?.keptSource).toEqual(
          expected,
        );
      } finally {
        await cold.close();
      }
    });

    const orders = [0, 1, 2].flatMap((failures) =>
      (["absent", "mirror", "typed"] as const).flatMap((initial) =>
        (["before", "during", "after"] as const).map((when) => ({
          failures,
          initial,
          when,
        })),
      ),
    );
    it.for(orders)(
      "keeps the actual sibling at prune ($failures failures, $initial, write $when)",
      async ({ failures, initial, when }, { signal }) => {
        const path = join(tempDir, "prune.json");
        const world = await pair(path, signal, true);
        const { windows, store, admission, create, set, sends, retryClock } =
          world;
        const { id } = original;
        const mirror = { ...original, closedOnThisDevice: true as const };
        const write = async () => {
          if (initial === "absent")
            await create("peer", { ...edited, localContentEdit: true });
          else await set(1, edited);
          await store.flush();
        };
        try {
          if (!retryClock) throw new Error("missing clock");
          await create("writer", original);
          if (initial !== "absent")
            await create(
              "peer",
              initial === "mirror"
                ? mirror
                : {
                    ...edited,
                    authoredDigest: "a".repeat(64),
                    content: text("first"),
                    localContentEditId: "first",
                  },
            );
          if (when === "before") await write();
          await store.flush();
          let committed: Promise<void> | undefined;
          sends.onRetirementRetryCommitted((draft, writer) => {
            committed = windows.removeDeliveredLandingDraft(draft, writer);
          });
          const rename = vi.spyOn(world.sendFs, "rename");
          try {
            for (let i = 0; i < failures; i++)
              rename.mockImplementationOnce(() => {
                throw new Error("disk");
              });
            expect(
              retire(windows, sends, admission, original).response.kind,
            ).toBe(failures ? "unavailable" : "draft-retired");
            if (when === "during") await write();
            if (failures) {
              retryClock.advance(1000);
              if (failures === 2) retryClock.advance(2000);
              expect(committed).toBeDefined();
              await committed;
            } else await windows.removeDeliveredLandingDraft(id, "writer");
          } finally {
            rename.mockRestore();
          }
          if (when === "after") await write();
          await store.flush();
          const rows = windows.get("peer").landingDrafts;
          expect(rows).toMatchObject([{ content: edited.content }]);
          expect(rows[0]?.keptSource).toEqual({
            draftId: id,
            digest: edited.authoredDigest,
            ...(initial === "typed" &&
            (when === "after" || (failures === 0 && when === "during"))
              ? { earlier: ["a".repeat(64)] }
              : {}),
          });
          expect(
            sends.call({ kind: "landing-sibling", draftId: id }, "peer", {})
              .response,
          ).toMatchObject({
            recovery: {
              kept: true,
              successorId: rows[0]?.id,
              savedEditId: edited.localContentEditId,
            },
          });
        } finally {
          await world.close();
        }
        const cold = await pair(path, signal, true);
        try {
          const rows = cold.windows.get("peer").landingDrafts;
          expect(rows).toMatchObject([{ content: edited.content }]);
          expect(rows[0]?.id).not.toBe(id);
        } finally {
          await cold.close();
        }
      },
    );

    it.for([1, 2])(
      "continues the actual sibling edit after %i failed retirement writes",
      async (failures, { signal }) => {
        const path = join(tempDir, "retry.json");
        const world = await pair(path, signal, true);
        const { windows, store, admission, create, set, sends, retryClock } =
          world;
        const { id } = original;
        try {
          if (!retryClock) throw new Error("no retry clock");
          await create("peer", { ...original, localContentEditId: "initial" });
          await create("writer", original);
          await store.flush();
          let committed: Promise<void> | undefined;
          sends.onRetirementRetryCommitted((draft, writer) => {
            committed = windows.removeDeliveredLandingDraft(draft, writer);
          });
          const rename = vi.spyOn(world.sendFs, "rename");
          for (let i = 0; i < failures; i++)
            rename.mockImplementationOnce(() => {
              throw new Error("disk");
            });
          try {
            expect(
              retire(windows, sends, admission, original).response.kind,
            ).toBe("unavailable");
            expect(sends.retiredState(id)).toBe("unknown");
            const early = {
              ...edited,
              localContentEditId: "first",
              content: text("first late"),
            };
            await set(1, early);
            retryClock.advance(1000);
            if (failures === 2) {
              expect(sends.retiredState(id)).toBe("unknown");
              retryClock.advance(2000);
            }
            expect(committed).toBeDefined();
            await committed;
            expect(windows.get("peer").landingDrafts).toMatchObject([
              { content: early.content },
            ]);
          } finally {
            rename.mockRestore();
          }
          const receipt = await set(2, edited);
          const [copy] = windows.get("peer").landingDrafts;
          expect(copy?.content).toEqual(edited.content);
          expect(receipt.landingSiblingSaves).toEqual([
            {
              draftId: id,
              successorId: copy?.id,
              sequence: 2,
              editId: edited.localContentEditId,
            },
          ]);
          expect((await set(2, edited)).landingSiblingSaves).toEqual(
            receipt.landingSiblingSaves,
          );
        } finally {
          await world.close();
        }
      },
    );

    it("keeps the original edit on a closing copy collision after the recipient edits the first copy", async ({
      signal,
    }) => {
      const world = await pair(join(tempDir, "collision.json"), signal, true);
      const { windows, store, admission, create, bind } = world;
      try {
        await create("writer", original);
        await create("peer", edited);
        windows.closeWindow("peer", ["writer"]);
        await store.flush();
        const saved = windows
          .get("writer")
          .landingDrafts.find((d) => d.id !== original.id);
        if (!saved) throw new Error("missing first copy");
        const newer = text("recipient edit");
        await windows.update("writer", {
          landingAdmissionId: admission,
          landingDraftEdits: [
            {
              kind: "set",
              draftId: saved.id,
              ownershipEpoch: null,
              clearRevision: 0,
              fields: { content: newer, localContentEditId: "newer" },
            },
          ],
        });
        // An interrupted handoff can bring back the exact source twice.
        for (let replay = 0; replay < 2; replay++) {
          await bind("peer");
          await create("peer", edited);
          windows.closeWindow("peer", ["writer"]);
          await store.flush();
          expect(
            windows.get("writer").landingDrafts.map((d) => d.content),
          ).toEqual([original.content, newer, edited.content]);
        }
      } finally {
        await world.close();
      }
    });

    it.for(["live", "restart"])(
      "keeps both edits when a refused stage is relisted before another send (%s)",
      async (lane, { signal }) => {
        const path = join(tempDir, "relist.json");
        let world = await pair(path, signal, true);
        const second = {
          ...edited,
          localContentEditId: "second",
          content: text("second independent body"),
        };
        const { id } = original;
        try {
          await world.create("peer", edited);
          await world.create("writer", original);
          await world.store.flush();
          expect(
            await world.windows.removeStagedLandingDraft(
              "pending",
              "writer",
              "alice",
              world.admission,
              0,
              original,
              () => true,
            ),
          ).toBe(true);
          expect(world.sends.retiredState(id)).toBe("live");
          const firstCopy = world.windows.get("peer").landingDrafts[0];
          expect(firstCopy?.content).toEqual(edited.content);
          if (lane === "restart") {
            await world.close();
            world = await pair(path, signal, true);
          }
          await world.create("peer", { ...original, closedOnThisDevice: true });
          await world.create("writer", original);
          await world.set(1, second);
          await world.store.flush();
          const { sends, windows, admission } = world;
          expect(
            retire(windows, sends, admission, original).response.kind,
          ).toBe("draft-retired");
          // A replay before the window write must keep the ledger's reservation.
          const recovery = () =>
            sends.call({ kind: "landing-sibling", draftId: id }, "peer", {})
              .response;
          const decision = recovery();
          retire(windows, sends, admission, original);
          expect(recovery()).toEqual(decision);
          await windows.removeDeliveredLandingDraft(id, "writer");
          const copies = windows.get("peer").landingDrafts;
          expect(recovery()).toMatchObject({
            recovery: { kept: true, successorId: copies[1]?.id },
          });
          expect(copies.map((d) => d.content)).toEqual([
            edited.content,
            second.content,
          ]);
          expect(copies[0]?.id).toBe(firstCopy?.id);
          expect(copies[1]?.id).not.toBe(firstCopy?.id);
          expect(copies[1]?.id).not.toBe(id);
        } finally {
          await world.close();
        }
      },
    );

    it.each([
      "ordinary",
      "sandbox",
      "equal",
      "ahead",
      "retyped",
      "notice retry",
      "unbound ordinary",
      "unbound sandbox",
      "unbound asleep ordinary",
      "unbound asleep sandbox",
      "unbound mirror ordinary",
      "unbound mirror sandbox",
      "late moved",
      "late ordinary",
      "late sandbox",
      "independent",
      "restart",
    ] as const)("protects an open sibling at Send (%s)", async (lane) => {
      const path = join(tempDir, "open.json");
      const unbound = lane.startsWith("unbound");
      const mirror = lane.startsWith("unbound mirror");
      const asleep = lane.startsWith("unbound asleep");
      if (unbound) {
        const seed = new DesktopStateStore({ filePath: path, logger });
        await seed.load();
        await seed.mountLandingAccount(
          credentialAccountHash("alice"),
          () => true,
          () => true,
        );
        await seed.setWindowSnapshots(
          {
            writer: {
              ...createEmptyPerWindowSnapshot(),
              landingDrafts: [original],
            },
            peer: {
              ...createEmptyPerWindowSnapshot(),
              landingDrafts: [mirror ? original : edited],
            },
          },
          [],
          null,
        );
        await seed.flush();
      }
      const first = await openReturnWindows(path);
      const { windows, sends, store, bind, accounts } = first;
      const admission = accounts.current().admissionId;
      const id = original.id;
      const late = lane.startsWith("late");
      const keep = !mirror && lane !== "ahead" && lane !== "equal";
      const earlier = { ...original, localContentEditId: "earlier" };
      const write = async (windowId: string, draft: PerWindowLandingDraft) => {
        await windows.update(windowId, {
          landingAdmissionId: admission,
          landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
        });
      };
      const change = async (windowId: string, row: PerWindowLandingDraft) => {
        await windows.update(windowId, {
          landingAdmissionId: admission,
          landingDraftEdits: [
            {
              kind: "set",
              draftId: id,
              clearRevision: 0,
              ownershipEpoch: null,
              fields: {
                content: row.content,
                localContentEditId: row.localContentEditId,
              },
            },
          ],
        });
      };
      const typing = lane === "ahead" || lane === "retyped";
      const sibling = late || typing || lane === "equal" ? earlier : edited;
      try {
        sends.bindDraftAccountSession(first.session);
        sends.load();
        await bind("writer");
        if (!unbound) {
          await bind("peer");
          await write("peer", sibling);
          await write("writer", original);
        } else {
          expect(
            store.getWindowSnapshots().peer?.landingDrafts[0]?.content,
          ).toEqual(mirror ? original.content : edited.content);
          expect(windows.get("peer").landingDrafts).toEqual([]);
        }
        if (typing) await change("writer", edited);
        if (lane === "independent") {
          await change("writer", edited);
          await change("peer", {
            ...edited,
            localContentEditId: "independent",
          });
        }
        if (lane === "retyped") {
          await change("peer", edited);
          await change("peer", {
            ...earlier,
            localContentEditId: "typed-again",
          });
        }
        await store.flush();
        const notices: string[] = [];
        windows.on("change", ({ windowId, snapshot }) => {
          if (windowId === "peer")
            notices.push(...(snapshot.landingDraftsRestored ?? []));
        });
        const writer = windows.get("writer").landingDrafts[0];
        if (!writer) throw new Error("writer missing");
        if (lane.endsWith("sandbox")) {
          expect(
            await windows.removeStagedLandingDraft(
              "pending",
              "writer",
              "alice",
              admission,
              0,
              writer,
              () => true,
            ),
          ).toBe(true);
          expect(
            await windows.retireStagedLandingSource(
              "writer",
              "alice",
              admission,
              "pending",
              {
                windowId: "writer",
                draftId: id,
                clearRevision: 0,
                ownershipEpoch: null,
              },
              "host",
              () => true,
            ),
          ).toBe(true);
        } else {
          const result = retire(windows, sends, admission, writer);
          expect(result.response.kind).toBe("draft-retired");
          if (lane === "notice retry") {
            const error = new Error("successor write failed");
            const fail = vi
              .spyOn(durableFile, "writeFileDurably")
              .mockRejectedValueOnce(error);
            try {
              await expect(
                windows.removeDeliveredLandingDraft(id, "writer"),
              ).rejects.toBe(error);
              expect(notices).toEqual([]);
            } finally {
              fail.mockRestore();
            }
            await store.flush();
            expect(notices).toEqual([windows.get("peer").landingDrafts[0]?.id]);
          } else if (lane !== "restart")
            await windows.removeDeliveredLandingDraft(id, "writer");
        }
        if (unbound) {
          await store.flush();
          expect(windows.get("peer").landingDrafts).toEqual([]);
          const saved = store.getWindowSnapshots().peer?.landingDrafts ?? [];
          expect(saved.map((row) => row.content)).toEqual(
            mirror ? [] : [edited.content],
          );
          if (!mirror)
            expect(
              store
                .getRestorableWindowEntries()
                .find((entry) => entry.windowId === "peer")?.snapshot
                .landingDrafts,
            ).toEqual(saved);
          if (!asleep) {
            await bind("peer");
            expect(
              sends.call({ kind: "landing-sibling", draftId: id }, "peer", {})
                .response,
            ).toEqual({ kind: "landing-sibling", recovery: null });
          }
        }
        if (lane !== "restart" && !asleep) {
          const copies = windows.get("peer").landingDrafts;
          expect(copies.map((row) => row.content)).toEqual(
            !late && keep ? [sibling.content] : [],
          );
          expect(copies.some((row) => row.id === id)).toBe(false);
          expect(windows.get("writer").landingDrafts).toEqual([]);
        }
        if (lane === "ordinary" || lane === "sandbox") {
          await windows.update("writer", {
            landingAdmissionId: admission,
            landingLineageEdits: [
              { kind: "retire", draftId: id, ownershipEpoch: null },
            ],
          });
          await store.flush();
          expect(windows.retiredLandingPickKeys("alice").has(id)).toBe(false);
          expect(windows.get("peer").landingDrafts[0]?.runSettingsKey).toBe(id);
        }
        if (late) {
          // Both notifications are still in transit. The normal set is all
          // that reaches main before the renderer reloads.
          const paste = (
            siblingSequence: number,
            editId: string,
            content: typeof edited.content,
          ) =>
            windows.update(
              "peer",
              parsePerWindowStatePatch({
                landingAdmissionId: admission,
                landingDraftEdits: [
                  {
                    kind: "set",
                    draftId: id,
                    ownershipEpoch: null,
                    clearRevision: 0,
                    siblingSequence,
                    siblingDraft: {
                      ...edited,
                      content,
                      localContentEditId: editId,
                      localContentEdit: true,
                    },
                    fields: {
                      localContentEditId: editId,
                      localContentEdit: true,
                      content,
                    },
                  },
                ],
              }),
            );
          // Set 1 never arrived, then the first answer for 2 is lost.
          const receipt = await paste(2, "pasted", edited.content);
          const copy = windows.get("peer").landingDrafts[0];
          expect(copy?.content).toEqual(edited.content);
          expect(copy?.id).not.toBe(id);
          expect(receipt.landingSiblingSaves).toEqual([
            {
              draftId: id,
              successorId: copy?.id,
              editId: "pasted",
              sequence: 2,
            },
          ]);
          expect(
            (await paste(2, "pasted", edited.content)).landingSiblingSaves,
          ).toEqual(receipt.landingSiblingSaves);
          expect(
            (await paste(1, "stale", edited.content)).landingSiblingSaves,
          ).toBeUndefined();
          expect(
            (await paste(2, "same-number-different-edit", edited.content))
              .landingSiblingSaves,
          ).toBeUndefined();
          expect(windows.get("peer").landingDrafts).toEqual([copy]);
          expect(
            sends.call({ kind: "landing-sibling", draftId: id }, "peer", {})
              .response,
          ).toMatchObject({
            kind: "landing-sibling",
            recovery: {
              kept: true,
              successorId: copy?.id,
              savedEditId: "pasted",
            },
          });
          if (!copy) throw new Error("missing successor");
          if (lane === "late moved") {
            const move = windows.moveLandingDraft("peer", "writer", copy.id);
            if (!move) throw new Error("expected successor move");
            await move.accepted;
            await store.flush();
            expect(
              (await paste(2, "pasted", edited.content)).landingSiblingSaves,
            ).toEqual(receipt.landingSiblingSaves);
            expect(windows.get("peer").landingDrafts).toEqual([]);
            expect(windows.get("writer").landingDrafts).toMatchObject([
              { id: copy.id, content: edited.content },
            ]);
            expect(
              sends.call({ kind: "landing-sibling", draftId: id }, "peer", {})
                .response,
            ).toMatchObject({ recovery: { displaced: true } });
          }
          if (lane === "late ordinary") {
            await windows.update("peer", {
              landingAdmissionId: admission,
              landingDraftEdits: [
                { kind: "remove", draftId: copy.id, ownershipEpoch: null },
              ],
            });
            expect(windows.get("peer").landingDrafts).toEqual([]);
            expect(
              (await paste(2, "pasted", edited.content)).landingSiblingSaves,
            ).toBeUndefined();
            expect(
              (await paste(3, "same body", edited.content)).landingSiblingSaves,
            ).toBeUndefined();
            expect(windows.get("peer").landingDrafts).toEqual([]);
            expect(
              (await paste(4, "later", text("later edit"))).landingSiblingSaves,
            ).toHaveLength(1);
          }
          if (lane === "late sandbox") {
            // A higher old-ID sequence must not overwrite a direct successor edit.
            await windows.update("peer", {
              landingAdmissionId: admission,
              landingDraftEdits: [
                {
                  kind: "set",
                  draftId: copy.id,
                  ownershipEpoch: null,
                  clearRevision: 0,
                  fields: {
                    localContentEditId: "direct",
                    content: original.content,
                  },
                },
              ],
            });
            const diverted = (await paste(3, "delayed", text("later edit")))
              .landingSiblingSaves;
            expect(diverted).toMatchObject([
              { draftId: id, editId: "delayed", sequence: 3 },
            ]);
            expect(diverted?.[0]?.successorId).not.toBe(copy.id);
            expect(
              (await paste(3, "delayed", text("later edit")))
                .landingSiblingSaves,
            ).toEqual(diverted);
            expect(windows.get("peer").landingDrafts).toMatchObject([
              {
                id: copy.id,
                localContentEditId: "direct",
                content: original.content,
              },
              { id: diverted?.[0]?.successorId, content: text("later edit") },
            ]);
          }
        }
        await store.flush();
      } finally {
        await first.close();
      }
      const cold = await openReturnWindows(path);
      try {
        cold.sends.bindDraftAccountSession(cold.session);
        cold.sends.load();
        await cold.bind("peer");
        if (lane === "ordinary" || lane === "sandbox") {
          expect(cold.windows.retiredLandingPickKeys("alice").has(id)).toBe(
            false,
          );
          expect(
            cold.windows.get("peer").landingDrafts[0]?.runSettingsKey,
          ).toBe(id);
        }
        expect(
          cold.windows.get("peer").landingDrafts.map((row) => row.content),
        ).toEqual(
          lane === "late moved"
            ? []
            : lane === "late sandbox"
              ? [original.content, text("later edit")]
              : late
                ? [text("later edit")]
                : keep
                  ? [sibling.content]
                  : [],
        );
        if (lane === "ordinary" || lane === "sandbox") {
          const copy = cold.windows.get("peer").landingDrafts[0];
          if (!copy) throw new Error("missing kept draft");
          await cold.windows.update("peer", {
            landingAdmissionId: cold.accounts.current().admissionId,
            landingDraftEdits: [
              { kind: "remove", draftId: copy.id, ownershipEpoch: null },
            ],
            landingLineageEdits: [
              { kind: "retire", draftId: copy.id, ownershipEpoch: null },
            ],
          });
          await cold.store.flush();
          expect(cold.windows.retiredLandingPickKeys("alice").has(id)).toBe(
            true,
          );
        }
      } finally {
        await cold.close();
      }
    });

    it.each([
      "ordinary",
      "sandbox",
      "three",
      "empty heir",
      "equal heir",
      "heir ahead",
      "other folders",
      "mirror",
      "repeat",
      "retry notice",
      "writing heir",
      "late echo",
      "choice",
      "device only",
      "retained settings",
      "image",
      "interrupted",
    ] as const)(
      "keeps the closing edit across delivery and reload (%s)",
      async (lane) => {
        const filePath = join(tempDir, "windows.json");
        const first = await openReturnWindows(filePath);
        const { windows, sends, store, bind, accounts } = first;
        const admission = accounts.current().admissionId;
        const separate = lane !== "mirror";
        const writer = lane === "heir ahead" ? edited : original;
        const closing = closingRow(lane);
        const heir = ["three", "empty heir", "equal heir"].includes(lane)
          ? "peer"
          : "writer";
        const restored: string[] = [];
        const write = async (
          windowId: string,
          draft: PerWindowLandingDraft,
        ) => {
          await windows.update(windowId, {
            landingAdmissionId: admission,
            landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
          });
        };
        try {
          sends.bindDraftAccountSession(first.session);
          sends.load();
          await bind("writer");
          await bind("closing");
          await write("writer", writer);
          await write("closing", closing);
          if (heir === "peer") {
            await bind(heir);
            if (lane !== "empty heir")
              await write(heir, lane === "equal heir" ? edited : original);
          }
          await store.flush();
          windows.on("change", ({ windowId, snapshot }) => {
            if (windowId === heir)
              restored.push(...(snapshot.landingDraftsRestored ?? []));
          });
          if (lane === "retry notice") {
            const error = new Error("handoff write failed");
            const fail = vi
              .spyOn(durableFile, "writeFileDurably")
              .mockRejectedValueOnce(error);
            try {
              windows.closeWindow("closing", [heir, "writer"]);
              await expect(store.flush()).rejects.toBe(error);
              expect(restored).toEqual([]);
            } finally {
              fail.mockRestore();
            }
          } else windows.closeWindow("closing", [heir, "writer"]);
          if (lane === "repeat")
            windows.closeWindow("closing", [heir, "writer"]);
          if (lane === "interrupted") {
            await store.flush();
            // Replay a file that still carried the source after the heir was saved.
            await bind("closing");
            await write("closing", closing);
            windows.closeWindow("closing", [heir]);
          }
          if (lane === "writing heir")
            await write(heir, pendingReturnDraft("other"));
          await store.flush();
          expect(
            windows
              .get("writer")
              .landingDrafts.find((row) => row.id === original.id),
          ).toEqual(writer);
          expect(sends.view()?.deliveries).toEqual([]);
          if (lane === "late echo") {
            await windows.update(heir, {
              landingAdmissionId: admission,
              landingDraftEdits: [
                {
                  kind: "set",
                  draftId: original.id,
                  clearRevision: 0,
                  ownershipEpoch: null,
                  fields: { content: edited.content },
                },
              ],
            });
            await store.flush();
            expect(
              windows.get(heir).landingDrafts.map((row) => row.content),
            ).toEqual([edited.content, edited.content]);
            expect(sends.view()?.deliveries).toEqual([]);
          } else {
            await acceptWriter(lane === "sandbox");
          }
          await store.flush();
        } finally {
          await first.close();
        }
        const cold = await openReturnWindows(filePath);
        try {
          cold.sends.bindDraftAccountSession(cold.session);
          cold.sends.load();
          await cold.bind(heir);
          const copies = cold.windows
            .get(heir)
            .landingDrafts.filter(
              (row) => row.id !== original.id && row.id !== "other",
            );
          expect(copies).toHaveLength(separate ? 1 : 0);
          if (!separate) return;
          const [copy] = copies;
          expect(copy).toMatchObject({
            closedOnThisDevice: true,
            content: closing.content,
            localContentEdit: true,
            workspace: closing.workspace,
            settings: closing.settings,
          });
          expect(copy?.workspaceSeedPending).toBe(closing.workspaceSeedPending);
          expect(copy?.deviceOnly).toEqual(closing.deviceOnly);
          expect(copy?.runSettingsKey).toEqual(
            closing.runSettingsKey ?? closing.id,
          );
          expect(copy?.namedHostId).toEqual(closing.namedHostId);
          expect(copy?.returnedSandbox).toEqual(
            lane === "choice"
              ? { target, userId: "alice", clientRequestId: null }
              : undefined,
          );
          expect(copy?.mirrorHostId).toBeUndefined();
          expect(copy?.ownershipEpoch).toBeUndefined();
          expect(copy?.sendDuringEdit).toBeUndefined();
          if (lane === "writing heir") expect(restored).toContain(copy?.id);
          if (lane === "retry notice") expect(restored).toEqual([copy?.id]);
        } finally {
          await cold.close();
        }

        async function acceptWriter(sandbox: boolean) {
          const source = windows.get("writer").landingDrafts[0];
          if (!source) throw new Error("writer lost its draft");
          expect(source.content).toEqual(writer.content);
          if (sandbox) {
            expect(
              await windows.removeStagedLandingDraft(
                "pending",
                "writer",
                "alice",
                admission,
                0,
                source,
                () => true,
              ),
            ).toBe(true);
            expect(
              await windows.retireStagedLandingSource(
                "writer",
                "alice",
                admission,
                "pending",
                {
                  draftId: source.id,
                  windowId: "writer",
                  ownershipEpoch: null,
                  clearRevision: 0,
                },
                "host",
                () => true,
              ),
            ).toBe(true);
          } else {
            expect(
              sends.call(
                {
                  kind: "retire-draft",
                  draftId: source.id,
                  clearRevision: 0,
                  deleteTarget: { hostId: "host", accountId: "alice" },
                  hostDeleted: false,
                },
                "writer",
                {},
              ).response.kind,
            ).toBe("draft-retired");
            await windows.removeDeliveredLandingDraft(source.id, "writer");
          }
          expect(sends.view()?.deliveries).toMatchObject([
            { draftId: source.id },
          ]);
        }
      },
    );
    function closingRow(lane: string): PerWindowLandingDraft {
      switch (lane) {
        case "mirror":
          return {
            ...original,
            content: edited.content,
            closedOnThisDevice: true,
          };
        case "heir ahead":
          return {
            ...edited,
            content: original.content,
            selection: { from: 2, to: 2 },
          };
        case "other folders":
          return {
            ...original,
            localContentEditId: "folders",
            workspace: {
              folders: ["/demo"],
              folderInfoByPath: {},
              primaryPath: "/demo",
            },
          };
        case "image":
          return {
            ...edited,
            content: {
              type: "doc",
              content: [{ type: "image", attrs: { hash: "abcd" } }],
            },
          };
        case "retained settings":
          return {
            ...original,
            retainedEdit: true,
            runSettingsKey: "previous-pick",
            namedHostId: "host",
          };
        case "device only":
          return { ...stagedSourceDraft(), id: original.id };
        case "choice":
          return {
            ...original,
            localContentEdit: true,
            returnedSandbox: {
              target,
              userId: "alice",
              clientRequestId: "first",
              createTaskId: "task",
            },
          };
        case "ordinary":
        case "sandbox":
          return { ...edited, localContentEdit: true };
        default:
          return edited;
      }
    }
  });

  function pendingReturnDraft(id: string): PerWindowLandingDraft {
    return {
      id,
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "return" }] },
        ],
      },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
      workspaceSeedPending: false,
      closed: true,
    };
  }

  function stagedSourceDraft() {
    const base = pendingReturnDraft("staged-source");
    const intro = {
      kind: "factory",
      accountId: "alice",
      hostId: "host-a",
      openedAt: 1,
      badgeColor: "blue",
    };
    return {
      ...base,
      closed: false,
      content: null,
      deviceOnly: { content: base.content, intro },
    };
  }

  async function openStagedSource() {
    const { accounts, bind, close, sends, store, windows } =
      await openReturnWindows(join(tempDir, "desktop-windows.json"));
    const sourceDraft = stagedSourceDraft();
    const { admissionId } = accounts.current();
    try {
      sends.load();
      await bind("source");
      await bind("destination");
      const seed = windows.update("source", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [
          { kind: "create", draft: sourceDraft, clearRevision: 0 },
        ],
      });
      await store.flush();
      await seed;

      const move = () =>
        windows.moveLandingDraftWhenReady("source", "destination", {
          draftId: sourceDraft.id,
          current: () => true,
          marked: {
            attemptId: "attempt",
            recoveryDraftId: "recovery",
            ownershipEpoch: null,
            clearRevision: 0,
            witness: () => "witness",
          },
        });
      return { close, windows, sourceDraft, admissionId, move };
    } catch (error) {
      await close();
      throw error;
    }
  }

  it("rejects the failed write but admits a marked move when the queued sibling save restores durability", async () => {
    const { close, windows, sourceDraft, admissionId, move } =
      await openStagedSource();
    const failure = new Error("first window write failed");
    const write = vi
      .spyOn(durableFile, "writeFileDurably")
      .mockRejectedValueOnce(failure);
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const first = windows.update("source", {
        landingAdmissionId: admissionId,
        activeRoute: "/settings",
      });
      vi.advanceTimersToNextTimer();
      const sibling = windows.update("destination", {
        landingAdmissionId: admissionId,
        activeRoute: "/settings/general",
      });
      const pending = move();
      vi.useRealTimers();

      await expect(first).rejects.toBe(failure);
      await sibling;
      const transfer = await pending;
      if (transfer === null) throw new Error("marked move proof was refused");
      await transfer.accepted;
      expect(transfer.draft.id).toBe(sourceDraft.id);
      expect(transfer.readSourceMove?.("source", "reply")).toMatchObject({
        attemptId: "attempt",
        witnessId: "witness",
      });
    } finally {
      vi.useRealTimers();
      write.mockRestore();
      await close();
    }
  });

  it.each(
    [100, 50, 20, 0].flatMap((batchMs) =>
      [75, 110].flatMap((editAt) =>
        ["marked move", "staged removal"].map((proof) => ({
          batchMs,
          editAt,
          proof,
        })),
      ),
    ),
  )(
    "waits for the sibling file edit before $proof (batch $batchMs ms, edit +$editAt ms)",
    async ({ batchMs, editAt, proof }) => {
      const { close, windows, sourceDraft, admissionId, move } =
        await openStagedSource();
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) =>
          windows.update("source", {
            ...patch,
            landingAdmissionId: admissionId,
          }),
      });
      try {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const schedule = globalThis.setTimeout;
        const timer = vi
          .spyOn(globalThis, "setTimeout")
          .mockImplementation((handler, delay, ...args) =>
            schedule(handler, delay === 100 ? batchMs : delay, ...args),
          );
        const sourceReceipt = projection.update({ activeRoute: "/settings" });
        await vi.advanceTimersByTimeAsync(editAt);
        const separate = editAt >= batchMs;
        if (separate) await sourceReceipt;
        const siblingReceipt = windows.update("destination", {
          landingAdmissionId: admissionId,
          activeRoute: "/settings/general",
        });
        timer.mockRestore();
        const ordinaryDrain = projection.flush();
        if (!separate) await vi.advanceTimersByTimeAsync(batchMs - editAt);
        await ordinaryDrain;
        await sourceReceipt;

        const expected = windows
          .get("source")
          .landingDrafts.find(({ id }) => id === sourceDraft.id);
        if (expected === undefined) throw new Error("missing staged source");
        const prove = async () => {
          if (proof === "staged removal")
            return windows.removeStagedLandingDraft(
              "pending",
              "source",
              "alice",
              admissionId,
              0,
              expected,
              () => true,
            );
          const transfer = await move();
          if (transfer === null) return false;
          await transfer.accepted;
          return (
            transfer.readSourceMove?.("source", "reply")?.attemptId ===
            "attempt"
          );
        };
        // Let the sibling write start, then return subsequent writes to real time.
        if (!separate) vi.useRealTimers();
        const result = prove();
        if (separate) {
          expect(windows.get("source").landingDrafts).toEqual([expected]);
          vi.advanceTimersByTime(batchMs);
          vi.useRealTimers();
        }
        await siblingReceipt;
        await expect(result).resolves.toBe(true);
      } finally {
        vi.useRealTimers();
        projection.dispose();
        await close();
      }
    },
  );

  it("removes a staged draft whose saved marker still carries what an older build stored, against the marker as the renderer reads it", async () => {
    const { accounts, bind, close, sends, store, windows } =
      await openReturnWindows(join(tempDir, "desktop-windows.json"));
    const base = stagedSourceDraft();
    const savedIntro = {
      ...base.deviceOnly.intro,
      kind: "task",
      badgeColor: null,
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: null,
        hostId: null,
      },
      provisional: true,
    };
    const saved = {
      ...base,
      deviceOnly: { content: base.deviceOnly.content, intro: savedIntro },
    };
    // The renderer reads the marker through the shared schema when it hydrates
    // the draft, and projects it back as it read it.
    const readIntro = parseJsonValue(landingDraftIntroSchema.parse(savedIntro));
    if (readIntro === undefined) throw new Error("the marker is not JSON");
    const rendererProjection = {
      ...saved,
      deviceOnly: { content: base.deviceOnly.content, intro: readIntro },
    };
    const { admissionId } = accounts.current();
    try {
      sends.load();
      await bind("source");
      await windows.update("source", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [{ kind: "create", draft: saved, clearRevision: 0 }],
        activeLandingDraftId: saved.id,
        activeRoute: `/draft/${saved.id}`,
      });
      await store.flush();

      expect(
        await windows.removeStagedLandingDraft(
          "pending",
          "source",
          "alice",
          admissionId,
          0,
          rendererProjection,
          () => true,
        ),
      ).toBe(true);
      expect(windows.get("source").landingDrafts).toEqual([]);
    } finally {
      await close();
    }
  });

  it.each([
    "original",
    "moved in",
    "pending changed",
    "lost binding",
    "replacement",
    "replacement removed again",
    "busy save",
    "second busy save",
  ])("proves the staged removal for its own receipt: %s", async (lane) => {
    const { accounts, bind, close, sends, store, windows } =
      await openReturnWindows(join(tempDir, "desktop-windows.json"));
    const draft = stagedSourceDraft();
    const { intro } = draft.deviceOnly;
    const replacement = {
      ...draft,
      deviceOnly: { content: { type: "doc", content: [] }, intro },
    };
    const unrelated = {
      ...pendingReturnDraft("staged-unrelated"),
      closed: false,
    };
    const hasUnrelated = lane === "busy save" || lane === "second busy save";
    const owner = lane === "moved in" ? "destination" : "source";
    let pending = true;
    const competing: Promise<PerWindowStateUpdateAcknowledgement>[] = [];
    const { admissionId } = accounts.current();
    const queueEdit = (windowId: string, patch: PerWindowStatePatch): void => {
      competing.push(
        windows.update(windowId, { ...patch, landingAdmissionId: admissionId }),
      );
    };
    const remove = (expected: PerWindowLandingDraft) =>
      windows.removeStagedLandingDraft(
        "pending",
        owner,
        "alice",
        admissionId,
        0,
        expected,
        () => pending,
      );
    try {
      sends.load();
      await bind("source");
      await bind("destination");
      await windows.update("source", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [draft, ...(hasUnrelated ? [unrelated] : [])].map(
          (row) => ({ kind: "create" as const, draft: row, clearRevision: 0 }),
        ),
        activeLandingDraftId: draft.id,
        activeRoute: `/draft/${draft.id}`,
      });
      if (lane === "moved in") {
        const move = windows.moveLandingDraft("source", owner, draft.id);
        if (move === null) throw new Error("missing staged source transfer");
        await move.accepted;
      }
      await store.flush();
      const expected = windows
        .get(owner)
        .landingDrafts.find(({ id }) => id === draft.id);
      if (expected === undefined) throw new Error("missing staged source");
      const before = store.changeCount();
      if (lane === "moved in") {
        expect(expected.ownershipEpoch).toBeDefined();
        expect(await remove(draft)).toBe(false);
      }
      if (lane === "original") expect(await remove(replacement)).toBe(false);
      expect(store.changeCount()).toBe(before);

      // A saved listener can queue another edit before the removal receipt resolves.
      const stop = store.onWindowFileSaved(() => {
        if (!hasUnrelated) return;
        if (competing.length === 0) {
          queueEdit(owner, {
            activeLandingDraftId: unrelated.id,
            activeRoute: `/draft/${unrelated.id}`,
          });
        } else if (lane === "second busy save" && competing.length === 1) {
          queueEdit("destination", { activeRoute: "/settings" });
        }
      });
      try {
        const receipt = remove(expected);
        expect(windows.get(owner).landingDrafts).toEqual(
          hasUnrelated ? [unrelated] : [],
        );
        if (lane === "pending changed") pending = false;
        if (lane === "lost binding") accounts.forgetWindow(owner);
        if (lane === "replacement" || lane === "replacement removed again") {
          queueEdit(owner, {
            landingDraftEdits: [
              { kind: "create", draft: replacement, clearRevision: 0 },
            ],
          });
          if (lane === "replacement removed again") {
            // Both edits land in the removal's own batch. Final absence alone
            // would incorrectly credit the original handoff.
            expect(windows.get(owner).landingDrafts).toEqual([replacement]);
            queueEdit(owner, {
              landingDraftEdits: [
                { kind: "remove", draftId: draft.id, ownershipEpoch: null },
              ],
            });
          }
        }
        expect(await receipt).toBe(
          lane === "original" || lane === "moved in" || hasUnrelated,
        );
        if (lane === "busy save")
          expect(store.durableWindowSnapshots()?.[owner]).toMatchObject({
            landingDrafts: [unrelated],
            activeLandingDraftId: unrelated.id,
            activeRoute: `/draft/${unrelated.id}`,
          });
        if (lane === "second busy save") {
          expect(competing).toHaveLength(2);
          expect(store.durableWindowSnapshots()).toBeNull();
          expect(store.lookupPendingLandingReturn("alice", draft.id)).toEqual({
            kind: "absent",
          });
        }
        if (lane === "replacement removed again")
          expect(store.lookupPendingLandingReturn("alice", draft.id)).toEqual({
            kind: "absent",
          });
      } finally {
        stop();
        await Promise.all(competing);
      }
      await store.flush();
      const saved = store.lookupPendingLandingReturn("alice", draft.id);
      if (lane === "replacement") {
        expect(saved).toEqual({
          kind: "saved",
          windowId: owner,
          saved: replacement,
          live: replacement,
        });
      } else {
        expect(saved).toEqual({ kind: "absent" });
      }
      if (lane === "second busy save")
        expect(store.durableWindowSnapshots()?.destination?.activeRoute).toBe(
          "/settings",
        );
      if (lane === "original") {
        expect(await remove(draft)).toBe(false);
        expect(store.changeCount()).toBe(before + 1);
      }
    } finally {
      await close();
    }
  });

  for (const lane of [
    "committed",
    "moved in",
    "rename failed",
    "directory sync failed",
    "rebound before retry",
    "replacement before retry",
    "invalidated at publication",
  ]) {
    it(`retires only the accepted staged source: ${lane}`, async ({
      signal,
    }) => {
      const filePath = join(tempDir, "desktop-windows.json");
      retirementRun = checkStagedRetirement(lane, filePath, signal);
      await retirementRun;
    });
  }

  async function checkStagedRetirement(
    lane: string,
    filePath: string,
    signal: AbortSignal,
  ) {
    const first = await openReturnWindows({ filePath, signal });
    const { accounts, bind, sends, session, store, windows } = first;
    const draft = {
      ...pendingReturnDraft("staged"),
      closed: false,
      runSettingsKey: "original-key",
      mirrorHostId: "original-host",
    };
    const pendingId = "pending-staged";
    const owner = lane === "moved in" ? "reader" : "writer";
    const { admissionId } = accounts.current();
    let current = true;
    let epoch: string | null = null;
    try {
      sends.bindDraftAccountSession(session);
      sends.load();
      await bind("writer");
      await bind("reader");
      await windows.update("writer", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
        landingLineageEdits: [
          { kind: "link", draftId: draft.id, predecessor: "original-key" },
        ],
      });
      if (lane === "moved in") {
        const move = windows.moveLandingDraft("writer", owner, draft.id);
        if (move?.draft.ownershipEpoch === undefined)
          throw new Error("missing source transfer");
        epoch = move.draft.ownershipEpoch;
        await move.accepted;
      }
      await store.flush();
      const expected = windows.get(owner).landingDrafts[0];
      if (expected === undefined) throw new Error("missing staged draft");
      const source = {
        draftId: draft.id,
        windowId: owner,
        ownershipEpoch: epoch,
        clearRevision: 0,
      };
      const retire = () => {
        signal.throwIfAborted();
        return windows.retireStagedLandingSource(
          owner,
          "alice",
          admissionId,
          pendingId,
          source,
          expected.mirrorHostId ?? null,
          () => current,
        );
      };
      const proven = (id: string) =>
        windows.stagedLandingSourceRetired(
          owner,
          "alice",
          admissionId,
          id,
          source,
          "settled-file",
        );
      if (lane === "committed") expect(await retire()).toBe(false);
      signal.throwIfAborted();
      expect(
        await windows.removeStagedLandingDraft(
          "pending",
          owner,
          "alice",
          admissionId,
          0,
          expected,
          () => current,
        ),
      ).toBe(true);
      if (lane === "committed") {
        current = false;
        expect(await retire()).toBe(false);
        expect(sends.retiredState(draft.id)).toBe("live");
        expect(
          windows.retiredLandingPickKeys("alice").has("original-key"),
        ).toBe(false);
        current = true;
      }

      const rename =
        lane === "rename failed" ||
        lane === "rebound before retry" ||
        lane === "replacement before retry";
      const sync = lane === "directory sync failed";
      let synced = false;
      if (rename || sync) {
        const fail = () => {
          throw new Error("synthetic retirement write failure");
        };
        if (rename)
          vi.spyOn(first.sendFs, "rename").mockImplementationOnce(fail);
        else {
          first.sendFs.syncDirectory = (directory) => {
            if (directory !== join(dirname(filePath), "preferences"))
              throw new Error("unexpected retirement directory");
            nodeUndeliveredSendsFs.syncDirectory(directory);
            synced = true;
          };
          vi.spyOn(first.sendFs, "syncDirectory").mockImplementationOnce(fail);
        }
      }
      const stop = sends.onRetirementChange(() => {
        if (
          lane === "invalidated at publication" &&
          sends.retiredState(draft.id) === "retired"
        )
          current = false;
      });
      try {
        expect(await retire()).toBe(
          !rename && !sync && lane !== "invalidated at publication",
        );
        if (lane === "invalidated at publication") expect(current).toBe(false);
      } finally {
        stop();
      }
      if (rename || sync) {
        signal.throwIfAborted();
        expect(sends.hasPendingRetirement(draft.id)).toBe(true);
        expect(proven(pendingId)).toBe(false);
        expect(
          windows.retiredLandingPickKeys("alice").has("original-key"),
        ).toBe(false);
        if (sync) {
          const file = join(
            dirname(filePath),
            "preferences",
            LANDING_SENDS_FILE_NAME,
          );
          const renamed = await readFile(file, "utf8");
          expect(renamed).toContain('"stagedScopeHash":');
          expect(synced).toBe(false);
          let readAfterSync = false;
          first.sendFs.readFile = (path) => {
            const contents = nodeUndeliveredSendsFs.readFile(path);
            if (path === file && contents === renamed && synced)
              readAfterSync = true;
            return contents;
          };
          signal.throwIfAborted();
          sends.load();
          expect(readAfterSync).toBe(true);
          await store.flush();
          expect(sends.retiredState(draft.id)).toBe("retired");
          expect(proven(pendingId)).toBe(false);
        }
        if (lane === "rebound before retry") {
          accounts.forgetWindow(owner);
          await bind(owner);
        }
        if (lane === "replacement before retry") {
          await windows.update("reader", {
            landingAdmissionId: admissionId,
            landingDraftEdits: [
              {
                kind: "create",
                draft: { ...draft, lastTouchedAt: 2 },
                clearRevision: 0,
              },
            ],
          });
          await store.flush();
        }
        signal.throwIfAborted();
        if (lane === "rename failed") {
          if (first.retryClock === null) throw new Error("missing retry clock");
          first.retryClock.advance(1_000);
          expect(sends.hasPendingRetirement(draft.id)).toBe(false);
          expect(store.isDrained()).toBe(false);
        }
        await sends.flushLandingRetirementsAtQuit();
        if (lane === "rename failed" || sync) {
          expect(proven(pendingId)).toBe(true);
          expect(store.isDrained()).toBe(true);
        }
        expect(sends.hasPendingRetirement(draft.id)).toBe(false);
        if (
          lane === "rebound before retry" ||
          lane === "replacement before retry"
        ) {
          if (lane === "replacement before retry")
            expect(
              store.lookupPendingLandingReturn("alice", draft.id),
            ).toMatchObject({
              kind: "saved",
              windowId: "reader",
              saved: { lastTouchedAt: 2 },
              live: { lastTouchedAt: 2 },
            });
          expect(sends.retiredState(draft.id)).toBe("live");
          expect(proven(pendingId)).toBe(false);
          expect(
            windows.retiredLandingPickKeys("alice").has("original-key"),
          ).toBe(false);
          return;
        }
      }
      expect(proven(pendingId)).toBe(true);
      expect(proven("another-send")).toBe(false);
      expect(
        windows.stagedLandingSourceAbsent(owner, "alice", admissionId, source),
      ).toBe(false);
      expect(windows.retiredLandingPickKeys("alice").has("original-key")).toBe(
        true,
      );
      expect(sends.view()?.deliveries).toMatchObject([
        {
          draftId: draft.id,
          deleteTarget: { accountId: "alice", hostId: "original-host" },
        },
      ]);
    } finally {
      await first.close();
    }

    if (lane !== "committed" && lane !== "moved in") return;
    const cold = await openReturnWindows({ filePath, signal });
    try {
      cold.sends.bindDraftAccountSession(cold.session);
      cold.sends.load();
      await cold.bind("reader");
      await cold.store.flush();
      const check = (windowId: string, ownershipEpoch: string | null) =>
        cold.windows.stagedLandingSourceRetired(
          "reader",
          "alice",
          cold.accounts.current().admissionId,
          pendingId,
          { draftId: draft.id, windowId, ownershipEpoch, clearRevision: 0 },
          "settled-file",
        );
      expect(cold.sends.retiredState(draft.id)).toBe("retired");
      expect(check(owner, epoch)).toBe(epoch === null);
      expect(check("unrelated-window", null)).toBe(false);
      expect(check(owner, epoch === null ? "" : null)).toBe(false);
      expect(
        cold.windows.retiredLandingPickKeys("alice").has("original-key"),
      ).toBe(true);
    } finally {
      await cold.close();
    }
  }

  /**
   * A staged source the writer window removed, ready for its retirement.
   * With `movedFrom`, the draft was written there and moved to the writer.
   */
  async function removeStagedSource(
    filePath: string,
    signal: AbortSignal,
    movedFrom: string | null,
  ) {
    const opened = await openReturnWindows({ filePath, signal });
    const { accounts, bind, sends, session, store, windows } = opened;
    const draft = {
      ...pendingReturnDraft("owed"),
      closed: false,
      runSettingsKey: "owed-key",
      mirrorHostId: "owed-host",
    };
    const pendingId = "pending-owed";
    sends.bindDraftAccountSession(session);
    sends.load();
    await bind("writer");
    if (movedFrom !== null) await bind(movedFrom);
    const { admissionId } = accounts.current();
    await windows.update(movedFrom ?? "writer", {
      landingAdmissionId: admissionId,
      landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
      landingLineageEdits: [
        { kind: "link", draftId: draft.id, predecessor: "owed-key" },
      ],
    });
    let ownershipEpoch: string | null = null;
    if (movedFrom !== null) {
      const move = windows.moveLandingDraft(movedFrom, "writer", draft.id);
      if (move?.draft.ownershipEpoch === undefined)
        throw new Error("missing source transfer");
      ownershipEpoch = move.draft.ownershipEpoch;
      await move.accepted;
    }
    const source = {
      draftId: draft.id,
      windowId: "writer",
      ownershipEpoch,
      clearRevision: 0,
    };
    await store.flush();
    const expected = windows.get("writer").landingDrafts[0];
    if (expected === undefined) throw new Error("missing staged draft");
    expect(
      await windows.removeStagedLandingDraft(
        "pending",
        "writer",
        "alice",
        admissionId,
        0,
        expected,
        () => true,
      ),
    ).toBe(true);
    const update = windows.update.bind(windows);
    return {
      ...opened,
      draft,
      /** Main refuses the next lineage edit, as it does a write it cannot admit. */
      refuseLineageOnce: () =>
        vi
          .spyOn(windows, "update")
          .mockImplementationOnce(async (windowId, patch) => {
            const { landingLineageEdits: _refused, ...rest } = patch;
            return { ...(await update(windowId, rest)), landingRejected: true };
          }),
      /** Whether the retirement timer runs again once its pending tick is due. */
      retirementTimerRearms: () => {
        const clock = opened.retryClock;
        if (clock === null) throw new Error("missing retry clock");
        const schedule = vi.spyOn(clock, "schedule");
        try {
          clock.advance(120_000);
          return schedule.mock.calls.length > 0;
        } finally {
          schedule.mockRestore();
        }
      },
      retire: () =>
        windows.retireStagedLandingSource(
          "writer",
          "alice",
          admissionId,
          pendingId,
          source,
          "owed-host",
          () => true,
        ),
      /** The driver's proof, from `requester`, that this send's source is retired. */
      proven: (state: typeof opened, requester: string) =>
        state.windows.stagedLandingSourceRetired(
          requester,
          "alice",
          state.accounts.current().admissionId,
          pendingId,
          source,
          "settled-file",
        ),
    };
  }

  it("records a committed staged retirement's lineage once its window binds again", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, null);
      try {
        // The window's binding ends as the ledger commits the retirement.
        const stop = owed.sends.onRetirementChange(() => {
          if (owed.sends.retiredState(owed.draft.id) === "retired")
            owed.accounts.forgetWindow("writer");
        });
        try {
          expect(await owed.retire()).toBe(false);
        } finally {
          stop();
        }
        expect(owed.sends.retiredState(owed.draft.id)).toBe("retired");
        expect(owed.proven(owed, "writer")).toBe(false);

        await owed.bind("writer");
        await owed.sends.flushLandingRetirementsAtQuit();
        expect(owed.proven(owed, "writer")).toBe(true);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it.for([
    { lineage: "saved", refused: false },
    { lineage: "deferred", refused: true },
  ])(
    "times a committed retirement apart from its $lineage lineage",
    async ({ refused }, { signal }) => {
      const filePath = join(tempDir, "desktop-windows.json");
      const run = async () => {
        const owed = await removeStagedSource(filePath, signal, null);
        try {
          if (refused) owed.refuseLineageOnce();
          const trace = new LandingWriteTiming();

          expect(await landingTiming.run(trace, () => owed.retire())).toBe(
            !refused,
          );

          expect(trace.fields.retirementMs).toEqual(expect.any(Number));
          expect(trace.fields.lineageMs).toEqual(
            refused ? undefined : expect.any(Number),
          );
          expect(trace.fields.deferred).toEqual(refused ? 1 : undefined);
          if (refused) {
            // The retirement's answer leaves before the retry, which then
            // reports the lineage in a line of its own.
            trace.finish();
            if (owed.retryClock === null)
              throw new Error("missing retry clock");
            owed.retryClock.advance(1_000);
            await owed.sends.flushLandingRetirementsAtQuit();

            expect(owed.proven(owed, "writer")).toBe(true);
            expect(owed.logger.info).toHaveBeenCalledWith(
              "[sandbox-lineage]",
              expect.objectContaining({
                attempt: trace.fields.attempt,
                result: "saved",
                deferred: 1,
                lineageMs: expect.any(Number),
              }),
            );
          }
        } finally {
          await owed.close();
        }
      };
      retirementRun = run();
      await retirementRun;
    },
  );

  it("writes a refused staged lineage again on the retirement timer", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, null);
      try {
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        expect(owed.proven(owed, "writer")).toBe(false);
        if (owed.retryClock === null) throw new Error("missing retry clock");

        owed.retryClock.advance(1_000);
        await owed.sends.flushLandingRetirementsAtQuit();
        expect(owed.proven(owed, "writer")).toBe(true);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("records a staged lineage through another window of the account once its window closes", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, null);
      try {
        await owed.bind("reader");
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        // The source window closes before its lineage is written.
        owed.windows.clear("writer");
        owed.accounts.forgetWindow("writer");
        if (owed.retryClock === null) throw new Error("missing retry clock");

        owed.retryClock.advance(1_000);
        await owed.sends.flushLandingRetirementsAtQuit();
        expect(owed.proven(owed, "reader")).toBe(true);
        expect(owed.retirementTimerRearms()).toBe(false);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("stops owing a moved staged lineage once its window closes", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, "origin");
      try {
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        owed.windows.clear("writer");
        owed.accounts.forgetWindow("writer");

        expect(owed.retirementTimerRearms()).toBe(false);
        expect(owed.proven(owed, "origin")).toBe(false);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("stops owing a moved staged lineage when its closed window keeps drafts", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, "origin");
      try {
        const kept = { ...pendingReturnDraft("kept"), closed: false };
        await owed.windows.update("writer", {
          landingAdmissionId: owed.accounts.current().admissionId,
          landingDraftEdits: [
            { kind: "create", draft: kept, clearRevision: 0 },
          ],
        });
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        for (const windowId of ["origin", "writer"]) {
          owed.windows.closeWindow(windowId, []);
          owed.accounts.forgetWindow(windowId);
        }
        // The last window of the account keeps its drafts under its own id.
        expect(
          owed.store
            .getWindowSnapshots()
            .writer?.landingDrafts.map(({ id }) => id),
        ).toEqual([kept.id]);
        // A kept draft retired elsewhere brings that window's rows back to
        // reconcile; the moved source still has no writer.
        expect(
          owed.sends.call(
            {
              kind: "retire-draft",
              draftId: kept.id,
              clearRevision: 0,
              deleteTarget: null,
              hostDeleted: true,
            },
            "writer",
            {},
          ).response.kind,
        ).toBe("draft-retired");
        await owed.windows.removeDeliveredLandingDraft(kept.id, null);

        expect(owed.retirementTimerRearms()).toBe(false);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("stops owing a staged lineage after a Clear", async ({ signal }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, null);
      try {
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        await owed.preferences.clear({ requestId: "clear-owed-lineage" });

        expect(owed.retirementTimerRearms()).toBe(false);
        expect(owed.proven(owed, "writer")).toBe(false);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("stops owing a staged lineage at sign-out and records it at the next sign-in", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, null);
      try {
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        expect(owed.session.endRemovedToken("alice", "synthetic-alice")).toBe(
          true,
        );

        expect(owed.retirementTimerRearms()).toBe(false);
        expect(owed.proven(owed, "writer")).toBe(false);

        owed.session.setVerified(
          {
            status: "signed-in",
            token: "synthetic-alice",
            profile: {
              userId: "alice",
              userName: "Alice",
              email: "alice@example.test",
            },
            credentialVersion: 0,
          },
          owed.session.beginSet(),
        );
        await owed.bind("writer");
        await owed.sends.flushLandingRetirementsAtQuit();
        await owed.store.flush();
        expect(owed.proven(owed, "writer")).toBe(true);
      } finally {
        await owed.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("completes a committed staged retirement's lineage after a reopen", async ({
    signal,
  }) => {
    const filePath = join(tempDir, "desktop-windows.json");
    const run = async () => {
      const owed = await removeStagedSource(filePath, signal, null);
      try {
        owed.refuseLineageOnce();
        expect(await owed.retire()).toBe(false);
        expect(owed.sends.retiredState(owed.draft.id)).toBe("retired");
      } finally {
        await owed.close();
      }

      // The app restarts with the ledger retired and the lineage never written.
      const cold = await openReturnWindows({ filePath, signal });
      try {
        cold.sends.bindDraftAccountSession(cold.session);
        cold.sends.load();
        expect(owed.proven(cold, "writer")).toBe(false);
        await cold.bind("writer");
        await cold.store.flush();
        expect(owed.proven(cold, "writer")).toBe(true);
      } finally {
        await cold.close();
      }
    };
    retirementRun = run();
    await retirementRun;
  });

  it("checks staged source absence from a sibling across a cold reopen", async () => {
    const filePath = join(tempDir, "desktop-windows.json");
    const original = { ...pendingReturnDraft("original"), closed: false };
    const retained = { ...original, id: "retained" };
    const moved = { ...original, id: "moved" };
    const source = {
      draftId: original.id,
      windowId: "writer",
      ownershipEpoch: null,
      clearRevision: 0,
    };
    const first = await openReturnWindows(filePath);
    let epoch: string;
    try {
      first.sends.load();
      await first.bind("writer");
      await first.bind("reader");
      const admission = first.accounts.current().admissionId;
      await first.windows.update("writer", {
        landingAdmissionId: admission,
        landingDraftEdits: [original, retained, moved].map((draft) => ({
          kind: "create" as const,
          draft,
          clearRevision: 0,
        })),
      });
      const transfer = first.windows.moveLandingDraft(
        "writer",
        "reader",
        moved.id,
      );
      if (transfer?.draft.ownershipEpoch === undefined)
        throw new Error("missing staged source epoch");
      epoch = transfer.draft.ownershipEpoch;
      await transfer.accepted;
      await first.store.flush();

      const remove = (windowId: string, draft: PerWindowLandingDraft) =>
        first.windows.removeStagedLandingDraft(
          "pending",
          windowId,
          "alice",
          admission,
          0,
          draft,
          () => true,
        );
      const pending = remove("writer", original);
      const whileSaving = first.windows.stagedLandingSourceAbsent(
        "reader",
        "alice",
        admission,
        source,
      );
      expect(await pending).toBe(true);
      expect(whileSaving).toBe(false);
      expect(await remove("reader", transfer.draft)).toBe(true);

      // The original writer is now the sibling asking about the moved row.
      const absent = (windowId: string) =>
        first.windows.stagedLandingSourceAbsent("writer", "alice", admission, {
          ...source,
          draftId: moved.id,
          windowId,
          ownershipEpoch: epoch,
        });
      expect(absent("writer")).toBe(false);
      expect(absent("reader")).toBe(true);
    } finally {
      await first.close();
    }

    const cold = await openReturnWindows(filePath);
    try {
      cold.sends.load();
      await cold.bind("reader");
      await cold.store.flush();
      const { admissionId } = cold.accounts.current();
      const { windows, store } = cold;
      const absent = () =>
        windows.stagedLandingSourceAbsent(
          "reader",
          "alice",
          admissionId,
          source,
        );
      const before = store.changeCount();
      expect(absent()).toBe(true);
      expect(
        windows.stagedLandingSourceAbsent("reader", "alice", admissionId, {
          ...source,
          draftId: retained.id,
        }),
      ).toBe(false);
      expect(store.lookupPendingLandingReturn("alice", moved.id).kind).toBe(
        "absent",
      );
      expect(
        windows.stagedLandingSourceAbsent("reader", "alice", admissionId, {
          ...source,
          windowId: "reader",
          draftId: moved.id,
          ownershipEpoch: epoch,
        }),
      ).toBe(false);
      expect(
        windows.stagedLandingSourceAbsent("reader", "bob", admissionId, source),
      ).toBe(false);
      expect(
        windows.stagedLandingSourceAbsent(
          "reader",
          "alice",
          admissionId + 1,
          source,
        ),
      ).toBe(false);
      expect(
        windows.stagedLandingSourceAbsent("reader", "alice", admissionId, {
          ...source,
          clearRevision: 1,
        }),
      ).toBe(false);
      cold.accounts.forgetWindow("reader");
      expect(absent()).toBe(false);
      expect(store.changeCount()).toBe(before);
    } finally {
      await cold.close();
    }
  });

  it("inserts an absent pending return once and restores only the writer after the save", async () => {
    const { accounts, bind, close, sends, store, windows } =
      await openReturnWindows(join(tempDir, "desktop-windows.json"));
    const proposal = pendingReturnDraft("pending-recovery");
    const fresh = { ...proposal, id: "fresh-recovery" };
    const restores: {
      change: PerWindowStateChange;
      saved: PendingLandingReturnLookup;
    }[] = [];
    const observed = (change: PerWindowStateChange) => {
      if (change.origin !== "landing-restore") return;
      const id = change.snapshot.landingDraftsRestored?.[0];
      if (id === undefined) throw new Error("missing restored draft ID");
      restores.push({
        change,
        saved: store.lookupPendingLandingReturn("alice", id),
      });
    };
    let current = true;
    const insert = (draft: PerWindowLandingDraft) =>
      windows.insertPendingLandingReturn(
        "writer",
        "alice",
        0,
        draft,
        () => current,
      );
    try {
      sends.load();
      await bind("writer");
      await bind("sibling");
      await store.flush();
      const { admissionId } = accounts.current();
      windows.on("change", observed);
      expect(
        windows.checkPendingLandingReturn(
          "writer",
          "alice",
          0,
          proposal.id,
          isDeepStrictEqual,
        ),
      ).toEqual({ kind: "absent" });

      // A sibling wins this ID after lookup, before the proposed insert.
      const competing = {
        ...proposal,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "sibling edit" }],
            },
          ],
        },
      };
      await windows.update("sibling", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [
          { kind: "create", draft: competing, clearRevision: 0 },
        ],
      });
      await store.flush();
      const before = store.changeCount();
      expect(await insert(proposal)).toBe(false);
      expect(windows.get("sibling").landingDrafts).toMatchObject([competing]);
      expect(windows.get("writer").landingDrafts).toEqual([]);

      current = false;
      expect(await insert(fresh)).toBe(false);
      expect(store.changeCount()).toBe(before);
      expect(restores).toEqual([]);

      current = true;
      const written = insert(fresh);
      expect(restores).toEqual([]);
      expect(await written).toBe(true);
      expect(restores).toMatchObject([
        {
          saved: {
            kind: "saved",
            windowId: "writer",
            saved: fresh,
            live: fresh,
          },
          change: {
            windowId: "writer",
            snapshot: {
              landingAdmissionId: admissionId,
              landingDraftsRestored: [fresh.id],
              landingDrafts: [fresh],
              activeLandingDraftId: null,
            },
          },
        },
      ]);
      expect(await insert(fresh)).toBe(false);

      const released = { ...proposal, id: "released-before-save" };
      const stale = insert(released);
      current = false;
      expect(await stale).toBe(false);
      expect(restores).toHaveLength(2);
      expect(restores[1]).toMatchObject({
        saved: {
          kind: "saved",
          windowId: "writer",
          saved: released,
          live: released,
        },
        change: {
          windowId: "writer",
          snapshot: {
            landingDraftsRestored: [released.id],
            landingDraftsRestoredIfMissing: true,
          },
        },
      });
    } finally {
      windows.off("change", observed);
      await close();
    }
  });

  it.each(["current", "expired"])(
    "waits for one competing Settings save before restoring a pending return (%s request)",
    async (request) => {
      const { accounts, bind, close, sends, store, windows } =
        await openReturnWindows(join(tempDir, "desktop-windows.json"));
      const draft = pendingReturnDraft("queued-recovery");
      const offers: {
        change: PerWindowStateChange;
        readerRoute: string | null | undefined;
      }[] = [];
      const observe = (change: PerWindowStateChange) => {
        if (change.origin !== "landing-restore") return;
        offers.push({
          change,
          readerRoute: store.durableWindowSnapshots()?.reader?.activeRoute,
        });
      };
      try {
        sends.load();
        await bind("owner");
        await bind("reader");
        await store.flush();
        const { admissionId } = accounts.current();
        const before = store.changeCount();
        windows.on("change", observe);
        let current = true;
        let settings: Promise<PerWindowStateUpdateAcknowledgement> | undefined;
        const stop = store.onWindowFileSaved(() => {
          if (settings === undefined) {
            settings = windows.update("reader", {
              landingAdmissionId: admissionId,
              activeRoute: "/settings",
            });
            return;
          }
          stop();
          current = request === "current";
        });
        try {
          const accepted = await windows.insertPendingLandingReturn(
            "owner",
            "alice",
            0,
            draft,
            () => current,
          );
          expect(accepted).toBe(request === "current");
          expect(offers).toMatchObject([
            {
              readerRoute: "/settings",
              change: {
                windowId: "owner",
                snapshot: {
                  landingDraftsRestored: [draft.id],
                  landingDraftsRestoredIfMissing: true,
                  landingDrafts: [draft],
                },
              },
            },
          ]);
          expect(store.changeCount()).toBe(before + 2);
        } finally {
          stop();
          await settings;
        }
      } finally {
        windows.off("change", observe);
        await close();
      }
    },
  );

  it("offers only the original closed owner row, during and after a second competing save", async () => {
    const { accounts, bind, close, sends, store, windows } =
      await openReturnWindows(join(tempDir, "desktop-windows.json"));
    const draft = pendingReturnDraft("delayed-recovery");
    const restore = () =>
      windows.restorePendingLandingReturn("reader", "alice", 0, "owner", draft);
    const restores: PerWindowStateChange[] = [];
    const observe = (change: PerWindowStateChange) => {
      if (change.origin === "landing-restore") restores.push(change);
    };
    try {
      sends.load();
      await bind("owner");
      await bind("reader");
      await store.flush();
      const { admissionId } = accounts.current();
      windows.on("change", observe);

      // Each save queues a different edit before its own receipt resolves.
      const writes: Promise<PerWindowStateUpdateAcknowledgement>[] = [];
      const stop = store.onWindowFileSaved(() => {
        const first = writes.length === 0;
        if (!first) stop();
        writes.push(
          windows.update("reader", {
            landingAdmissionId: admissionId,
            activeRoute: first ? "/settings" : "/settings/general",
          }),
        );
      });
      try {
        expect(
          await windows.insertPendingLandingReturn(
            "owner",
            "alice",
            0,
            draft,
            () => true,
          ),
        ).toBe(true);
        expect(writes).toHaveLength(2);
        expect(store.durableWindowSnapshots()).toBeNull();
        expect(store.lookupPendingLandingReturn("alice", draft.id).kind).toBe(
          "saved",
        );
        expect(restores).toHaveLength(1);
      } finally {
        stop();
        await Promise.all(writes);
      }

      expect(store.durableWindowSnapshots()?.reader?.activeRoute).toBe(
        "/settings/general",
      );
      const before = store.changeCount();
      expect(
        windows.restorePendingLandingReturn(
          "reader",
          "alice",
          0,
          "reader",
          draft,
        ),
      ).toBe(false);
      expect(restore()).toBe(true);
      expect(store.changeCount()).toBe(before);
      const offer = {
        windowId: "owner",
        snapshot: {
          landingDraftsRestored: [draft.id],
          landingDraftsRestoredIfMissing: true,
          landingDrafts: [draft],
          activeLandingDraftId: null,
        },
      };
      expect(restores).toMatchObject([offer, offer]);
      expect(windows.get("reader").landingDrafts).toEqual([]);

      const edited = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "newer" }] },
        ],
      };
      await windows.update("owner", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [
          {
            kind: "set",
            draftId: draft.id,
            ownershipEpoch: null,
            clearRevision: 0,
            fields: { content: edited },
          },
        ],
      });
      await store.flush();
      expect(restore()).toBe(false);
      expect(restores).toHaveLength(2);
      const latest = store.lookupPendingLandingReturn("alice", draft.id);
      expect(latest).toMatchObject({
        kind: "saved",
        windowId: "owner",
        saved: { content: edited, closed: true },
        live: { content: edited, closed: true },
      });
    } finally {
      windows.off("change", observe);
      await close();
    }
  });

  it("opens a locally closed draft at a move destination and restores the original on rollback", async () => {
    const windows = new PerWindowState(null);
    const draft = {
      id: "locally-closed-draft",
      content: { type: "doc", content: [{ type: "paragraph" }] },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: null,
      closedOnThisDevice: true as const,
      namedHostId: "host-1",
    };
    await windows.update("window-a", {
      landingDrafts: [draft],
      activeLandingDraftId: draft.id,
      activeRoute: `/draft/${draft.id}?view=compose`,
    });
    expect(windows.get("window-a")).toMatchObject({
      landingDrafts: [draft],
      activeLandingDraftId: null,
      activeRoute: null,
    });
    const shown = landingStagingShown(
      windows,
      () => true,
      () => null,
    );
    const slot = `landing:host-1:${draft.id}`;
    const pins = new Map<string, string>();
    expect(shown(slot, pins)).toBe(false);

    const transfer = windows.moveLandingDraft("window-a", "window-b", draft.id);
    if (transfer === null) throw new Error("expected draft move");
    await transfer.accepted;
    expect(windows.get("window-b")).toMatchObject({
      landingDrafts: [
        expect.objectContaining({ id: draft.id, content: draft.content }),
      ],
      activeLandingDraftId: draft.id,
      activeRoute: `/draft/${draft.id}`,
    });
    expect(windows.get("window-b").landingDrafts[0]).not.toHaveProperty(
      "closedOnThisDevice",
    );
    expect(shown(slot, pins)).toBe(true);

    const rollback = windows.rollbackLandingDraftMove(transfer);
    if (rollback === null) throw new Error("expected move rollback");
    await rollback;
    expect(windows.get("window-a")).toMatchObject({
      landingDrafts: [expect.objectContaining(draft)],
      activeLandingDraftId: null,
      activeRoute: null,
    });
    expect(windows.get("window-b").landingDrafts).toEqual([]);
    expect(shown(slot, pins)).toBe(false);
  });

  it("acknowledges the persisted revision and preserves opaque layout with its route", async () => {
    const perWindowState = new PerWindowState(null);

    const acknowledgement = await perWindowState.update("window-a", {
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/settings/general",
    });

    expect(acknowledgement).toEqual({
      capabilities: {
        schemaVersion: 2,
        features: ["tab-strip-layout-v2", "active-route-v1"],
      },
      revision: 1,
    });
    expect(perWindowState.get("window-a")).toMatchObject({
      revision: 1,
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/settings/general",
    });
  });

  it("acknowledges a revision only after its snapshot is durable", async () => {
    const filePath = join(tempDir, "durable-ack.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);

    const acknowledgement = await perWindowState.update("window-a", {
      activeRoute: "/settings/general",
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
    });

    const raw = await readFile(filePath, "utf8");
    expect(acknowledgement.revision).toBe(1);
    expect(JSON.parse(raw)).toMatchObject({
      windows: {
        "window-a": {
          revision: 1,
          activeRoute: "/settings/general",
        },
      },
    });
  });

  it("keeps an older v2 layout aligned with open tasks after a split side closes", async () => {
    const filePath = join(tempDir, "saved-tabs.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const leftTask = { kind: "epic", id: "tab-left" };
    const closedTask = { kind: "epic", id: "tab-right" };
    const settings = { kind: "settings", id: "settings" };
    const history = { kind: "history", id: "history" };
    const thirdTab = {
      kind: "tab",
      id: "tab:epic:tab-third",
      ref: { kind: "epic", id: "tab-third" },
    };
    const originalLayout = {
      version: 2,
      items: [
        {
          kind: "split",
          id: "task-split",
          left: { kind: "tab", ref: leftTask },
          right: { kind: "tab", ref: closedTask },
          focusedSide: "right",
          routeBackingSide: "right",
          leftRatio: 0.4,
        },
        { kind: "tab", id: "tab:settings:settings", ref: settings },
        { kind: "tab", id: "tab:history:history", ref: history },
      ] as const,
      activeItemId: null,
      systemTabs: {
        history: {
          id: "history",
          kind: "history",
          name: "History",
          lastPath: null,
        },
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
        },
      },
      activationHistory: [closedTask, leftTask],
    };
    const afterThirdOpens = {
      ...originalLayout,
      items: [...originalLayout.items, thirdTab],
    };
    const afterClose = {
      ...afterThirdOpens,
      items: [
        { kind: "tab", id: "tab:epic:tab-left", ref: leftTask },
        ...originalLayout.items.slice(1),
        thirdTab,
      ],
      activationHistory: [leftTask],
    };
    const expectDurable = async (
      expectedTabs: readonly string[],
      layout: unknown,
      route: string | null,
    ) => {
      const live = perWindowState.get("window-a");
      expect(live.epicTabs.map(({ id }) => id)).toEqual(expectedTabs);
      expect(live.tabStripLayout).toEqual(layout);
      expect(live.activeRoute).toBe(route);
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      const saved = reopened.getWindowSnapshots()["window-a"];
      expect(saved?.epicTabs.map(({ id }) => id)).toEqual(expectedTabs);
      expect(saved?.tabStripLayout).toEqual(layout);
      expect(saved?.activeRoute).toBe(route);
    };

    const opened = await perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-left", epicId: "epic-left", name: "Left task" },
        { id: "tab-right", epicId: "epic-right", name: "Right task" },
      ],
      activeTabId: "tab-right",
      tabStripLayout: originalLayout,
      activeRoute: "/epics/epic-right/tab-right?view=activity",
    });
    expect(opened.revision).toBe(1);
    await expectDurable(
      ["tab-left", "tab-right"],
      originalLayout,
      "/epics/epic-right/tab-right?view=activity",
    );

    const thirdOpened = await perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-left", epicId: "epic-left", name: "Left task" },
        { id: "tab-right", epicId: "epic-right", name: "Right task" },
        { id: "tab-third", epicId: "epic-third", name: "Third task" },
      ],
      activeTabId: "tab-third",
    });
    expect(thirdOpened.revision).toBe(2);
    await expectDurable(
      ["tab-left", "tab-right", "tab-third"],
      afterThirdOpens,
      "/epics/epic-right/tab-right?view=activity",
    );

    const closed = await perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-left", epicId: "epic-left", name: "Left task" },
        { id: "tab-third", epicId: "epic-third", name: "Third task" },
      ],
      activeTabId: "tab-left",
    });
    expect(closed.revision).toBe(3);
    await expectDurable(["tab-left", "tab-third"], afterClose, null);

    const staleLayout = await perWindowState.update("window-a", {
      tabStripLayout: originalLayout,
      activeRoute: "/epics/epic-right/tab-right?view=activity",
    });
    expect(staleLayout.revision).toBe(3);
    await expectDurable(["tab-left", "tab-third"], afterClose, null);
  });

  it("keeps the remaining flat tab selected after a late layout for a closed tab", async () => {
    const filePath = join(tempDir, "flat-tab-close.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const tabA = { kind: "epic", id: "a" };
    const tabB = { kind: "epic", id: "b" };
    const itemA = { kind: "tab", id: "tab:epic:a", ref: tabA };
    const itemB = { kind: "tab", id: "tab:epic:b", ref: tabB };
    const originalLayout = {
      version: 2,
      items: [itemA, itemB],
      activeItemId: "tab:epic:b",
      systemTabs: { history: null, settings: null },
      activationHistory: [tabB, tabA],
    };
    const layoutWithASelected = {
      ...originalLayout,
      items: [itemA],
      activeItemId: "tab:epic:a",
      activationHistory: [tabA],
    };
    const staleRoute = "/epics/epic-b/b?view=activity";
    const expectActiveA = async () => {
      expect(perWindowState.get("window-a")).toMatchObject({
        epicTabs: [{ id: "a" }],
        tabStripLayout: layoutWithASelected,
        activeRoute: null,
      });
      const reloaded = new DesktopStateStore({ filePath, logger });
      await reloaded.load();
      expect(reloaded.getWindowSnapshots()["window-a"]).toMatchObject({
        epicTabs: [{ id: "a" }],
        tabStripLayout: layoutWithASelected,
        activeRoute: null,
      });
    };

    await perWindowState.update("window-a", {
      epicTabs: [
        { id: "a", epicId: "epic-a", name: "A" },
        { id: "b", epicId: "epic-b", name: "B" },
      ],
      activeTabId: "b",
      activeRoute: staleRoute,
      tabStripLayout: originalLayout,
    });
    await perWindowState.update("window-a", {
      epicTabs: [{ id: "a", epicId: "epic-a", name: "A" }],
      activeTabId: "a",
    });
    await expectActiveA();

    await perWindowState.update("window-a", {
      tabStripLayout: originalLayout,
      activeRoute: staleRoute,
    });
    await expectActiveA();
  });

  it("propagates one failed durable update and recovers the following revision", async () => {
    const filePath = join(tempDir, "durable-retry.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const failure = new Error("disk unavailable");
    vi.spyOn(store, "setWindowSnapshots").mockRejectedValueOnce(failure);

    await expect(
      perWindowState.update("window-a", { activeRoute: "/epics" }),
    ).rejects.toBe(failure);

    const acknowledgement = await perWindowState.update("window-a", {
      activeRoute: "/settings",
    });
    expect(acknowledgement.revision).toBe(2);
    await store.flush();
    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    expect(reopened.getWindowSnapshots()["window-a"]).toMatchObject({
      revision: 2,
      activeRoute: "/settings",
    });
  });

  it("persists per-window snapshots and ownership in the desktop state file", async () => {
    const filePath = join(tempDir, "desktop-windows.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);
    const observedSnapshots: string[] = [];
    perWindowState.on("change", (change) => {
      observedSnapshots.push(change.windowId);
    });

    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { split: "left" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: DRAFT_SETTINGS_PAYLOAD,
          runSettingsKey: "original-draft-id",
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });
    perWindowState.update("window-a", {
      canvasByTabId: { "tab-b": ["nested", 1, true] },
    });
    expect(ownership.claim("tab-a", "epic-a", "window-a")).toEqual({
      ok: true,
    });
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const reloadedState = new PerWindowState(reloaded);
    const reloadedOwnership = new EpicWindowOwnership(reloaded);

    expect(reloadedState.get("window-a")).toEqual({
      revision: 2,
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: {
        "tab-a": { split: "left" },
        "tab-b": ["nested", 1, true],
      },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: DRAFT_SETTINGS_PAYLOAD,
          runSettingsKey: "original-draft-id",
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
      tabStripLayout: null,
      activeRoute: null,
    });
    expect(reloadedState.get("missing")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    expect(reloadedOwnership.getOwner("tab-a")).toBe("window-a");
    expect(observedSnapshots).toEqual(["window-a", "window-a"]);
  });

  it("clears a window: removes the snapshot, deletes the disk entry, emits empty", async () => {
    const filePath = join(tempDir, "desktop-windows-clear.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const deleteSpy = vi.spyOn(store, "deleteWindowSnapshot");
    const perWindowState = new PerWindowState(store);

    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { split: "left" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: DRAFT_SETTINGS_PAYLOAD,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    const emitted: PerWindowSnapshot[] = [];
    perWindowState.on("change", (change) => {
      emitted.push(change.snapshot);
    });

    perWindowState.clear("window-a");

    const empty = {
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    };
    // In-memory snapshot is gone -> get falls back to the empty snapshot.
    expect(perWindowState.get("window-a")).toEqual(empty);
    // Disk entry removed via the store.
    expect(deleteSpy).toHaveBeenCalledWith("window-a", false);
    // The change event carries the empty snapshot.
    expect(emitted).toEqual([empty]);

    // The cleared window does not survive a persisted reload.
    await store.flush();
    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    expect(reloaded.getWindowSnapshots()).toEqual({});
  });

  it("refuses task state sent without the bound landing admission", async () => {
    const { bind, close, windows } = await openReturnWindows(
      join(tempDir, "desktop-windows-neutral.json"),
    );
    try {
      await bind("window-a");
      const before = windows.get("window-a");
      const result = await windows.update("window-a", {
        epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
        activeTabId: "tab-a",
      });
      expect(result.landingRejected).toBe(true);
      expect(windows.get("window-a")).toEqual(before);
    } finally {
      await close();
    }
  });

  it("tags update changes as origin:update and clear changes as origin:clear", async () => {
    const filePath = join(tempDir, "desktop-windows-origin.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const deleteSpy = vi.spyOn(store, "deleteWindowSnapshot");
    const perWindowState = new PerWindowState(store);

    const origins: PerWindowStateChange["origin"][] = [];
    perWindowState.on("change", (change) => {
      origins.push(change.origin);
    });

    // A store-backed `update` emits `change` only once its durable write lands,
    // so the acknowledgement has to be awaited before the origin is observable.
    await perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    expect(origins).toEqual(["update"]);

    perWindowState.clear("window-a");
    expect(origins).toEqual(["update", "clear"]);
    // Durable delete still happens on clear (IPC only suppresses the push).
    expect(deleteSpy).toHaveBeenCalledWith("window-a", false);
    expect(perWindowState.get("window-a")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    // Wait for the queued delete before cleanup removes the directory.
    await store.flush();
  });

  it("refuses duplicate Epic claims and supports transfer/release", () => {
    const ownership = new EpicWindowOwnership(null);

    expect(ownership.claim("tab-a", "epic-a", "window-a")).toEqual({
      ok: true,
    });
    expect(ownership.claim("tab-a", "epic-a", "window-b")).toEqual({
      ok: false,
      currentOwner: "window-a",
    });
    ownership.transfer("tab-a", "window-a", "window-b");
    expect(ownership.getOwner("tab-a")).toBe("window-b");
    expect(ownership.getOwnedTabs("window-b")).toEqual(["tab-a"]);
    ownership.release("tab-a", "window-b");
    expect(ownership.getOwner("tab-a")).toBeNull();
  });

  it("releases every owned tab for a closed window", () => {
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-a", "epic-a", "window-a");
    ownership.claim("tab-b", "epic-b", "window-a");
    ownership.claim("tab-c", "epic-c", "window-b");

    ownership.releaseWindow("window-a");

    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-c", epicId: "epic-c", windowId: "window-b" },
    ]);
  });

  it("deduplicates repeated per-window tabs and drafts", () => {
    const perWindowState = new PerWindowState(null);

    perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
      ],
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: null,
          closed: null,
        },
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-a", epicId: "epic-a", name: "Alpha" },
    ]);
    expect(perWindowState.get("window-a").landingDrafts).toEqual([
      {
        id: "draft-a",
        content: { type: "doc" },
        selection: null,
        lastTouchedAt: 0,
        settings: null,
        workspace: null,
        closed: null,
      },
    ]);
  });

  it("keeps an empty-named (untitled) tab but drops malformed ones across a persisted reload", async () => {
    const filePath = join(tempDir, "desktop-windows-untitled.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.setWindowSnapshot("live-window", {
      epicTabs: [
        // Untitled epic/agent: empty name, valid id + epicId - must survive
        // the persisted-snapshot parse (the renderer derives the title).
        { id: "tab-untitled", epicId: "epic-untitled", name: "" },
        // Structurally malformed: no epicId - dropped on parse.
        { id: "tab-bad", epicId: "", name: "Bad" },
      ],
      activeTabId: "tab-untitled",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const perWindowState = new PerWindowState(reloaded);

    expect(perWindowState.get("live-window").epicTabs).toEqual([
      { id: "tab-untitled", epicId: "epic-untitled", name: "" },
    ]);
  });

  it("restores every persisted window separately under its persisted id", async () => {
    const filePath = join(tempDir, "desktop-windows.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.setWindowSnapshot("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { layout: "left" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setWindowSnapshot("window-b", {
      epicTabs: [{ id: "tab-b", epicId: "epic-b", name: "Beta" }],
      activeTabId: "tab-b",
      canvasByTabId: { "tab-b": { layout: "right" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const restorable = reloaded.getRestorableWindowEntries();
    const result = reloaded.reconcileRestoredWindows({
      liveWindowIds: restorable.map((entry) => entry.windowId),
    });
    await reloaded.flush();
    const perWindowState = new PerWindowState(reloaded);
    const ownership = new EpicWindowOwnership(reloaded);

    expect(restorable.map((entry) => entry.windowId)).toEqual([
      "window-a",
      "window-b",
    ]);
    expect(result.restoredWindowIds).toEqual(["window-a", "window-b"]);
    expect(result.removedDuplicateTabCount).toBe(0);
    // Snapshots stay separate - no fold into a single target.
    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-a", epicId: "epic-a", name: "Alpha" },
    ]);
    expect(perWindowState.get("window-b").epicTabs).toEqual([
      { id: "tab-b", epicId: "epic-b", name: "Beta" },
    ]);
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
      { tabId: "tab-b", epicId: "epic-b", windowId: "window-b" },
    ]);
  });

  it("keeps same-epic tabs with distinct tab ids within and across windows", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("window-a", {
      epicTabs: [
        { id: "tab-1", epicId: "epic-shared", name: "One" },
        { id: "tab-2", epicId: "epic-shared", name: "Two" },
      ],
      activeTabId: "tab-2",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setWindowSnapshot("window-b", {
      epicTabs: [{ id: "tab-3", epicId: "epic-shared", name: "Three" }],
      activeTabId: "tab-3",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["window-a", "window-b"],
    });
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);

    expect(result.removedDuplicateTabCount).toBe(0);
    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-1", epicId: "epic-shared", name: "One" },
      { id: "tab-2", epicId: "epic-shared", name: "Two" },
    ]);
    expect(perWindowState.get("window-b").epicTabs).toEqual([
      { id: "tab-3", epicId: "epic-shared", name: "Three" },
    ]);
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-1", epicId: "epic-shared", windowId: "window-a" },
      { tabId: "tab-2", epicId: "epic-shared", windowId: "window-a" },
      { tabId: "tab-3", epicId: "epic-shared", windowId: "window-b" },
    ]);
    await store.flush();
  });

  it("repairs cross-window duplicate tab ids as corruption, keeping the deterministic winner", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("window-a", {
      epicTabs: [{ id: "tab-dup", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-dup",
      canvasByTabId: { "tab-dup": { layout: "left" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setWindowSnapshot("window-b", {
      epicTabs: [{ id: "tab-dup", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-dup",
      canvasByTabId: { "tab-dup": { layout: "right" } },
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "tab",
            id: "tab:epic:tab-dup",
            ref: { kind: "epic", id: "tab-dup" },
          },
        ],
        activeItemId: "tab:epic:tab-dup",
        systemTabs: { history: null, settings: null },
        activationHistory: [{ kind: "epic", id: "tab-dup" }],
      },
      activeRoute: "/epics/epic-a/tab-dup?view=activity",
    });

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["window-b", "window-a"],
    });
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);

    // window-a wins deterministically (localeCompare order), window-b loses.
    expect(result.removedDuplicateTabCount).toBe(1);
    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-dup", epicId: "epic-a", name: "Alpha" },
    ]);
    expect(perWindowState.get("window-b")).toEqual({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
        activationHistory: [],
      },
      activeRoute: null,
    });
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-dup", epicId: "epic-a", windowId: "window-a" },
    ]);
    await store.flush();
  });

  it("prunes ownership for tab ids absent from the repaired live snapshots", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setOwnershipEntries([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
      { tabId: "tab-ghost", epicId: "epic-ghost", windowId: "dead-window" },
    ]);

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["window-a"],
    });
    const ownership = new EpicWindowOwnership(store);

    expect(result.prunedOwnershipCount).toBe(1);
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
    ]);
    await store.flush();
  });

  it("preserves restored empty windows while repairing derived ownership", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("empty-window", {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setOwnershipEntries([
      { tabId: "tab-ghost", epicId: "epic-ghost", windowId: "dead-window" },
    ]);

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["empty-window"],
    });
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);

    expect(result.prunedOwnershipCount).toBe(1);
    expect(perWindowState.get("empty-window")).toEqual({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    expect(ownership.snapshot()).toEqual([]);
    await store.flush();
  });
});
