import { createPendingStageStorage } from "@/lib/sandboxes/pending-stage-storage";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { budgetCatalogue } from "./sandbox-catalogue-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { environmentStatusResponseSchemaV11 } from "@traycer/protocol/host/environment-schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxCatalogueFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_RATE_LIMIT_FIXTURE } from "@traycer/protocol/host/__tests__/sandbox-rate-limit-fixture";
import {
  createFailure,
  runStagedSandbox,
  settleVerdict,
  STAGED_CREATE_BUDGET_MS,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type InstallLandingDraftInput,
} from "@/stores/home/landing-draft-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  installSetupOriginDraft,
  SETUP_ORIGIN,
} from "@/hooks/sandbox-setup/__tests__/sandbox-setup-origin-fixture";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { resetTabsStoreForTest } from "@/stores/tabs/test-support/tabs-store-fixtures";
import { withoutTabRecovery } from "@/lib/tab-recovery/history";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  handoffOwnerLive,
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  stagedCreateNeedsFreshKey,
  stagedSandboxRested,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  created,
  DIALABLE,
  harness as baseHarness,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  type RunHarness,
  SANDBOX_ID,
  SHAPE,
  ScriptedDirectory,
  type Script,
  WINDOW_SURFACE_KEY,
} from "./staged-sandbox-run-harness";

const TEAM_NEW: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
  shape: SHAPE,
  name: "review-box",
  wakeString: null,
};

const RESTING: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-resting",
  sandboxId: "sbx_resting",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

let surfaceCount = 0;
let surfaceKey = "";
const directories: ScriptedDirectory[] = [];

function harness(overrides: Partial<Script>, wakeResult: boolean) {
  const built = baseHarness(overrides, wakeResult, 1_000_000);
  directories.push(built.directory);
  return built;
}

function run(fresh: boolean, deps: StagedSandboxRunDeps): Promise<void> {
  // A run starts from a send, made by a draft whose composer is mounted,
  // unless the case set up its own ask.
  const stage = readStagedSandbox(surfaceKey);
  if (stage !== null && !stage.sendTaken && !stage.openTerminal) {
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  }
  return runStagedSandbox(
    surfaceKey,
    fresh,
    { taskId: null, resume: false },
    deps,
  );
}

function stageOf() {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) throw new Error("nothing staged");
  return stage;
}

beforeEach(() => {
  surfaceCount += 1;
  surfaceKey = `landing:test-${surfaceCount}`;
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useLandingPanelStore.getState().resetForTests();
});

afterEach(() => {
  while (directories.length > 0) directories.pop()?.dispose();
});

describe("runStagedSandbox creating", () => {
  it("sends the create with the stage's idempotency key, no task, not burst, and the resting window", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);

    await run(false, deps);

    expect(auth.requests).toHaveLength(1);
    const [request] = auth.requests;
    expect(request).toMatchObject({
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      region: "us-east",
      idleMinutes: 30,
      burst: false,
      createdByTaskId: null,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: 4_320,
      displayName: stageOf().target.name,
    });
    expect(request.clientRequestId).not.toBeNull();
    expect(request.clientRequestId).toBe(stageOf().clientRequestId);
    expect(auth.environmentReads).toEqual([]);
  });

  it("sends a resting period the sheet cleared as 0, never as the configuration default", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: { ...SHAPE, destroyAfterRestingMinutes: null },
      name: "",
      wakeString: null,
    });
    const { auth, deps } = harness({}, true);

    await run(false, deps);

    expect(auth.requests[0].destroyAfterRestingMinutes).toBe(0);
  });

  it("names the surface's task on a create made inside one", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);

    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: "epic-1", resume: false },
      deps,
    );

    expect(auth.requests[0].createdByTaskId).toBe("epic-1");
  });

  it("creates a team sandbox in the team's environment under the name the sheet set", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, TEAM_NEW);
    const { auth, deps } = harness({}, true);

    await run(false, deps);

    expect(auth.environmentReads).toEqual(["team-acme"]);
    expect(auth.requests[0]).toMatchObject({
      environmentId: "env-acme",
      displayName: "review-box",
    });
  });

  it("says unavailable and creates nothing when the team's environment cannot be read", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, TEAM_NEW);
    const { auth, deps } = harness(
      { teamEnvironment: { kind: "not-a-member" } },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(stageOf().failure).toEqual({
      kind: "unavailable",
      freshCreateKey: false,
    });
  });

  it("repeats the create with the same key after a refusal, and a fresh run mints a new one", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => ({
          kind: "network-error",
          detail: "the request never completed",
        }),
      },
      true,
    );

    await run(false, deps);
    await run(false, deps);
    await run(true, deps);

    const [first, second, third] = auth.requests.map(
      (request) => request.clientRequestId,
    );
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("reports the create's own queued rateLimit onto the stage while still waiting, and a fresh poll with none clears it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        createSandbox: () => ({
          kind: "ok",
          accepted: {
            sandboxId: SANDBOX_ID,
            hostId: NEW_HOST_ID,
            sandbox: row({ state: "creating", ...SANDBOX_RATE_LIMIT_FIXTURE }),
          },
        }),
        lists: [
          listOf(row({ state: "creating", ...SANDBOX_RATE_LIMIT_FIXTURE })),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );
    const sleep = deps.sleep;
    const seenAtEachPoll: Array<SandboxSummary["rateLimit"] | null> = [];
    const observing: StagedSandboxRunDeps = {
      ...deps,
      sleep: (ms) => {
        seenAtEachPoll.push(stageOf().rateLimit ?? null);
        return sleep(ms);
      },
    };

    await run(false, observing);

    // Still waiting, under the vendor's quota: the queued state is on the
    // stage for the setup line to read.
    expect(seenAtEachPoll).toEqual([SANDBOX_RATE_LIMIT_FIXTURE.rateLimit]);
    // The quota lifted: the next real poll clears the stale queue, not
    // leaving the last-known wait stuck on the stage.
    expect(stageOf().rateLimit).toBeNull();
    expect(stageOf().phase).toBe("handoff");
  });
});

