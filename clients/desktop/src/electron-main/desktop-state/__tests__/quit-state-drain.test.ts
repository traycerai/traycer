import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { PerWindowLandingDraft } from "../../../ipc-contracts/window-types";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { LegacyLandingPickMigration } from "../../windows/legacy-landing-picks";
import { PerWindowState } from "../../windows/per-window-state";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
  type DesktopStateFs,
} from "../desktop-state-service";
import { drainQuitState } from "../quit-state-drain";
import { RecordingLogger } from "./desktop-state-test-support";

const ALICE = "alice";
const WINDOW = "window-1";
const RUN_KEY = "traycer-gui-app:composer-run-settings";

function settings(model: string) {
  return {
    ultracode: false,
    harnessId: "codex",
    model,
    permissionMode: "supervised",
    reasoningEffort: "low",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

function oldDraft(id: string): PerWindowLandingDraft {
  return {
    id,
    content: { type: "doc", content: [] },
    selection: null,
    lastTouchedAt: 1,
    settings: settings(`${id}-old`),
    workspace: null,
    closed: false,
  };
}

let directory: string;
const faults = { syncFails: false };
const fs: DesktopStateFs = {
  ...nodeDesktopStateFs,
  syncDirectory: (path) =>
    faults.syncFails
      ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }))
      : nodeDesktopStateFs.syncDirectory(path),
};
const launches: Launch[] = [];

interface Launch {
  readonly service: DesktopStateService;
  readonly store: DesktopStateStore;
  readonly windows: PerWindowState;
  readonly migration: LegacyLandingPickMigration;
  quit(): Promise<void>;
}

