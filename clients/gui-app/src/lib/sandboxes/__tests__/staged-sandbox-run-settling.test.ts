import {
  harness,
  RESTING,
  stagedSandboxRuns,
} from "./staged-sandbox-run-test-support";
import { observeSandboxSetup } from "@/lib/host/return-watch";

import { budgetCatalogue } from "./sandbox-catalogue-fixture";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  environmentStatusResponseSchemaV11,
  type EnvironmentStatusResponseV11,
} from "@traycer/protocol/host/environment-schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

import type {
  SandboxCatalogueFetchResult,
  SandboxListFetchResult,
  SandboxCreateFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";

import {
  runStagedSandbox,
  STAGED_CREATE_BUDGET_MS,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type InstallLandingDraftInput,
} from "@/stores/home/landing-draft-store";

import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

import {
  created,
  DIALABLE,
  LEGACY_READY_SETTINGS,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  type RunHarness,
  SANDBOX_ID,
  SHAPE,
  WINDOW_SURFACE_KEY,
} from "./staged-sandbox-run-harness";
import * as setupEvidence from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "./sandbox-host-directory-fixture";

let surfaceCount = 0;
let surfaceKey = "";
beforeEach(() => {
  surfaceCount += 1;
  surfaceKey = composerSurfaceKey(`test-${surfaceCount}`);
});
const { run, stageOf } = stagedSandboxRuns(() => surfaceKey);

describe("runStagedSandbox settling", () => {
  it("hands off once the row is awake, configured and its host is dialable: the stage moves to handoff and the surface is pinned to the new host", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps } = harness({}, true);

    await run(false, deps);

    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      step: "delivering",
      failure: null,
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      NEW_HOST_ID,
    );
    expect(directory.refreshes).toBeGreaterThan(0);
  });

  it.each([
    { sendTaken: false, owner: false, request: NEW_HOST_ID, phase: null },
    { sendTaken: true, owner: true, request: null, phase: "handoff" },
    // The sending draft's page closed while it booted: nothing resubmits it.
    { sendTaken: true, owner: false, request: NEW_HOST_ID, phase: null },
  ])(
    "on a terminal ask, hands the terminal to the landing panel, sending nothing unless a send was taken ($sendTaken) by a draft still mounted ($owner)",
    async ({ sendTaken, owner, request, phase }) => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { openTerminal: true, sendTaken });
      if (owner) {
        onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
      }
      const { deps } = harness({}, true);

      await run(false, deps);

      expect(readStagedSandbox(surfaceKey)?.phase ?? null).toBe(phase);
      expect(
        useLandingPanelStore.getState().terminalRequest?.hostId ?? null,
      ).toBe(request);
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBe(NEW_HOST_ID);
    },
  );

  describe("a landing draft staged under its own surface", () => {
    const OFFER_DRAFT = {
      sandboxSetupOrigin: {
        hostId: "host-origin",
        epicId: "epic-1",
        environmentId: "env-1",
        repository: { owner: "acme", repo: "api" },
      },
    };
    const FIX_DRAFT = {
      sandboxSetupFixFile: {
        environmentId: "env-1",
        versionId: "version-1",
        buildId: "build-1",
        nodeId: "node-1",
      },
    };

    function installSetupDraft(
      id: string,
      extra: Pick<
        InstallLandingDraftInput,
        "sandboxSetupOrigin" | "sandboxSetupFixFile"
      >,
    ): void {
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      onTestFinished(() => {
        useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      });
      const installed = useLandingDraftStore.getState().installLandingDraft({
        id,
        content: { type: "doc", content: [{ type: "paragraph" }] },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: false,
        returnedSandbox: null,
        namedHostId: null,
        durability: "in-memory",
        ...extra,
      });
      expect(installed).toBe(true);
    }

    function draftRow(id: string) {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      if (draft === undefined) throw new Error("draft is gone");
      return draft;
    }

    it.each([
      { name: "an adopted offer draft", extra: OFFER_DRAFT, adopted: true },
      { name: "an unadopted offer draft", extra: OFFER_DRAFT, adopted: false },
      { name: "a fix draft", extra: FIX_DRAFT, adopted: false },
    ])(
      "pins the window to the sandbox for $name and leaves its row untouched, so it stays an ordinary draft",
      async ({ extra, adopted }) => {
        const id = "draft-setup";
        installSetupDraft(id, extra);
        if (adopted) {
          useLandingDraftStore.setState((state) => ({
            drafts: state.drafts.map((draft) =>
              draft.id === id
                ? {
                    ...draft,
                    adoption: { state: "adopted", hostId: "host-mirror" },
                  }
                : draft,
            ),
          }));
        }
        const ownKey = landingDraftOwnSurfaceKey(id);
        useStagedSandboxStore.getState().stage(ownKey, PERSONAL_NEW);
        useStagedSandboxStore.getState().report(ownKey, { openTerminal: true });
        const before = structuredClone(draftRow(id));
        const { deps } = harness({}, true);

        await runStagedSandbox(
          ownKey,
          false,
          { taskId: null, resume: false },
          deps,
        );

        const { selections } = useSurfaceHostSelectionStore.getState();
        expect(readStagedSandbox(ownKey)).toBeNull();
        expect(selections[WINDOW_SURFACE_KEY]).toBe(NEW_HOST_ID);
        expect(selections[ownKey]).toBeUndefined();
        expect(useLandingPanelStore.getState().terminalRequest).toMatchObject({
          surfaceKey: WINDOW_SURFACE_KEY,
          hostId: NEW_HOST_ID,
        });
        expect(draftRow(id)).toEqual(before);
      },
    );

    it("keeps the stage in handoff under its own key when a mounted draft took the send, with the window pinned so the draft's placement reaches the host and resubmits", async () => {
      const ownKey = landingDraftOwnSurfaceKey("draft-sending");
      useStagedSandboxStore.getState().stage(ownKey, PERSONAL_NEW);
      useStagedSandboxStore.getState().report(ownKey, { sendTaken: true });
      onTestFinished(holdHandoffOwner(ownKey, null, ownerGoneOnUnmount));
      const { deps } = harness({}, true);

      await runStagedSandbox(
        ownKey,
        false,
        { taskId: null, resume: false },
        deps,
      );

      expect(readStagedSandbox(ownKey)?.phase).toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[WINDOW_SURFACE_KEY],
      ).toBe(NEW_HOST_ID);
    });
  });

  it("ends a boot whose send was abandoned and not claimed again, on the new host with nothing sent", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    // A send started it; its draft closed mid-create (`holdHandoffOwner`).
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { sendTaken: false, openTerminal: false });
    const { deps } = harness({}, true);
    // Straight to the run: `run` would stand a send in for the abandoned one.
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      deps,
    );

    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      NEW_HOST_ID,
    );
  });

  it("hands a draft-started boot to the new host with nothing sent and no terminal, while its draft holds the stage", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { draftStart: true, ownerId: "draft-1" });
    onTestFinished(holdHandoffOwner(surfaceKey, "draft-1", ownerGoneOnUnmount));
    const { deps } = harness({}, true);
    const reread = vi.spyOn(deps.queryClient, "cancelQueries");

    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      deps,
    );

    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdHostId: NEW_HOST_ID,
      ownerId: "draft-1",
      sendTaken: false,
      openTerminal: false,
    });
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      NEW_HOST_ID,
    );
    // No held message waits on the settings, so nothing asks for them again.
    expect(reread).not.toHaveBeenCalled();
  });

  it("keeps a draft's restarted settings budget for a reload during its recovery", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { draftStart: true, ownerId: "draft-1" });
    onTestFinished(holdHandoffOwner(surfaceKey, "draft-1", ownerGoneOnUnmount));
    const { auth, deps, clock } = harness(
      {
        lists: [
          listOf(row({ state: "awake", guestConfigured: false })),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      deps,
    );
    const saved = stageOf().createAttempt;
    expect(stageOf().failure).toMatchObject({ kind: "settings" });
    expect(saved?.startedAt).toBe(1_000_000);
    if (!saved) throw new Error("the create kept no attempt");

    clock.now = saved.startedAt + saved.budgetMs + 1;
    const restartedAt = clock.now;
    const listSandboxes = auth.listSandboxes.bind(auth);
    let duringRecovery: typeof saved | null | undefined;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      duringRecovery ??= stageOf().createAttempt;
      return listSandboxes();
    });
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: true },
      deps,
    );

    expect(duringRecovery, "a reload would restore the expired budget").toEqual(
      { budgetMs: saved.budgetMs, startedAt: restartedAt },
    );
    expect(stageOf().phase).toBe("handoff");
  });

  const offline = offlineSandboxHost(NEW_HOST_ID);

  it.each([true, false])(
    "uses the guest answer from after reconnect (configured: %s)",
    async (guestConfigured) => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { auth, deps } = harness(
        {
          lists: [
            listOf(row({ state: "awake", guestConfigured: false })),
            listOf(row({ state: "awake", guestConfigured })),
          ],
          entries: [DIALABLE],
        },
        true,
      );

      observeSandboxSetup([offline], new Set());
      await run(false, {
        ...deps,
        sleep: async (ms) => {
          expect(stageOf().failure).toBeNull();
          observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());
          await deps.sleep(ms);
        },
      });
      expect(auth.listReads).toBeGreaterThan(1);
      if (guestConfigured) expect(stageOf().phase).toBe("handoff");
      else expect(stageOf().failure?.kind).toBe("settings");
    },
  );

  it("admits a fresh ready guest after reconnect on a legacy host", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        lists: [
          listOf(
            row({ state: "awake", guestConfigured: true, phase: "ready" }),
          ),
        ],
        entries: [DIALABLE],
      },
      true,
    );
    observeSandboxSetup([offline], new Set());
    observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());
    await run(false, deps);
    expect(auth.listReads).toBe(1);
    expect(stageOf().phase).toBe("handoff");
  });

  it("does not accept a replacement host's guest answer", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(
            row({
              state: "awake",
              hostId: "another-host",
              guestConfigured: true,
            }),
          ),
        ],
      },
      true,
    );
    await run(false, {
      ...deps,
      sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
    });
    expect(stageOf().failure?.kind).toBe("timed-out");
  });

  it("holds a settings receipt when the host goes offline during its read", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness({}, true);
    const readSettings = vi.fn(() => {
      observeSandboxSetup([offline], new Set());
      return Promise.resolve(LEGACY_READY_SETTINGS);
    });
    await run(false, {
      ...deps,
      readSettings,
      sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
    });
    expect(readSettings).toHaveBeenCalledTimes(1);
    expect(stageOf().failure?.kind).toBe("timed-out");
  });

  it("keeps polling until the host is dialable, then hands off", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps, clock } = harness(
      { entries: [null, null, DIALABLE] },
      true,
    );

    await run(false, deps);

    expect(clock.sleeps).toBe(2);
    expect(directory.lookups).toBe(4);
    expect(stageOf().phase).toBe("handoff");
  });

  it("fails with the settings code when the sandbox is awake but its settings did not apply, and does not hand off", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(
            row({
              state: "awake",
              guestConfigured: false,
              failureCode: "SETTINGS_SYNC_FAILED",
            }),
          ),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "settings",
      code: "SETTINGS_SYNC_FAILED",
      steps: { applied: [], notApplied: ["Sandbox setup"] },
    });
    expect(stageOf().phase).toBe("creating");
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });

  describe("with the host's environment status", () => {
    interface StatusItem {
      readonly kind: string;
      readonly key: string;
      readonly os: string;
      readonly desiredRevision: number;
      readonly status: string;
      readonly code: string;
      readonly args: Readonly<Record<string, null>>;
      readonly brokerEnforced: null;
      readonly minimumHostVersion: null;
      readonly appliedAs: null;
    }
    const item = (kind: string, key: string, status: string): StatusItem => ({
      kind,
      key,
      os: "any",
      desiredRevision: 3,
      status,
      code: "ok",
      args: { exitStatus: null, stage: null, durationMs: null, kind: null },
      brokerEnforced: null,
      minimumHostVersion: null,
      appliedAs: null,
    });
    const statusOf = (
      receivedRevision: number | null,
      items: readonly StatusItem[],
    ) =>
      environmentStatusResponseSchemaV11.parse({
        principal: { kind: "personal" },
        reachability: "connected",
        bindingGeneration: 1,
        desiredRevision: receivedRevision,
        receivedRevision,
        appliedRevision: receivedRevision,
        receiptAgeMs: 0,
        remoteAccess: "on",
        pendingUploads: [],
        setup: null,
        items,
      });
    const settleWith = async (
      answer: StagedSandboxRunDeps["readSettings"],
    ): Promise<void> => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps } = harness({}, true);
      await run(false, { ...deps, readSettings: answer });
    };
    const pollList = async (
      auth: RunHarness["auth"],
      deps: StagedSandboxRunDeps,
    ): Promise<void> => {
      await deps.sleep(2_000);
      await deps.queryClient.fetchQuery({
        ...sandboxListQueryOptions(auth, deps.userId, true),
        staleTime: 0,
      });
    };

    it("shows the awake step for an awake row whose guest has not reported, and hands nothing off", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps } = harness(
        { lists: [listOf(row({ state: "awake" }))] },
        true,
      );
      const readSettings = vi.fn(() => Promise.resolve("unsupported" as const));

      await run(false, {
        ...deps,
        readSettings,
        sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
      });

      expect(stageOf().step).toBe("applying");
      expect(stageOf().phase).not.toBe("handoff");
      expect(readSettings).not.toHaveBeenCalled();
    });

    it.each(["Cancel", "a host change"])(
      "does not write the awake step when %s lands during the list read",
      async (change) => {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        const { auth, deps } = harness(
          { lists: [listOf(row({ state: "awake" }))] },
          true,
        );
        const held = Promise.withResolvers<SandboxListFetchResult>();
        const listed = Promise.withResolvers<void>();
        const read = auth.listSandboxes.bind(auth);
        vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
          if (auth.requests.length === 0) return read();
          listed.resolve();
          return held.promise;
        });
        const running = run(false, {
          ...deps,
          sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
        });
        await listed.promise;
        const store = useStagedSandboxStore.getState();
        if (change === "Cancel") store.cancel(surfaceKey);
        const changed =
          change === "Cancel"
            ? Promise.resolve()
            : store.pick(surfaceKey, RESTING, RESTING.hostId);
        held.resolve(listOf(row({ state: "awake" })));
        await Promise.all([running, changed]);

        expect(readStagedSandbox(surfaceKey)?.step).not.toBe("applying");
      },
    );

    it("does not accept a matching ready row when the list read was not admitted", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps } = harness({}, true);
      observeSandboxSetup([offline], new Set());
      observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());
      const record = vi
        .spyOn(setupEvidence, "recordSetupRead")
        .mockImplementation(() => undefined);
      onTestFinished(() => record.mockRestore());
      const readSettings = vi.fn(() => Promise.resolve("unsupported" as const));

      await run(false, {
        ...deps,
        readSettings,
        sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
      });

      expect(readSettings).not.toHaveBeenCalled();
      expect(stageOf().phase).not.toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBeUndefined();
    });

    it("hands an admitted ready guest to a host that answers the settings read as unsupported, as main does", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps } = harness({}, true);
      observeSandboxSetup([offline], new Set());
      observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());

      await run(false, {
        ...deps,
        readSettings: () => Promise.resolve("unsupported"),
        sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
      });

      expect(stageOf().phase).toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBe(NEW_HOST_ID);
    });

    it("releases once when several fresh matching reads stay ready during the first slow settings read", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const readyList = () =>
        listOf(row({ state: "awake", guestConfigured: true, phase: "ready" }));
      const { auth, deps, clock } = harness(
        { lists: [readyList(), readyList(), readyList(), readyList()] },
        true,
      );
      const settingsStarted = Promise.withResolvers<void>();
      const settingsAnswer =
        Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
      const readSettings = vi.fn(() => {
        settingsStarted.resolve();
        return settingsAnswer.promise;
      });
      const running = run(false, { ...deps, readSettings });
      await settingsStarted.promise;
      const startedAt = clock.now;

      await pollList(auth, deps);
      await pollList(auth, deps);
      await pollList(auth, deps);
      expect(clock.now - startedAt).toBe(6_000);
      settingsAnswer.resolve(LEGACY_READY_SETTINGS);
      await running;

      expect(stageOf().phase).toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBe(NEW_HOST_ID);
      expect(readSettings).toHaveBeenCalledTimes(1);
      expect(auth.listReads).toBe(4);
      const readsAtHandoff = auth.listReads;
      await run(false, { ...deps, readSettings });
      expect(auth.listReads).toBe(readsAtHandoff);
    });

    it("waits for a second settings read after readiness drops and returns during the first", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const readyList = () =>
        listOf(row({ state: "awake", guestConfigured: true, phase: "ready" }));
      const failedList = () =>
        listOf(row({ state: "awake", guestConfigured: false, phase: "ready" }));
      const { auth, deps, clock } = harness(
        { lists: [readyList(), failedList(), readyList(), readyList()] },
        true,
      );
      const firstStarted = Promise.withResolvers<void>();
      const firstAnswer = Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
      const secondStarted = Promise.withResolvers<void>();
      const secondAnswer =
        Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
      let settingsReads = 0;
      const readSettings = vi.fn(() => {
        settingsReads += 1;
        if (settingsReads === 1) {
          firstStarted.resolve();
          return firstAnswer.promise;
        }
        secondStarted.resolve();
        return secondAnswer.promise;
      });
      const running = run(false, { ...deps, readSettings });
      await firstStarted.promise;
      const startedAt = clock.now;

      await pollList(auth, deps);
      await pollList(auth, deps);
      expect(clock.now - startedAt).toBe(4_000);
      firstAnswer.resolve(LEGACY_READY_SETTINGS);
      await secondStarted.promise;
      expect(stageOf().phase).not.toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBeUndefined();
      expect(readSettings).toHaveBeenCalledTimes(2);

      secondAnswer.resolve(LEGACY_READY_SETTINGS);
      await running;

      expect(stageOf().phase).toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBe(NEW_HOST_ID);
      expect(readSettings).toHaveBeenCalledTimes(2);
    });

    it.each([
      { transition: "E1 -> E2" as const, answerKind: "ready" as const },
      { transition: "E1 -> E2" as const, answerKind: "unsupported" as const },
      { transition: "E1 -> E2 -> E1" as const, answerKind: "ready" as const },
      {
        transition: "E1 -> E2 -> E1" as const,
        answerKind: "unsupported" as const,
      },
    ])(
      "discards an in-flight $answerKind settings answer when host registration moves $transition and waits for a fresh read on the current registration",
      async ({ transition, answerKind }) => {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        const entryE1 = sandboxHostEntry(NEW_HOST_ID, null);
        const entryE2 = {
          ...entryE1,
          websocketUrl: "wss://relay-e2.invalid/attach",
        };
        let liveEntry = entryE1;
        const { directory, deps, clock } = harness(
          { entries: [entryE1] },
          true,
        );
        vi.spyOn(directory, "findById").mockImplementation(() => liveEntry);
        const answerValue =
          answerKind === "ready"
            ? LEGACY_READY_SETTINGS
            : ("unsupported" as const);
        const secondStarted = Promise.withResolvers<void>();
        const secondAnswer = Promise.withResolvers<typeof answerValue>();
        let calls = 0;
        const readSettings = vi.fn(() => {
          calls += 1;
          if (calls === 1) {
            if (transition === "E1 -> E2") {
              liveEntry = entryE2;
              observeSandboxSetup([entryE2], new Set());
            } else {
              observeSandboxSetup([entryE2], new Set());
              observeSandboxSetup([entryE1], new Set());
            }
            return Promise.resolve(answerValue);
          }
          secondStarted.resolve();
          return secondAnswer.promise;
        });

        const running = run(false, { ...deps, readSettings });
        const outcome = await Promise.race([
          secondStarted.promise.then(() => "reread-started" as const),
          running.then(() => "run-settled-without-reread" as const),
        ]);
        expect(
          outcome,
          "handed off on replaced registration without re-reading",
        ).toBe("reread-started");

        expect(readSettings).toHaveBeenCalledTimes(2);
        expect(clock.sleeps).toBe(0);
        expect(stageOf().phase).not.toBe("handoff");
        expect(
          useSurfaceHostSelectionStore.getState().selections[surfaceKey],
        ).toBeUndefined();

        secondAnswer.resolve(answerValue);
        await running;

        expect(stageOf().phase).toBe("handoff");
        expect(
          useSurfaceHostSelectionStore.getState().selections[surfaceKey],
        ).toBe(NEW_HOST_ID);
        expect(readSettings).toHaveBeenCalledTimes(2);
      },
    );

    it("discards a ready settings answer when the directory changes after validation", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const entryE1 = sandboxHostEntry(NEW_HOST_ID, null);
      const entryE2 = {
        ...entryE1,
        websocketUrl: "wss://relay-e2.invalid/attach",
      };
      let liveEntry = entryE1;
      const { directory, deps } = harness({ entries: [entryE1] }, true);
      vi.spyOn(directory, "findById").mockImplementation(() => liveEntry);
      const firstStarted = Promise.withResolvers<void>();
      const firstAnswer = Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
      const secondStarted = Promise.withResolvers<void>();
      const secondAnswer =
        Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
      onTestFinished(() => {
        firstAnswer.resolve(LEGACY_READY_SETTINGS);
        secondAnswer.resolve(LEGACY_READY_SETTINGS);
      });
      let calls = 0;
      const readSettings = vi.fn(() => {
        calls += 1;
        if (calls === 1) {
          firstStarted.resolve();
          return firstAnswer.promise;
        }
        secondStarted.resolve();
        return secondAnswer.promise;
      });
      const running = run(false, { ...deps, readSettings });
      await firstStarted.promise;

      firstAnswer.resolve(LEGACY_READY_SETTINGS);
      queueMicrotask(() => {
        liveEntry = entryE2;
        observeSandboxSetup([entryE2], new Set());
      });
      const outcome = await Promise.race([
        secondStarted.promise.then(() => "reread-started" as const),
        running.then(() => "run-settled-without-reread" as const),
      ]);
      expect(
        outcome,
        "consumed a ready answer after the directory published a new registration",
      ).toBe("reread-started");
      expect(stageOf().phase).not.toBe("handoff");
      expect(stageOf().failure).toBeNull();
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBeUndefined();

      secondAnswer.resolve(LEGACY_READY_SETTINGS);
      await running;
      expect(stageOf().phase).toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBe(NEW_HOST_ID);
      expect(readSettings).toHaveBeenCalledTimes(2);
    });

    it("does not fail the stage on an in-flight failed settings receipt from a replaced registration", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const entryE1 = sandboxHostEntry(NEW_HOST_ID, null);
      const entryE2 = {
        ...entryE1,
        websocketUrl: "wss://relay-e2.invalid/attach",
      };
      let liveEntry = entryE1;
      const { directory, deps } = harness({ entries: [entryE1] }, true);
      vi.spyOn(directory, "findById").mockImplementation(() => liveEntry);
      let calls = 0;
      const readSettings = vi.fn(() => {
        calls += 1;
        if (calls === 1) {
          liveEntry = entryE2;
          observeSandboxSetup([entryE2], new Set());
          return Promise.resolve(
            statusOf(5, [item("mcp_server", "github", "failed")]),
          );
        }
        return Promise.resolve(LEGACY_READY_SETTINGS);
      });

      await run(false, { ...deps, readSettings });

      expect(readSettings).toHaveBeenCalledTimes(2);
      expect(stageOf().failure).toBeNull();
      expect(stageOf().phase).toBe("handoff");
    });

    const invalidatingLists: ReadonlyArray<
      readonly [string, SandboxSummary[][]]
    > = [
      ["removal", [[]]],
      [
        "replacement sandbox on the same host",
        [
          [
            row({
              id: "sbx_replacement",
              state: "awake",
              guestConfigured: true,
              phase: "ready",
            }),
          ],
        ],
      ],
      [
        "replacement host",
        [
          [
            row({
              id: "sbx_replacement",
              hostId: "other-host",
              state: "awake",
              guestConfigured: true,
              phase: "ready",
            }),
          ],
        ],
      ],
      [
        "removal followed by an identical ready pair",
        [
          [],
          [
            row({
              state: "awake",
              guestConfigured: true,
              phase: "ready",
            }),
          ],
        ],
      ],
    ];

    it.each(invalidatingLists)(
      "holds the settings completion during a fresh list %s",
      async (_label, answers) => {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        const ready = row({
          state: "awake",
          guestConfigured: true,
          phase: "ready",
        });
        const { auth, deps } = harness(
          {
            lists: [
              listOf(ready),
              ...answers.map((sandboxes) => ({
                kind: "ok" as const,
                response: { sandboxes },
              })),
            ],
          },
          true,
        );
        const readSettings = vi.fn(async () => {
          for (let index = 0; index < answers.length; index += 1) {
            await deps.queryClient.fetchQuery({
              ...sandboxListQueryOptions(auth, deps.userId, true),
              staleTime: 0,
            });
          }
          return LEGACY_READY_SETTINGS;
        });

        await run(false, {
          ...deps,
          readSettings,
          sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
        });

        expect(readSettings).toHaveBeenCalledTimes(1);
        expect(auth.listReads).toBeGreaterThan(1);
        expect(stageOf().phase).not.toBe("handoff");
        expect(
          useSurfaceHostSelectionStore.getState().selections[surfaceKey],
        ).toBeUndefined();
      },
    );

    it.each([
      { ask: "message", openTerminal: false },
      { ask: "terminal", openTerminal: true },
    ])(
      "gives no hand-off, host pin or terminal request when the row is removed, not returned, while the settings read is out ($ask)",
      async ({ openTerminal }) => {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        useStagedSandboxStore.getState().report(surfaceKey, { openTerminal });
        const { auth, deps } = harness(
          {
            lists: [
              listOf(
                row({ state: "awake", guestConfigured: true, phase: "ready" }),
              ),
              { kind: "ok" as const, response: { sandboxes: [] } },
            ],
          },
          true,
        );
        const readSettings = vi.fn(async () => {
          await deps.queryClient.fetchQuery({
            ...sandboxListQueryOptions(auth, deps.userId, true),
            staleTime: 0,
          });
          return LEGACY_READY_SETTINGS;
        });

        await run(false, {
          ...deps,
          readSettings,
          sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS),
        });

        expect(readSettings).toHaveBeenCalledTimes(1);
        expect(stageOf().phase).not.toBe("handoff");
        expect(
          useSurfaceHostSelectionStore.getState().selections[surfaceKey],
        ).toBeUndefined();
        expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
      },
    );

    it("offline evidence waits through an unreported guest even with ready settings", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { auth, deps } = harness(
        {
          lists: [false, null, true].map((guestConfigured) =>
            listOf(row({ state: "awake", guestConfigured, phase: "ready" })),
          ),
          entries: [DIALABLE],
        },
        true,
      );
      observeSandboxSetup([offline], new Set());
      const readSettings = vi.fn(() => Promise.resolve(statusOf(5, [])));
      await run(false, {
        ...deps,
        readSettings,
        sleep: async (ms) => {
          observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());
          await deps.sleep(ms);
        },
      });
      expect(auth.listReads, "unreported guest released send").toBe(3);
      expect(readSettings).toHaveBeenCalledTimes(1);
      expect(stageOf().phase).toBe("handoff");
    });

    it("does not hand off when a fresh true guest report still has a non-ready phase", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { auth, deps } = harness(
        {
          lists: [
            listOf(
              row({ state: "awake", guestConfigured: false, phase: "ready" }),
            ),
            listOf(
              row({ state: "awake", guestConfigured: true, phase: "starting" }),
            ),
          ],
          entries: [DIALABLE],
        },
        true,
      );
      observeSandboxSetup([offline], new Set());
      const readSettings = vi.fn(() => Promise.resolve(LEGACY_READY_SETTINGS));

      await run(false, {
        ...deps,
        readSettings,
        sleep: async (ms) => {
          observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());
          await deps.sleep(ms);
        },
      });

      expect(auth.listReads).toBeGreaterThan(1);
      expect(readSettings).not.toHaveBeenCalled();
      expect(stageOf().phase).not.toBe("handoff");
    });

    it("fails with the failed step named, never a raw item key, when an MCP server did not apply", async () => {
      await settleWith(() =>
        Promise.resolve(
          statusOf(5, [
            item("secret", "sec-1", "applied"),
            item("mcp_server", "github", "failed"),
          ]),
        ),
      );

      expect(stageOf().failure).toMatchObject({
        kind: "settings",
        steps: { applied: ["Secrets"], notApplied: ["MCP servers"] },
      });
      expect(stageOf().phase).toBe("creating");
    });

    it("hands off past a key the sandbox does not use: not_used is neither a failure nor a wait", async () => {
      await settleWith(() =>
        Promise.resolve(
          statusOf(5, [
            item("env_override", "claude:ANTHROPIC_API_KEY", "not_used"),
            item("variable", "REGION", "applied"),
          ]),
        ),
      );

      expect(stageOf().phase).toBe("handoff");
      expect(stageOf().failure).toBeNull();
    });

    /** Resumes a person's own awake sandbox that stopped sharing, whose status reads Local with `setup`. */
    const resumeLocalWith = async (
      setup: EnvironmentStatusResponseV11["setup"],
    ): Promise<void> => {
      useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
      const { deps } = harness(
        {
          lists: [
            listOf(
              sandboxSummaryFixture({
                id: "sbx_resting",
                hostId: "host-resting",
                state: "awake",
                guestConfigured: true,
                phase: "ready",
              }),
            ),
          ],
          entries: [{ ...DIALABLE, hostId: "host-resting" }],
        },
        true,
      );
      await run(false, {
        ...deps,
        readSettings: () =>
          Promise.resolve({
            ...statusOf(null, []),
            principal: null,
            bindingGeneration: null,
            desiredRevision: null,
            sandboxSettingsOperationId: null,
            planes: { records: "stopped", broker: "stopped", room: "stopped" },
            setup,
          }),
      });
    };

    it("hands off a person's own sandbox that stopped sharing, being resumed: Local has no settings to wait for", async () => {
      await resumeLocalWith(null);

      expect(stageOf()).toMatchObject({
        phase: "handoff",
        createdSandboxId: "sbx_resting",
        step: "delivering",
        failure: null,
      });
    });

    it.each([
      { stage: "moving_settings", state: "running" },
      { stage: "applying", state: "running" },
    ] as const)(
      "holds the send at applying while a Move at $stage runs on a resumed Local sandbox",
      async (setup) => {
        await resumeLocalWith(setup);

        expect(stageOf().phase).not.toBe("handoff");
        expect(stageOf().failure).toEqual({
          kind: "timed-out",
          step: "applying",
        });
      },
    );

    it("waits for the current revision even when every item receipt is applied", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps, clock } = harness({}, true);
      const oldReceipt = {
        ...statusOf(5, [item("variable", "REGION", "applied")]),
        sandboxSettingsOperationId: "settings-op",
        desiredRevision: 6,
        receivedRevision: 6,
      };
      let reads = 0;

      await run(false, {
        ...deps,
        readSettings: () =>
          Promise.resolve(
            reads++ === 0
              ? oldReceipt
              : {
                  ...oldReceipt,
                  appliedRevision: 6,
                },
          ),
      });

      expect(clock.sleeps).toBe(1);
      expect(stageOf().phase).toBe("handoff");
    });

    it("fails a failed applying setup immediately despite old applied item receipts", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps, clock } = harness({}, true);
      const failedSetup = {
        ...statusOf(5, [item("variable", "REGION", "applied")]),
        sandboxSettingsOperationId: "settings-op",
        desiredRevision: 6,
        setup: { stage: "applying", state: "failed" },
      };

      await run(false, {
        ...deps,
        readSettings: () => Promise.resolve(failedSetup),
      });

      expect(clock.sleeps).toBe(0);
      expect(stageOf().failure).toEqual({
        kind: "settings",
        code: "SBX-0520",
        steps: { applied: [], notApplied: ["Sandbox setup"] },
      });
      expect(stageOf().phase).toBe("creating");
    });

    it.each([
      ["a read that failed", () => Promise.resolve(null)],
      [
        "a status before the first revision was received",
        () => Promise.resolve(statusOf(null, [])),
      ],
      [
        "an explicit settings operation still pending",
        () =>
          Promise.resolve({
            ...statusOf(5, [item("variable", "REGION", "applied")]),
            sandboxSettingsOperationId: null,
          }),
      ],
      [
        "a status with no principal, though a received revision is cached",
        () =>
          Promise.resolve({
            ...statusOf(5, [item("variable", "REGION", "applied")]),
            principal: null,
          }),
      ],
      [
        "an item with a status this app does not know",
        () =>
          Promise.resolve(
            statusOf(5, [item("variable", "REGION", "some_future_status")]),
          ),
      ],
      [
        "an item still pending",
        () =>
          Promise.resolve(statusOf(5, [item("variable", "REGION", "pending")])),
      ],
    ])("holds the send on %s, never handing off", async (_name, answer) => {
      await settleWith(answer);

      expect(stageOf().phase).not.toBe("handoff");
      expect(stageOf().failure).toMatchObject({ kind: "timed-out" });
    });
  });

  it("fails with the row's code when the sandbox fails after the create was accepted", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(
            row({ state: "failed", failureCode: "PROVIDER_CREATE_FAILED" }),
          ),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "booting",
      gone: false,
    });
  });

  it("ignores a failed read of the list and keeps waiting", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps, clock } = harness(
      {
        lists: [
          { kind: "network-error", detail: "offline" },
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(clock.sleeps).toBe(1);
    expect(stageOf().phase).toBe("handoff");
  });

  it("hands off a Windows create beyond six minutes when the catalogue is unavailable", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: { ...SHAPE, os: "windows" },
      name: "",
      wakeString: null,
    });
    const creating = row({
      state: "creating",
      os: "windows",
      provider: "gce-windows",
    });
    const { auth, deps, clock } = harness({}, true);
    vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
      Promise.resolve(
        listOf(
          clock.now >= 1_000_000 + 12 * 60_000
            ? {
                ...creating,
                state: "awake",
                guestConfigured: true,
                phase: "ready",
              }
            : creating,
        ),
      ),
    );

    await run(false, deps);

    expect(clock.now - 1_000_000).toBeGreaterThanOrEqual(12 * 60_000);
    expect(stageOf().phase).toBe("handoff");
  });

  it("waits beyond the legacy deadline for a fresh 480 second provider create budget", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: budgetCatalogue(480_000),
    });
    const sleep = deps.sleep;
    let legacyDeadlinePhase: string | undefined;
    let legacyDeadlineFailure: object | null | undefined;
    await run(false, {
      ...deps,
      sleep: async (ms) => {
        await sleep(ms);
        if (clock.now - 1_000_000 === 360_000) {
          legacyDeadlinePhase = stageOf().phase;
          legacyDeadlineFailure = stageOf().failure;
        }
      },
    });
    expect(legacyDeadlinePhase).toBe("creating");
    expect(legacyDeadlineFailure).toBeNull();
    expect(clock.now - 1_000_000).toBe(480_000);
    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("offline"))],
    [
      "answers a network error",
      () =>
        Promise.resolve({ kind: "network-error" as const, detail: "offline" }),
    ],
  ])(
    "still sends the create and waits the 360 second floor when the fresh catalogue read %s, after reading the projected context",
    async (_name, answer) => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { auth, deps, clock } = harness(
        { lists: [listOf(row({ state: "creating" }))] },
        true,
      );
      const preflight = vi
        .spyOn(auth, "getSandboxCatalogue")
        .mockImplementation(answer);

      await run(false, deps);

      expect(preflight).toHaveBeenCalledTimes(1);
      expect(preflight).toHaveBeenCalledWith({
        environmentId: null,
        os: SHAPE.os,
        cpus: SHAPE.cpus,
        memoryMb: SHAPE.memoryMb,
        diskMb: SHAPE.diskMb,
        region: SHAPE.region,
      });
      expect(auth.requests).toHaveLength(1);
      expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
      expect(stageOf().createAttempt).toEqual({
        budgetMs: STAGED_CREATE_BUDGET_MS,
        startedAt: 1_000_000,
      });
      expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
    },
  );

  it.each([
    [
      "accepts a late catalogue",
      (release: (result: SandboxCatalogueFetchResult) => void) =>
        release({ kind: "ok", catalogue: budgetCatalogue(600_000) }),
      "success",
    ],
    [
      "accepts a late rejection",
      (release: (result: SandboxCatalogueFetchResult) => void) =>
        release({ kind: "network-error", detail: "offline" }),
      "error",
    ],
  ] as const)(
    "sends the create at once beside a stalled catalogue read, on the stored 360 second floor, while the shared query still %s",
    async (_name, settle, queryStatus) => {
      vi.useFakeTimers();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        let attemptAtCreate: StagedSandbox["createAttempt"] = null;
        const { auth, deps, clock } = harness(
          {
            createSandbox: () => {
              attemptAtCreate = stageOf().createAttempt;
              return created;
            },
            lists: [listOf(row({ state: "creating" }))],
          },
          true,
        );
        let release: (result: SandboxCatalogueFetchResult) => void = () =>
          undefined;
        const preflight = vi.spyOn(auth, "getSandboxCatalogue").mockReturnValue(
          new Promise((resolve) => {
            release = resolve;
          }),
        );

        const running = run(false, deps);
        await vi.advanceTimersByTimeAsync(0);
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(auth.requests).toHaveLength(1);
        const floor = {
          budgetMs: STAGED_CREATE_BUDGET_MS,
          startedAt: 1_000_000,
        };
        expect(attemptAtCreate).toEqual(floor);
        await running;

        expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
        expect(stageOf().failure).toEqual({
          kind: "timed-out",
          step: "booting",
        });

        // The query was not cancelled: the late answer still lands in it, and
        // leaves the ended run's wait as the run left it.
        settle(release);
        await vi.advanceTimersByTimeAsync(0);
        const [query] = deps.queryClient.getQueryCache().getAll();
        expect(query.state.status).toBe(queryStatus);
        expect(stageOf().createAttempt).toEqual(floor);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
        vi.useRealTimers();
      }
    },
  );

  describe("a catalogue answer that lands after the create left", () => {
    /** A run whose catalogue answer lands `when`, its sandbox never ready. */
    async function runWithLateAnswer(
      when: "before the create answers" | "while the sandbox boots",
      answer: SandboxCatalogueFetchResult,
    ) {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
      onTestFinished(() => catalogue.resolve(answer));
      const answersAt = 1_000_000 + 100_000;
      const { auth, deps, clock } = harness(
        {
          createSandbox: () => {
            if (when === "before the create answers") catalogue.resolve(answer);
            return created;
          },
          lists: [listOf(row({ state: "creating" }))],
        },
        true,
      );
      vi.spyOn(auth, "getSandboxCatalogue").mockReturnValue(catalogue.promise);
      const { sleep } = deps;
      let phaseAtFloor: string | null = null;
      await run(false, {
        ...deps,
        sleep: async (ms) => {
          await sleep(ms);
          if (clock.now === answersAt) catalogue.resolve(answer);
          if (clock.now === 1_000_000 + STAGED_CREATE_BUDGET_MS)
            phaseAtFloor =
              stageOf().failure === null ? stageOf().phase : "failed";
        },
      });
      expect(phaseAtFloor).toBe("creating");
      expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
      return {
        waitedMs: clock.now - 1_000_000,
        attempt: stageOf().createAttempt,
      };
    }

    it.each(["before the create answers", "while the sandbox boots"] as const)(
      "raises the stored wait and the time the run gives up %s",
      async (when) => {
        expect(
          await runWithLateAnswer(when, {
            kind: "ok",
            catalogue: budgetCatalogue(480_000),
          }),
        ).toEqual({
          waitedMs: 480_000,
          attempt: { budgetMs: 480_000, startedAt: 1_000_000 },
        });
      },
    );

    it.each([
      [
        "a lower bound",
        { kind: "ok" as const, catalogue: budgetCatalogue(120_000) },
      ],
      ["no answer", { kind: "network-error" as const, detail: "offline" }],
    ])("keeps the stored wait on %s", async (_name, answer) => {
      expect(
        await runWithLateAnswer("while the sandbox boots", answer),
      ).toEqual({
        waitedMs: STAGED_CREATE_BUDGET_MS,
        attempt: { budgetMs: STAGED_CREATE_BUDGET_MS, startedAt: 1_000_000 },
      });
    });

    it("raises the wait of a cancelled run that a later send takes up again", async () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, PERSONAL_NEW);
      const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
      const createAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
      const answer = {
        kind: "ok" as const,
        catalogue: budgetCatalogue(480_000),
      };
      onTestFinished(() => {
        catalogue.resolve(answer);
        createAnswer.resolve(created);
      });
      const { auth, deps, clock } = harness(
        {
          createSandbox: () => createAnswer.promise,
          lists: [listOf(row({ state: "creating" }))],
        },
        true,
      );
      vi.spyOn(auth, "getSandboxCatalogue").mockReturnValue(catalogue.promise);
      const cancelled = run(false, deps);
      await vi.advanceTimersByTimeAsync(0);
      expect(auth.requests).toHaveLength(1);

      store.cancel(surfaceKey);
      catalogue.resolve(answer);
      await vi.advanceTimersByTimeAsync(0);
      expect(stageOf().phase).toBe("staged");
      const again = run(false, deps);
      await vi.advanceTimersByTimeAsync(0);
      expect(stageOf().phase).toBe("creating");
      createAnswer.resolve(created);
      await Promise.all([cancelled, again]);

      expect(auth.requests).toHaveLength(1);
      expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
      expect({
        waitedMs: clock.now - 1_000_000,
        attempt: stageOf().createAttempt,
      }).toEqual({
        waitedMs: 480_000,
        attempt: { budgetMs: 480_000, startedAt: 1_000_000 },
      });
    });

    it("leaves the wait once the account that asked has signed in anew", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
      const answer = {
        kind: "ok" as const,
        catalogue: budgetCatalogue(600_000),
      };
      onTestFinished(() => catalogue.resolve(answer));
      const { auth, deps } = harness(
        {
          createSandbox: () => {
            generation.mockReturnValue(2);
            catalogue.resolve(answer);
            return created;
          },
          lists: [listOf(row({ state: "creating" }))],
        },
        true,
      );
      const generation = vi
        .spyOn(auth, "getAccountGeneration")
        .mockReturnValue(1);
      vi.spyOn(auth, "getSandboxCatalogue").mockReturnValue(catalogue.promise);

      await run(false, deps);

      expect(auth.requests).toHaveLength(1);
      expect(stageOf().createAttempt).toEqual({
        budgetMs: STAGED_CREATE_BUDGET_MS,
        startedAt: 1_000_000,
      });
    });

    it("leaves the wait of the run that replaced the one that asked", async () => {
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, PERSONAL_NEW);
      const firstCatalogue =
        Promise.withResolvers<SandboxCatalogueFetchResult>();
      const firstCreate = Promise.withResolvers<SandboxCreateFetchResult>();
      const firstLeft = Promise.withResolvers<void>();
      const answer = {
        kind: "ok" as const,
        catalogue: budgetCatalogue(600_000),
      };
      const lost = { kind: "network-error" as const, detail: "offline" };
      onTestFinished(() => {
        firstCatalogue.resolve(answer);
        firstCreate.resolve(lost);
      });
      const { auth, deps, clock } = harness(
        {
          createSandbox: () => {
            if (auth.requests.length > 1) return created;
            firstLeft.resolve();
            return firstCreate.promise;
          },
          lists: [listOf(row({ state: "creating" }))],
        },
        true,
      );
      vi.spyOn(auth, "getSandboxCatalogue")
        .mockReturnValueOnce(firstCatalogue.promise)
        .mockResolvedValue(lost);
      const replaced = run(false, deps);
      await firstLeft.promise;

      // Another shape, so its catalogue read is its own.
      await store.pick(
        surfaceKey,
        {
          kind: "new",
          configuration: { kind: "personal" },
          shape: { ...SHAPE, cpus: 4, memoryMb: 8_192 },
          name: "",
          wakeString: null,
        },
        null,
      );
      const { sleep } = deps;
      await run(false, {
        ...deps,
        sleep: async (ms) => {
          await sleep(ms);
          if (clock.now === 1_000_000 + 100_000) {
            firstCatalogue.resolve(answer);
            firstCreate.resolve(lost);
            await replaced;
          }
        },
      });

      expect(auth.requests).toHaveLength(2);
      expect(auth.requests[1].clientRequestId).not.toBe(
        auth.requests[0].clientRequestId,
      );
      expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
      expect(stageOf().createAttempt).toEqual({
        budgetMs: STAGED_CREATE_BUDGET_MS,
        startedAt: 1_000_000,
      });
    });
  });

  it("times out when the budget runs out with the sandbox still on its way", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
    expect(stageOf().phase).toBe("creating");
    // The clock only moves by the loop's own sleeps: 360 s of 2 s polls.
    expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
    expect(auth.listReads).toBe(STAGED_CREATE_BUDGET_MS / 2_000);
  });

  it("stops reporting when the stage was cancelled during the wait", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const sleep = deps.sleep;
    let cancelled = false;
    const cancelling: StagedSandboxRunDeps = {
      ...deps,
      sleep: (ms) => {
        if (!cancelled) {
          cancelled = true;
          useStagedSandboxStore.getState().cancel(surfaceKey);
        }
        return sleep(ms);
      },
    };

    await run(false, cancelling);

    expect(stageOf()).toMatchObject({ phase: "staged", failure: null });
  });
});