describe("runStagedSandbox through the query cache", () => {
  it("leaves the row it waited on in the list every surface reads", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness({}, true);

    await run(false, deps);

    // The key holds the live AuthService, whose hash moves with the scripted
    // auth's counters, so the list is found by its prefix.
    expect(
      deps.queryClient
        .getQueriesData({ queryKey: ["auth", "registered-hosts", "sandboxes"] })
        .map(([, data]) => data),
    ).toEqual([
      { sandboxes: [row({ state: "awake", guestConfigured: true })] },
    ]);
  });

  it("does not let a first list read still in flight, begun before a wake, read its old row as a rest", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, wake, deps } = harness(
      { entries: [{ ...DIALABLE, hostId: "host-resting" }] },
      true,
    );
    const rowOf = (state: SandboxSummary["state"]) =>
      sandboxSummaryFixture({
        id: "sbx_resting",
        hostId: "host-resting",
        state,
        guestConfigured: true,
      });
    // The first-ever read is held open; every later one answers awake. The
    // key hashes the auth's own state, which drifts as the fake runner host
    // reports events, so pin it to one value for the run's reads to join.
    Object.defineProperty(auth, "toJSON", { value: () => "scripted-auth" });
    let release: (result: SandboxListFetchResult) => void = () => undefined;
    let reads = 0;
    auth.listSandboxes = () => {
      reads += 1;
      if (reads > 1) return Promise.resolve(listOf(rowOf("awake")));
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    void deps.queryClient.prefetchQuery(
      sandboxListQueryOptions(auth, deps.userId, true),
    );
    expect(reads).toBe(1);

    // The read begun before the wake answers with its old row at the moment
    // the wait asks for a fresh one: joined, it would read as a rest.
    const { queryClient } = deps;
    const original = queryClient.fetchQuery.bind(queryClient);
    vi.spyOn(queryClient, "fetchQuery").mockImplementation((options) => {
      const pending = original(options);
      release(listOf(rowOf("suspended")));
      return pending;
    });

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(stageOf().failure).toBeNull();
    expect(stageOf().phase).toBe("handoff");
  });

  it("refreshes the directory and the lists when the create is refused", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps } = harness(
      { createSandbox: () => refusal(502, "provider_failed") },
      true,
    );
    const invalidate = vi.spyOn(deps.queryClient, "invalidateQueries");

    await run(false, deps);

    expect(directory.refreshes).toBe(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: authQueryKeys.registeredHostsAll(),
    });
  });
});

describe("runStagedSandbox on a created sandbox the list has not shown yet", () => {
  const awake = listOf(row({ state: "awake", guestConfigured: true }));
  const missing: SandboxListFetchResult = {
    kind: "ok",
    response: { sandboxes: [] },
  };

  it("keeps the old reading for a stage that is no pending send's: no record of an accepted create, so a missing row is gone", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({ lists: [missing, missing, awake] }, true);

    await run(false, deps);

    expect(auth.listReads).toBe(1);
    expect(stageOf().failure).toMatchObject({ kind: "failed", code: "gone" });
  });
});

describe("runStagedSandbox refusals", () => {
  it("stops on a create that threw instead of waiting forever", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    vi.spyOn(auth, "createSandbox").mockRejectedValueOnce(
      new Error("createSandbox.request.destroyAfterRestingMinutes"),
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "unverified",
      freshCreateKey: false,
    });
  });

  it("maps insufficient_credit to the credits failure with the shortfall", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        createSandbox: () => ({
          ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
          shortfallMc: 1_200_000,
          creditSource: "personal",
        }),
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "credits",
      shortfallMc: 1_200_000,
      creditSource: "personal",
      freshCreateKey: true,
    });
    expect(stageOf().phase).toBe("creating");
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });

  it.each([
    [
      "an unverifiable balance",
      {
        ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
        reason: "unverified",
      },
      { kind: "unverified", freshCreateKey: true },
    ],
    [
      "a shape the region does not offer",
      refusal(400, SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED),
      { kind: "shape", freshCreateKey: true },
    ],
    [
      "an unavailable provider",
      refusal(503, SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE),
      { kind: "unavailable", freshCreateKey: true },
    ],
    [
      "a request that never completed",
      { kind: "network-error" as const, detail: "offline" },
      { kind: "unverified", freshCreateKey: false },
    ],
  ] as const)("maps %s", (_name, failure, expected) => {
    expect(createFailure(failure, null)).toEqual(expected);
  });

  it("carries any other refusal as its own sentence", () => {
    const failure = createFailure(refusal(409, "sandbox_busy"), "Acme");
    expect(failure.kind).toBe("refused");
  });
});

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
        composerMode: "chat",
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

  it("keeps polling until the host is dialable, then hands off", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps, clock } = harness(
      { entries: [null, null, DIALABLE] },
      true,
    );

    await run(false, deps);

    expect(clock.sleeps).toBe(2);
    expect(directory.lookups).toBe(3);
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
    "bounds a stalled catalogue preflight at 2000 ms, then creates on the 360 second floor while the shared query still %s",
    async (_name, settle, queryStatus) => {
      vi.useFakeTimers();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        const { auth, deps, clock } = harness(
          { lists: [listOf(row({ state: "creating" }))] },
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
        await vi.advanceTimersByTimeAsync(1_999);
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(auth.requests).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(auth.requests).toHaveLength(1);
        await running;

        expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
        expect(stageOf().createAttempt).toEqual({
          budgetMs: STAGED_CREATE_BUDGET_MS,
          startedAt: 1_000_000,
        });

        // The query was not cancelled: the late answer still lands in it.
        settle(release);
        await vi.advanceTimersByTimeAsync(0);
        const [query] = deps.queryClient.getQueryCache().getAll();
        expect(query.state.status).toBe(queryStatus);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
        vi.useRealTimers();
      }
    },
  );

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