/** Main over `directory`, its account admitted and its windows restored. */
async function launch(): Promise<Launch> {
  const logger = new RecordingLogger();
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock: systemDesktopStateClock,
    logger,
  });
  const store = new DesktopStateStore({
    filePath: join(directory, "desktop-windows.json"),
    logger,
  });
  await store.load();
  await service.load();
  store.bindClearFence(service);
  const windows = new PerWindowState(store);
  const migration = new LegacyLandingPickMigration(windows, service);
  await service.loadAccount({
    requestId: "load",
    accountId: ALICE,
    importReport: { kind: "complete", values: {} },
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
  const started: Launch = {
    service,
    store,
    windows,
    migration,
    quit: () =>
      drainQuitState({
        endPicksCopy: () => migration.dispose(),
        windows: store,
        service,
      }),
  };
  launches.push(started);
  return started;
}

/** The model the account's record holds for each draft. */
async function savedModels(main: Launch): Promise<Record<string, unknown>> {
  const loaded = await main.service.loadAccount({
    requestId: "read",
    accountId: ALICE,
    importReport: { kind: "complete", values: {} },
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
  const state = loaded?.records[RUN_KEY]?.value?.state;
  if (!isFieldRecord(state)) return {};
  const picks = state.landingRunSettingsByDraftId;
  if (!isFieldRecord(picks)) return {};
  return Object.fromEntries(
    Object.entries(picks).map(([id, pick]) => [
      id,
      isFieldRecord(pick) && isFieldRecord(pick.settings)
        ? pick.settings.model
        : null,
    ]),
  );
}

async function savePick(
  main: Launch,
  draftId: string,
  model: string,
): Promise<void> {
  await main.service.setItem({
    requestId: `pick-${draftId}`,
    id: { key: RUN_KEY, accountId: ALICE },
    edit: {
      version: 2,
      fields: [
        {
          kind: "set",
          path: ["landingRunSettingsByDraftId", draftId],
          value: { settings: settings(model), followsDefault: false },
        },
      ],
    },
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-quit-drain-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  faults.syncFails = false;
  for (const main of launches.splice(0)) await main.quit();
  await rm(directory, { recursive: true, force: true });
});

describe("drainQuitState", () => {
  const STEPS = ["prepare", "eligibility", "claim", "import", "clear"] as const;

  it.each(STEPS)(
    "ends the copy of old picks after its %s step, and the next launch finishes it",
    async (last) => {
      const seed = await launch();
      await seed.windows.update(WINDOW, {
        landingDrafts: [oldDraft("kept"), oldDraft("changed")],
      });
      await seed.quit();

      const main = await launch();
      const ran: string[] = [];
      const quitting = Promise.withResolvers<void>();
      const quitAfter = <Args extends readonly unknown[], Result>(
        step: (typeof STEPS)[number],
        run: (...args: Args) => Promise<Result>,
      ) => {
        return async (...args: Args): Promise<Result> => {
          ran.push(step);
          const result = await run(...args);
          if (step === last) quitting.resolve(main.quit());
          return result;
        };
      };
      const { windows, service } = main;
      const prepare = windows.prepareLegacyLandingSnapshots.bind(windows);
      const eligibility = service.legacyLandingEligibility.bind(service);
      const claim = windows.claimLegacyLandingAccount.bind(windows);
      const importPicks = service.importLegacyLandingPicks.bind(service);
      const clear = windows.clearLegacyLandingSources.bind(windows);
      vi.spyOn(windows, "prepareLegacyLandingSnapshots").mockImplementation(
        quitAfter("prepare", prepare),
      );
      vi.spyOn(service, "legacyLandingEligibility").mockImplementation(
        quitAfter("eligibility", eligibility),
      );
      vi.spyOn(windows, "claimLegacyLandingAccount").mockImplementation(
        quitAfter("claim", claim),
      );
      vi.spyOn(service, "importLegacyLandingPicks").mockImplementation(
        quitAfter("import", importPicks),
      );
      vi.spyOn(windows, "clearLegacyLandingSources").mockImplementation(
        quitAfter("clear", clear),
      );
      main.migration.accountBound(ALICE, () => true);
      await quitting.promise;

      expect(ran).toEqual(STEPS.slice(0, STEPS.indexOf(last) + 1));
      expect(main.store.isDrained()).toBe(true);
      expect(main.service.isDrained()).toBe(true);
      vi.restoreAllMocks();

      const next = await launch();
      await savePick(next, "changed", "changed-newer");
      next.migration.accountBound(ALICE, () => true);
      await vi.waitFor(() =>
        expect(
          next.windows
            .get(WINDOW)
            .landingDrafts.map((draft) => [draft.id, draft.settings]),
        ).toEqual([
          ["kept", null],
          ["changed", null],
        ]),
      );
      await next.quit();

      expect(ran).toEqual(STEPS.slice(0, STEPS.indexOf(last) + 1));
      const reopened = await launch();
      expect(await savedModels(reopened)).toEqual({
        kept: "kept-old",
        changed: "changed-newer",
      });
      expect(
        reopened.store
          .getWindowSnapshots()
          [WINDOW]?.landingDrafts.map((draft) => draft.settings),
      ).toEqual([null, null]);
    },
  );

  it("saves the window drafts a Clear still running at quit empties", async () => {
    const main = await launch();
    await main.windows.update(WINDOW, { landingDrafts: [oldDraft("cleared")] });
    const stop = main.service.onChange((change) => {
      if (change.kind === "cleared")
        void main.windows.clearLandingDrafts(change.revision);
    });
    const cleared = main.service.clear({ requestId: "clear-at-quit" });

    await main.quit();

    expect(main.store.isDrained()).toBe(true);
    expect(
      main.store.durableWindowSnapshots()?.[WINDOW]?.landingDrafts,
    ).toEqual([]);
    await cleared;
    stop();
  });

  it("saves the pick a draft's removal prunes once that removal is on disk", async () => {
    const main = await launch();
    await main.windows.update(WINDOW, { landingDrafts: [oldDraft("sent")] });
    await savePick(main, "sent", "picked");
    await main.service.flush();
    const stop = main.windows.onDurableLandingLineage(() =>
      main.service.pruneRetiredLandingPicks((owner, accountId) =>
        accountId === null
          ? main.windows.retiredLandingPickKeysForOwner(owner)
          : main.windows.retiredLandingPickKeys(accountId),
      ),
    );
    const removed = main.windows.update(WINDOW, {
      landingDraftEdits: [
        { kind: "remove", draftId: "sent", ownershipEpoch: null },
      ],
      landingLineageEdits: [{ kind: "retire", draftId: "sent" }],
    });

    await main.quit();

    expect(main.service.isDrained()).toBe(true);
    const reopened = await launch();
    expect(await savedModels(reopened)).toEqual({});
    await removed;
    stop();
  });

  it("saves the drafts a Clear empties once it is proved, after the window file's save failed", async () => {
    const main = await launch();
    await main.windows.update(WINDOW, { landingDrafts: [oldDraft("cleared")] });
    const stop = main.service.onChange((change) => {
      if (change.kind === "cleared")
        void main.windows.clearLandingDrafts(change.revision).catch(() => {});
    });
    // The Clear's ledger is renamed, and its folder cannot be synced yet.
    faults.syncFails = true;
    const cleared = main.service.clear({ requestId: "clear-at-quit" });
    const flushRecords = main.service.flush.bind(main.service);
    const unproved = Promise.withResolvers<void>();
    vi.spyOn(main.service, "flush").mockImplementationOnce(async () => {
      await flushRecords();
      unproved.resolve();
    });
    vi.spyOn(main.store, "flush").mockImplementationOnce(async () => {
      await unproved.promise;
      expect(main.windows.get(WINDOW).landingDrafts).toHaveLength(1);
      faults.syncFails = false;
      throw new Error("disk full");
    });

    await main.quit();

    expect(main.store.isDrained()).toBe(true);
    expect(
      main.store.durableWindowSnapshots()?.[WINDOW]?.landingDrafts,
    ).toEqual([]);
    await cleared;
    stop();
  });

  it("reports no failure once the window file's own retry has saved the change", async () => {
    const main = await launch();
    const update = main.windows.update(WINDOW, {
      landingDrafts: [oldDraft("retried")],
    });
    const changes = main.store.changeCount();
    const save = main.store.flush.bind(main.store);
    const failed = Promise.withResolvers<void>();
    vi.spyOn(main.store, "flush").mockImplementationOnce(() => {
      failed.resolve();
      return Promise.reject(new Error("disk full"));
    });
    const flushRecords = main.service.flush.bind(main.service);
    vi.spyOn(main.service, "flush").mockImplementationOnce(async () => {
      await failed.promise;
      await save();
      await flushRecords();
    });

    await main.quit();

    expect(main.store.changeCount()).toBe(changes);
    expect(main.store.isDrained()).toBe(true);
    await update;
  });

  it("saves the records, then reports a window file that cannot be saved", async () => {
    const main = await launch();
    // A directory holds the window file's name.
    const blocked = join(directory, "desktop-windows.json");
    await mkdir(blocked);
    const update = main.windows.update(WINDOW, {
      landingDrafts: [oldDraft("owed")],
    });
    const refused = expect(update).rejects.toThrow();
    const saves = vi.spyOn(main.store, "flush");
    await savePick(main, "draft", "picked");

    await expect(main.quit()).rejects.toThrow(/EISDIR|ENOTEMPTY|EEXIST/u);

    expect(saves).toHaveBeenCalledTimes(1);
    expect(main.store.isDrained()).toBe(false);
    expect(main.service.unsavedStores()).toEqual([]);
    expect(main.service.isDrained()).toBe(true);
    await refused;
    await rm(blocked, { recursive: true });
  });

  it("puts back no pick of a draft removed while a resumed copy was waiting", async () => {
    const seed = await launch();
    await seed.windows.update(WINDOW, {
      landingDrafts: [oldDraft("removed"), oldDraft("kept")],
    });
    // Quit stopped the last copy once its picks were saved.
    await savePick(seed, "removed", "removed-old");
    await seed.quit();

    const main = await launch();
    const stop = main.windows.onDurableLandingLineage(() =>
      main.service.pruneRetiredLandingPicks((owner, accountId) =>
        accountId === null
          ? main.windows.retiredLandingPickKeysForOwner(owner)
          : main.windows.retiredLandingPickKeys(accountId),
      ),
    );
    const waiting = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const claim = main.windows.claimLegacyLandingAccount.bind(main.windows);
    vi.spyOn(main.windows, "claimLegacyLandingAccount").mockImplementationOnce(
      async (hash) => {
        waiting.resolve();
        await resume.promise;
        await claim(hash);
      },
    );
    main.migration.accountBound(ALICE, () => true);
    await waiting.promise;

    await main.windows.update(WINDOW, {
      landingDraftEdits: [
        { kind: "remove", draftId: "removed", ownershipEpoch: null },
      ],
      landingLineageEdits: [{ kind: "retire", draftId: "removed" }],
    });
    await main.service.flush();
    expect(await savedModels(main)).toEqual({});
    resume.resolve();
    await vi.waitFor(() =>
      expect(main.windows.get(WINDOW).landingDrafts[0].settings).toBeNull(),
    );
    await main.quit();
    stop();

    const reopened = await launch();
    expect(await savedModels(reopened)).toEqual({ kept: "kept-old" });
  });
});
