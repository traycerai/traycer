import { mkdtemp, rm } from "node:fs/promises";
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
    composerMode: "chat",
    workspace: null,
    closed: false,
  };
}

let directory: string;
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
    fs: nodeDesktopStateFs,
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
      main.service.pruneRetiredLandingPicks(() =>
        main.windows.retiredLandingPickKeys(),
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

  it("goes ahead when the window file cannot be saved, with the service's changes on disk", async () => {
    const main = await launch();
    vi.spyOn(main.store, "flush").mockRejectedValue(new Error("disk full"));
    vi.spyOn(main.store, "isDrained").mockReturnValue(false);
    await savePick(main, "draft", "picked");

    await main.quit();

    expect(main.service.unsavedStores()).toEqual([]);
    expect(main.service.isDrained()).toBe(true);
  });
});