describe("runStagedSandbox on a resting sandbox", () => {
  it("wakes the staged host and creates nothing, then hands off on its row", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(
            sandboxSummaryFixture({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "awake",
              guestConfigured: true,
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("host-resting", "send");
    expect(auth.requests).toEqual([]);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdSandboxId: "sbx_resting",
      createdHostId: "host-resting",
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "host-resting",
    );
  });

  it("keeps the pot a refused wake was checked against, so the line can name it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, {
      ...RESTING,
      configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
    });
    const { deps } = harness({}, false);

    await run(false, {
      ...deps,
      wake: () =>
        Promise.resolve({
          kind: "credit-gate",
          shortfallMc: 120,
          creditSource: "team-allowance",
          burnMcPerHour: null,
        }),
    });

    expect(stageOf().failure).toEqual({
      kind: "credits",
      shortfallMc: 120,
      creditSource: "team-allowance",
    });
  });

  it("wakes a New sandbox that was already created after a failed wake instead of creating it again", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const { auth, wake, deps } = harness(
      { lists: [listOf(row({ state: "awake", guestConfigured: true }))] },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(NEW_HOST_ID, "send");
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
  });

  it("keeps the accepted New sandbox and request key when its wake fails again", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const requestId = stageOf().clientRequestId;
    const { auth, wake, deps } = harness({}, false);

    await run(true, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).toHaveBeenCalledWith(NEW_HOST_ID, "send");
    expect(stageOf()).toMatchObject({
      phase: "creating",
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
  });

  it("wakes the same created sandbox after Cancel retains it while it is resting", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
    const requestId = stageOf().clientRequestId;
    store.cancel(surfaceKey);
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(row({ state: "suspended" })),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(NEW_HOST_ID, "send");
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
  });

  describe("a run resumed after a reload", () => {
    const RESTING_ROW = (state: SandboxSummary["state"]) =>
      row({
        id: "sbx_resting",
        hostId: "host-resting",
        state,
        guestConfigured: true,
      });

    function stageWoken(step: "applying" | "booting"): void {
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, RESTING);
      store.begin(surfaceKey, false, 1_000_000, false);
      store.report(surfaceKey, {
        createdSandboxId: "sbx_resting",
        createdHostId: "host-resting",
        step,
        failure: null,
      });
      store.report(surfaceKey, { sendTaken: true });
      onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    }

    function runWith(resume: boolean, deps: StagedSandboxRunDeps) {
      return runStagedSandbox(
        surfaceKey,
        false,
        { taskId: "task-1", resume },
        deps,
      );
    }

    const resumable = (state: "suspended" | "awake") =>
      harness(
        {
          lists: [listOf(RESTING_ROW(state))],
          entries: [{ ...DIALABLE, hostId: "host-resting" }],
        },
        true,
      );

    it("makes no wake call for an existing sandbox it had already woken and finds suspended", async () => {
      stageWoken("applying");
      const { wake, deps } = resumable("suspended");

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf()).toMatchObject({ phase: "creating", step: "applying" });
    });

    it("wakes the same sandbox when the person's Keep waiting restarts the wait", async () => {
      stageWoken("applying");
      const { wake, deps } = resumable("awake");

      await runWith(false, deps);

      expect(wake).toHaveBeenCalledTimes(1);
      expect(wake).toHaveBeenCalledWith("host-resting", "send");
    });

    it("makes no wake call at the booting step either, and records the rest on the stage", async () => {
      stageWoken("booting");
      const { wake, deps } = resumable("suspended");

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "rested" },
      });
    });

    it("carries on to the handoff, waking nothing, when a wake that landed before the reload reads resuming and then awake", async () => {
      stageWoken("booting");
      const { wake, deps } = harness(
        {
          lists: [
            listOf(RESTING_ROW("resuming")),
            listOf(RESTING_ROW("awake")),
          ],
          entries: [{ ...DIALABLE, hostId: "host-resting" }],
        },
        true,
      );

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf().phase).toBe("handoff");
    });
  });

  it("wakes once for a live Send, and a Suspend made while it waits ends the wait instead of undoing it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { wake, deps } = harness(
      {
        lists: [
          listOf(
            sandboxSummaryFixture({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "suspended",
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("host-resting", "send");
    expect(stageOf()).toMatchObject({
      phase: "creating",
      failure: { kind: "rested" },
    });
  });

  it("does not wake a sandbox that rested on its own after its settings step began", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
    const requestId = stageOf().clientRequestId;
    // The first read finds it awake, but its host is not dialable yet, so the
    // run waits at the settings step; the next read finds it suspended.
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(row({ state: "awake", guestConfigured: true })),
          listOf(row({ state: "suspended" })),
        ],
        entries: [null],
      },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
    expect(stageOf()).toMatchObject({
      phase: "creating",
      step: "applying",
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
    });
  });

  it("fails on the wake step when the wake did not bring it up", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, deps } = harness({}, false);

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(stageOf().failure).toEqual({
      kind: "failed",
      code: "wake",
      step: "booting",
    });
  });
});

describe("runStagedSandbox guards", () => {
  it("does nothing when nothing is staged, or the stage is already handing off", async () => {
    const { auth, deps } = harness({}, true);
    await run(false, deps);
    expect(auth.requests).toEqual([]);

    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { phase: "handoff" });
    await run(false, deps);
    expect(auth.requests).toEqual([]);
  });

  it("runs one create at a time per surface: a second click while the first waits joins it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);

    await Promise.all([run(false, deps), run(false, deps)]);

    expect(auth.requests).toHaveLength(1);
  });

  it("takes up a cancelled send's create still in flight on the next send, instead of racing it with a second run", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps, clock } = harness({}, true);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(auth, "createSandbox").mockImplementationOnce(async (request) => {
      auth.requests.push(request);
      await held;
      return created;
    });
    const listReads = vi.spyOn(auth, "listSandboxes");

    const cancelledSend = run(false, deps);
    await vi.waitFor(() => {
      expect(auth.requests).toHaveLength(1);
    });
    const { startedAt, step, stepAt } = stageOf();
    useStagedSandboxStore.getState().cancel(surfaceKey);
    clock.now += 30_000;
    // The send's key rule: the create may have been accepted.
    await run(false, deps);
    // The line goes on from where the run is, not from a new start.
    expect(stageOf()).toMatchObject({
      phase: "creating",
      clientRequestId: auth.requests[0].clientRequestId,
      startedAt,
      step,
      stepAt,
    });

    release();
    await cancelledSend;
    expect(auth.requests).toHaveLength(1);
    expect(listReads).toHaveBeenCalledTimes(1);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      clientRequestId: auth.requests[0].clientRequestId,
    });
  });

  it("starts a fresh create while a cancelled send's create is still in flight, when the stage asks for a new key", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(auth, "createSandbox").mockImplementationOnce(async (request) => {
      auth.requests.push(request);
      await held;
      return created;
    });

    const cancelledSend = run(false, deps);
    await vi.waitFor(() => {
      expect(auth.requests).toHaveLength(1);
    });
    useStagedSandboxStore.getState().cancel(surfaceKey);
    await run(true, deps);

    expect(auth.requests).toHaveLength(2);
    expect(auth.requests[1].clientRequestId).not.toBe(
      auth.requests[0].clientRequestId,
    );
    expect(stageOf().phase).toBe("handoff");
    release();
    await cancelledSend;
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      clientRequestId: auth.requests[1].clientRequestId,
    });
  });
});

describe("runStagedSandbox for a pending send that holds a durable Stop", () => {
  let SEND = "";
  let sendCount = 0;

  /** A pending send of the signed-in owner, this window holding its ownership. */
  async function pendingOwnerWith(stopRequested: boolean): Promise<void> {
    sendCount += 1;
    SEND = `send-stop-run-${sendCount}`;
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    surfaceKey = pendingSendSurfaceKey(SEND);
    usePendingSandboxSendStore
      .getState()
      .add(pendingSend({ id: SEND, stopRequested }));
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
    });
    const ownership = holdPendingSandboxSendOwnership(SEND);
    onTestFinished(ownership.release);
    await ownership.ready;
  }

  it("records the accepted create on the pending send before any read, waits through two fresh misses, then marks its row seen on the read that lists it", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const miss = (): SandboxListFetchResult => ({
      kind: "ok",
      response: { sandboxes: [] },
    });
    const { auth, deps } = harness(
      {
        lists: [
          miss(),
          miss(),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );
    const request = usePendingSandboxSendStore.getState().sends[SEND];
    const boundary = Math.max(
      request.createdAt,
      request.observationRequestedAt ?? 0,
    );
    // Every clock sample from here on is later than the last: each read's
    // send time is after the request boundary by construction.
    let clock = boundary + 1_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => (clock += 1));
    onTestFinished(() => now.mockRestore());
    const recordAtRead: Array<unknown> = [];
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      recordAtRead.push(
        usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
      );
      return read();
    });

    await run(false, deps);

    expect(auth.listReads).toBeGreaterThanOrEqual(3);
    // The accepted create is on the record before the first read, and the
    // two misses leave it unseen rather than calling the sandbox gone.
    expect(recordAtRead.slice(0, 3)).toEqual([
      { sandboxId: SANDBOX_ID, rowSeen: false },
      { sandboxId: SANDBOX_ID, rowSeen: false },
      { sandboxId: SANDBOX_ID, rowSeen: false },
    ]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
    expect(stageOf()).toMatchObject({ phase: "handoff" });
    expect(stageOf().failure).toBeNull();
  });

  it("calls the sandbox gone when a fresh read misses a row an earlier read had seen, with rowSeen kept true", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(row({ state: "creating" })),
          { kind: "ok", response: { sandboxes: [] } },
        ],
      },
      true,
    );

    // Each read is sent strictly after the one before and the request boundary.
    const request = usePendingSandboxSendStore.getState().sends[SEND];
    let clock = Math.max(
      request.createdAt,
      request.observationRequestedAt ?? 0,
    );
    const now = vi
      .spyOn(Date, "now")
      .mockImplementation(() => (clock += 1_000));
    onTestFinished(() => now.mockRestore());

    await run(false, deps);

    expect(stageOf().failure).toMatchObject({ kind: "failed", code: "gone" });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
  });

  it("does not hand off while the seen marker cannot be stored, and does once storage takes it", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "awake", guestConfigured: true }))] },
      true,
    );
    const originalSetItem = localStorage.setItem.bind(localStorage);
    // Quota: the record takes the unseen marker, then refuses the seen one.
    const failedWrite = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key.includes(SEND) && value.includes('"rowSeen":true'))
          throw new Error("quota exceeded");
        originalSetItem.call(this, key, value);
      });
    onTestFinished(() => failedWrite.mockRestore());
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      // The third read finds storage working again.
      if (auth.listReads === 2) failedWrite.mockRestore();
      return read();
    });

    await run(false, deps);

    // Handing off on the first read would leave a claim that can never use absence.
    expect(auth.listReads).toBeGreaterThanOrEqual(3);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
    expect(stageOf()).toMatchObject({ phase: "handoff" });
  });

  it("times out a never-seen create after its budget ends, rather than calling it gone", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      { lists: [{ kind: "ok", response: { sandboxes: [] } }] },
      true,
    );

    await run(false, deps);

    expect(auth.listReads).toBeGreaterThan(1);
    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
  });

  it("runs a stage for a pending send that holds no Stop, which is what makes the Stop cases below a real difference", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { wake, deps } = harness(
      {
        lists: [
          listOf(
            sandboxSummaryFixture({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "awake",
              guestConfigured: true,
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(stageOf().phase).toBe("handoff");
  });

  it("does not start a run, wake or create for a stage whose pending send holds a Stop", async () => {
    await pendingOwnerWith(true);
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, wake, deps } = harness({}, true);

    await run(false, deps);

    expect(wake).not.toHaveBeenCalled();
    expect(auth.requests).toEqual([]);
    expect(stageOf().phase).not.toBe("handoff");
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
  });

  it("stops a run whose Stop lands as its create is accepted: no handoff, no host pin, no wake", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, wake, deps } = harness(
      {
        createSandbox: () => {
          usePendingSandboxSendStore.setState((state) => ({
            sends: {
              ...state.sends,
              [SEND]: { ...state.sends[SEND], stopRequested: true },
            },
          }));
          return created;
        },
      },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toHaveLength(1);
    expect(stageOf().phase).not.toBe("handoff");
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
    expect(wake).not.toHaveBeenCalled();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.stopRequested,
    ).toBe(true);
  });
});

describe("settleVerdict", () => {
  it("fails a row the list no longer holds", () => {
    expect(settleVerdict(null)).toEqual({
      kind: "failure",
      failure: { kind: "failed", code: "gone", step: "booting" },
    });
  });

  it.each(["failed", "destroying", "destroyed"] as const)(
    "fails a %s row with its failure code, or its state when it has none",
    (state) => {
      expect(
        settleVerdict(row({ state, failureCode: "PROVIDER_CREATE_FAILED" })),
      ).toEqual({
        kind: "failure",
        failure: {
          kind: "failed",
          code: "PROVIDER_CREATE_FAILED",
          step: "booting",
        },
      });
      expect(settleVerdict(row({ state, failureCode: null }))).toEqual({
        kind: "failure",
        failure: { kind: "failed", code: state, step: "booting" },
      });
    },
  );

  it("fails an awake row that is frozen as credits", () => {
    expect(settleVerdict(row({ state: "awake", frozen: true }))).toEqual({
      kind: "failure",
      failure: { kind: "credits", shortfallMc: null },
    });
  });

  it("fails an awake row whose settings did not apply, and names the code or settings", () => {
    expect(
      settleVerdict(
        row({ state: "awake", guestConfigured: false, failureCode: "X" }),
      ),
    ).toEqual({
      kind: "failure",
      failure: {
        kind: "settings",
        code: "X",
        steps: { applied: [], notApplied: ["Sandbox setup"] },
      },
    });
    expect(
      settleVerdict(
        row({ state: "awake", guestConfigured: false, failureCode: null }),
      ),
    ).toEqual({
      kind: "failure",
      failure: {
        kind: "settings",
        code: "settings",
        steps: { applied: [], notApplied: ["Sandbox setup"] },
      },
    });
  });

  it.each([true, null])(
    "calls an awake row with guestConfigured %s ready",
    (guestConfigured) => {
      expect(settleVerdict(row({ state: "awake", guestConfigured }))).toEqual({
        kind: "awake",
      });
    },
  );

  it.each(["creating", "suspended", "stopped"] as const)(
    "keeps waiting on a %s row",
    (state) => {
      expect(settleVerdict(row({ state }))).toBeNull();
    },
  );
});

describe("retained create attempt", () => {
  function retained() {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 900_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      step: "booting",
      sendTaken: true,
      createAttempt: { budgetMs: 480_000, startedAt: 1_000_000 },
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  }

  it("waits for a known created row through catalogue outage under the retained bound", async () => {
    retained();
    useStagedSandboxStore.getState().setTarget(surfaceKey, TEAM_NEW);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockRejectedValue(new Error("offline"));
    const environment = vi
      .spyOn(auth, "getTeamEnvironment")
      .mockRejectedValue(new Error("offline"));
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: true },
      deps,
    );
    expect(preflight).not.toHaveBeenCalled();
    expect(environment).not.toHaveBeenCalled();
    expect(auth.requests).toEqual([]);
    expect(clock.now).toBe(1_480_000);
    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
  });

  it("an idempotent resend without a known row retains its bound without rereading inventory", async () => {
    retained();
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { createdSandboxId: null, createdHostId: null });
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockRejectedValue(new Error("offline"));
    await run(false, deps);
    expect(auth.requests).toHaveLength(1);
    expect(preflight).not.toHaveBeenCalled();
    expect(clock.now).toBe(1_480_000);
  });

  it("persists the post-preflight origin through the pending-stage serialized reload path", async () => {
    const sendId = "attempt-origin";
    surfaceKey = pendingSendSurfaceKey(sendId);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    usePendingSandboxSendStore.getState().add(pendingSend({ id: sendId }));
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
    });
    const ownership = holdPendingSandboxSendOwnership(sendId);
    onTestFinished(ownership.release);
    await ownership.ready;
    retained();
    const storage = createPendingStageStorage();
    const name = persistKey(STORE_KEYS.stagedSandboxSend);
    const serialized = storage.getItem(name);
    if (typeof serialized !== "string")
      throw new Error("expected persisted stage");
    useStagedSandboxStore.setState({
      bySurface: { [surfaceKey]: { ...stageOf(), createAttempt: null } },
    });
    createPendingStageStorage().setItem(name, serialized);
    await useStagedSandboxStore.persist.rehydrate();
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    clock.now = 1_200_000;
    vi.spyOn(auth, "getSandboxCatalogue").mockRejectedValue(
      new Error("offline"),
    );
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: true },
      deps,
    );
    expect(clock.now).toBe(1_480_000);
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 480_000,
      startedAt: 1_000_000,
    });
  });

  it("Keep waiting resets only the driver origin while retaining the original create bound", async () => {
    retained();
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    clock.now = 1_200_000;
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockRejectedValue(new Error("offline"));
    await run(false, deps);
    expect(clock.now).toBe(1_680_000);
    expect(preflight).not.toHaveBeenCalled();
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 480_000,
      startedAt: 1_200_000,
    });
  });

  it("a fresh retry discards the old attempt and reads the new bound", async () => {
    retained();
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockResolvedValue({ kind: "ok", catalogue: budgetCatalogue(600_000) });
    await run(true, deps);
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(clock.now).toBe(1_600_000);
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 600_000,
      startedAt: 1_000_000,
    });
  });
});

describe("a setup draft's own stage once its draft is gone", () => {
  const DRAFT_ID = "draft-orphan";
  const OWN_KEY = landingDraftOwnSurfaceKey(DRAFT_ID);
  const SETTINGS_FAILED = listOf(
    row({ state: "awake", guestConfigured: false }),
  );

  beforeEach(() => {
    resetTabsStoreForTest();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  afterEach(() => {
    resetTabsStoreForTest();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  /**
   * The offer's Set up as the person sees it: the draft's tab open, its
   * composer mounted and holding the send its own stage took. Returns the
   * composer's unmount.
   */
  function openSetupDraft(target: StagedSandboxTarget): () => void {
    installSetupOriginDraft(DRAFT_ID, SETUP_ORIGIN);
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: DRAFT_ID,
      settings: null,
      create: false,
    });
    useStagedSandboxStore.getState().stage(OWN_KEY, target);
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { sendTaken: true, ownerId: DRAFT_ID });
    const release = holdHandoffOwner(
      OWN_KEY,
      DRAFT_ID,
      watchLandingDraftOpen(DRAFT_ID),
    );
    let mounted = true;
    const unmount = (): void => {
      if (!mounted) return;
      mounted = false;
      release();
    };
    // A test that fails before its close must not leave the hold to the next.
    onTestFinished(unmount);
    return unmount;
  }

  function stageRemoved(): Promise<void> {
    return new Promise((resolve) => {
      const unsubscribe = useStagedSandboxStore.subscribe((state) => {
        if (state.bySurface[OWN_KEY] !== undefined) return;
        unsubscribe();
        resolve();
      });
      onTestFinished(unsubscribe);
    });
  }

  /** Each failure the stage records, and whether its draft was live then. */
  function failuresSeen(): Array<{
    readonly kind: string;
    readonly ownerLive: boolean;
  }> {
    const seen: Array<{ readonly kind: string; readonly ownerLive: boolean }> =
      [];
    let last: unknown = null;
    const unsubscribe = useStagedSandboxStore.subscribe((state) => {
      const failure = state.bySurface[OWN_KEY]?.failure ?? null;
      if (failure === last) return;
      last = failure;
      if (failure === null) return;
      seen.push({
        kind: failure.kind,
        ownerLive: handoffOwnerLive(OWN_KEY, DRAFT_ID),
      });
    });
    onTestFinished(unsubscribe);
    return seen;
  }

  function closeDraftTab(unmount: () => void): void {
    unmount();
    tabCommandCoordinator.closeRefAfterConfirmed({
      kind: "draft",
      id: DRAFT_ID,
    });
  }

  /** A bulk reopen: the draft's tab comes back open but is not activated, so no composer mounts. */
  function reopenDraftTabUnmounted(): void {
    withoutTabRecovery(() =>
      tabCommandCoordinator.restoreClosedHeaderTabs(
        [{ kind: "draft", draftId: DRAFT_ID, hostId: null, index: 0 }],
        null,
      ),
    );
  }

  function ownStage(): StagedSandbox {
    const stage = readStagedSandbox(OWN_KEY);
    if (stage === null) throw new Error("the draft's own stage is gone");
    return stage;
  }

  function runOwnStage(deps: StagedSandboxRunDeps): Promise<void> {
    return runStagedSandbox(
      OWN_KEY,
      false,
      { taskId: null, resume: false },
      deps,
    );
  }

  it("stops the sandbox and removes the stage when the draft's tab closes during the create and the run then stops short on an awake sandbox", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
        lists: [SETTINGS_FAILED],
      },
      true,
    );
    const failures = failuresSeen();
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;

    expect(failures).toEqual([{ kind: "settings", ownerLive: false }]);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("stops the sandbox and removes the stage when the run stopped short while the draft was open and its tab closes after", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness({ lists: [SETTINGS_FAILED] }, true);
    const failures = failuresSeen();

    await runOwnStage(deps);

    expect(failures).toEqual([{ kind: "settings", ownerLive: true }]);
    expect(readStagedSandbox(OWN_KEY)?.failure).toMatchObject({
      kind: "settings",
    });
    expect(auth.verbs).toEqual([]);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("refreshes what the line's Stop refreshes once the release's stop is sent: the directory, the fleet, the host and sandbox lists, and the cost view", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, directory, refreshFleet, deps } = harness(
      { lists: [SETTINGS_FAILED] },
      true,
    );
    await runOwnStage(deps);
    const refreshesBefore = directory.refreshes;
    const invalidated = vi.spyOn(deps.queryClient, "invalidateQueries");

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    expect(directory.refreshes).toBe(refreshesBefore + 1);
    expect(refreshFleet).toHaveBeenCalledTimes(1);
    expect(
      invalidated.mock.calls.map(([filters]) => filters?.queryKey),
    ).toEqual([
      authQueryKeys.registeredHostsAll(),
      sandboxQueryKeys.costsAll(),
    ]);
  });

  it("sends the stop again when the control plane refused the bearer, as a transition conflict or 5xx would", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        lists: [SETTINGS_FAILED],
        verbs: [
          { kind: "unauthorized" },
          { kind: "ok", settled: true, state: "stopped" },
        ],
      },
      true,
    );
    await runOwnStage(deps);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([
      { sandboxId: SANDBOX_ID, verb: "stop" },
      { sandboxId: SANDBOX_ID, verb: "stop" },
    ]);
  });

  it("sends one stop and removes the stage when the server answers the stop busy: a sandbox in use is held", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      { lists: [SETTINGS_FAILED], verbs: [refusal(409, "sandbox_busy")] },
      true,
    );
    await runOwnStage(deps);
    const sleepsBefore = clock.sleeps;

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    // The release never waited a poll interval for another stop.
    expect(clock.sleeps).toBe(sleepsBefore);
  });

  it("never stops a sandbox the stage handed off: when the draft's resubmit is refused and its tab closes, the stage is removed with no stop and the window stays pinned to it", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    await runOwnStage(deps);
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "handoff",
      createdSandboxId: SANDBOX_ID,
    });
    // The composer's resubmit on the new host is refused (no agent it can run).
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { failure: { kind: "no-provider" } });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([]);
    expect(
      useSurfaceHostSelectionStore.getState().selections[WINDOW_SURFACE_KEY],
    ).toBe(NEW_HOST_ID);
  });

  /** Runs the own stage to its handoff, then its resubmit is refused. */
  async function handedOffThenRefused(): Promise<{
    readonly unmount: () => void;
    readonly harnessed: RunHarness;
  }> {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const harnessed = harness({}, true);
    await runOwnStage(harnessed.deps);
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { failure: { kind: "no-provider" } });
    return { unmount, harnessed };
  }

  it("never stops a sandbox the stage handed off after Cancel the message turned the stage back to staged", async () => {
    const {
      unmount,
      harnessed: { auth },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: SANDBOX_ID,
    });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([]);
  });

  it("never stops a sandbox the stage handed off after it rested and the rest cancelled the stage, once the window woke it again", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    // Every read, the release's included, lists it awake: by the time the tab
    // closes the window's next send has woken it again.
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "awake", guestConfigured: true }))] },
      true,
    );
    await runOwnStage(deps);
    // The composer's own effect: a handed-off sandbox listed resting cancels the stage.
    expect(stagedSandboxRested(ownStage(), true)).toBe(true);
    useStagedSandboxStore.getState().cancel(OWN_KEY);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([]);
  });

  it("never stops a sandbox the stage handed off once the window's pin moved to another computer after a Cancel", async () => {
    const {
      unmount,
      harnessed: { auth },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(WINDOW_SURFACE_KEY, "host-other");

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([]);
  });

  it("never stops a sandbox the stage handed off when the Send after Cancel the message runs on it again and its settings fail", async () => {
    const {
      unmount,
      harnessed: { auth, deps },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    vi.spyOn(auth, "listSandboxes").mockResolvedValue(SETTINGS_FAILED);

    await runOwnStage(deps);
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "creating",
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "settings" },
    });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([]);
  });

  it("stops the sandbox a Retry creation made after the handed-off one was gone, once the send was cancelled mid-create and the draft's tab closes", async () => {
    const {
      unmount,
      harnessed: { auth, deps },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    const listed = vi
      .spyOn(auth, "listSandboxes")
      .mockResolvedValue({ kind: "ok", response: { sandboxes: [] } });

    await runOwnStage(deps);
    const gone = ownStage();
    expect(gone).toMatchObject({
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "failed", code: "gone" },
    });
    expect(stagedCreateNeedsFreshKey(gone)).toBe(true);

    const RETRIED_ID = "sbx_retried";
    const retried = (state: SandboxSummary["state"]): SandboxSummary =>
      row({ id: RETRIED_ID, hostId: "host-retried", state });
    vi.spyOn(auth, "createSandbox").mockResolvedValue({
      kind: "ok",
      accepted: {
        sandboxId: RETRIED_ID,
        hostId: "host-retried",
        sandbox: retried("creating"),
      },
    });
    let reads = 0;
    listed.mockImplementation(() => {
      reads += 1;
      if (reads === 1) useStagedSandboxStore.getState().cancel(OWN_KEY);
      return Promise.resolve(
        listOf(
          reads <= 2
            ? retried("creating")
            : { ...retried("awake"), guestConfigured: true },
        ),
      );
    });
    // Retry creation on the line.
    await runStagedSandbox(
      OWN_KEY,
      true,
      { taskId: null, resume: false },
      deps,
    );
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: RETRIED_ID,
    });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([{ sandboxId: RETRIED_ID, verb: "stop" }]);
  });

  it("takes no hold on a draft still open with no composer when its run ends with no stage left", async () => {
    installSetupOriginDraft(DRAFT_ID, SETUP_ORIGIN);
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: DRAFT_ID,
      settings: null,
      create: false,
    });
    useStagedSandboxStore.getState().stage(OWN_KEY, PERSONAL_NEW);
    // Only a terminal ask started it, so the handoff clears the stage.
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { sendTaken: false, ownerId: DRAFT_ID });
    const { deps } = harness({}, true);

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(handoffOwnerLive(OWN_KEY, DRAFT_ID)).toBe(false);
  });

  it("in the window the draft moved out of mid-create, waits for a sandbox that comes up after the budget ran out, then stops it and removes the stage", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      {
        createSandbox: () => {
          unmount();
          // The move closes the draft here the way a close does, without
          // recording it for reopening.
          withoutTabRecovery(() =>
            tabCommandCoordinator.closeRefAfterConfirmed({
              kind: "draft",
              id: DRAFT_ID,
            }),
          );
          return created;
        },
      },
      true,
    );
    const comesUpAt = clock.now + STAGED_CREATE_BUDGET_MS + 30_000;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
      Promise.resolve(
        listOf(
          row(
            clock.now < comesUpAt
              ? { state: "creating" }
              : { state: "awake", guestConfigured: true },
          ),
        ),
      ),
    );
    const failures = failuresSeen();
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;

    expect(failures).toEqual([{ kind: "timed-out", ownerLive: false }]);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    expect(clock.now).toBeGreaterThanOrEqual(comesUpAt);
  });

  it("never stops an existing sandbox the stage only woke: when the run stops short after the draft's tab closed, the stage is removed and no stop is sent", async () => {
    const unmount = openSetupDraft(RESTING);
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(
            row({
              id: RESTING.sandboxId,
              state: "awake",
              guestConfigured: false,
            }),
          ),
        ],
      },
      true,
    );
    wake.mockImplementation(() => {
      closeDraftTab(unmount);
      return Promise.resolve(true);
    });
    const failures = failuresSeen();
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;

    expect(failures).toEqual([{ kind: "settings", ownerLive: false }]);
    expect(auth.verbs).toEqual([]);
  });

  it("stops a sandbox the stage created once it is awake, and removes the stage, when the send was cancelled mid-create and the draft's tab closes after", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    let reads = 0;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      reads += 1;
      if (reads === 1) useStagedSandboxStore.getState().cancel(OWN_KEY);
      return Promise.resolve(
        listOf(
          row(
            reads <= 2
              ? { state: "creating" }
              : { state: "awake", guestConfigured: true },
          ),
        ),
      );
    });

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: SANDBOX_ID,
      failure: null,
    });
    expect(auth.verbs).toEqual([]);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(reads).toBe(3);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("stands down while the draft's tab is back open with no composer mounted, and releases the stage when that tab closes again", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
      },
      true,
    );
    const comesUpAt = clock.now + STAGED_CREATE_BUDGET_MS + 30_000;
    let reads = 0;
    // Each read after the failure is the release's: the draft's tab must be
    // closed again before it reads.
    const releaseReads: Array<{ readonly draftOpen: boolean }> = [];
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      reads += 1;
      if (reads === 1) reopenDraftTabUnmounted();
      if ((readStagedSandbox(OWN_KEY)?.failure ?? null) !== null)
        releaseReads.push({ draftOpen: landingDraftOpen(DRAFT_ID) });
      return Promise.resolve(
        listOf(
          row(
            clock.now < comesUpAt
              ? { state: "creating" }
              : { state: "awake", guestConfigured: true },
          ),
        ),
      );
    });
    const removed = stageRemoved();

    await runOwnStage(deps);
    clock.now = comesUpAt;

    expect(landingDraftOpen(DRAFT_ID)).toBe(true);
    expect(readStagedSandbox(OWN_KEY)?.failure).toMatchObject({
      kind: "timed-out",
    });
    expect(releaseReads).toEqual([]);
    expect(auth.verbs).toEqual([]);

    tabCommandCoordinator.closeRefAfterConfirmed({
      kind: "draft",
      id: DRAFT_ID,
    });
    await removed;

    expect(releaseReads).toEqual([{ draftOpen: false }]);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("keeps the sandbox a create accepted after Cancel was pressed during its request, and stops it once awake when the draft's tab closes", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          useStagedSandboxStore.getState().cancel(OWN_KEY);
          return created;
        },
      },
      true,
    );

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
    expect(auth.verbs).toEqual([]);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("keeps the sandbox a create accepted after Cancel and the draft's tab close both came during its request, and stops it once awake", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          useStagedSandboxStore.getState().cancel(OWN_KEY);
          closeDraftTab(unmount);
          return created;
        },
        lists: [
          listOf(row({ state: "creating" })),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;

    expect(auth.listReads).toBe(2);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("removes the stage with nothing stopped when Cancel and the draft's tab close came during a create that then answered with no sandbox", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          useStagedSandboxStore.getState().cancel(OWN_KEY);
          closeDraftTab(unmount);
          return { kind: "network-error", detail: "offline" };
        },
      },
      true,
    );

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(auth.listReads).toBe(0);
    expect(auth.verbs).toEqual([]);
  });

  it("leaves a healthy run whose draft closed mid-create to hand off as any send's does: the window pinned to the new host, the stage cleared, nothing stopped", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
      },
      true,
    );

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(
      useSurfaceHostSelectionStore.getState().selections[WINDOW_SURFACE_KEY],
    ).toBe(NEW_HOST_ID);
    expect(auth.verbs).toEqual([]);
  });
});
