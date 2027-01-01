import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { handPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  newConversationSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { budgetCatalogue } from "./sandbox-catalogue-fixture";
import { pendingSend } from "./pending-send-fixtures";
import {
  created,
  harness,
  PERSONAL_NEW,
  SANDBOX_ID,
  type RunHarness,
} from "./staged-sandbox-run-harness";

const sourceKey = composerSurfaceKey("window-test");
const LANDING_EPIC_ID = "epic-browser-new-task";
const MODAL_EPIC_ID = "epic-modal-create";

interface PreparedDraftCreate {
  readonly auth: RunHarness["auth"];
  readonly deps: StagedSandboxRunDeps;
  readonly directory: RunHarness["directory"];
  readonly dispatched: Promise<void>;
  readonly run: Promise<void>;
  readonly resolve: (answer: SandboxCreateFetchResult) => void;
  readonly dispose: (answer: SandboxCreateFetchResult) => Promise<void>;
}

interface AdoptedPendingSend {
  readonly id: string;
  readonly key: string;
  readonly release: () => void;
  readonly run: (taskId: string, deps: StagedSandboxRunDeps) => Promise<void>;
}

function prepareDraftCreate(input: {
  readonly surfaceKey: string;
  readonly taskId: string | null;
  readonly ownerId: string;
}): PreparedDraftCreate {
  const dispatched = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<SandboxCreateFetchResult>();
  const built = harness(
    {
      createSandbox: () => {
        dispatched.resolve();
        return answer.promise;
      },
    },
    true,
    1_000_000,
  );
  const deps = { ...built.deps, windowSurfaceKey: () => sourceKey };
  vi.spyOn(built.auth, "getSandboxCatalogue").mockResolvedValue({
    kind: "ok",
    catalogue: budgetCatalogue(480_000),
  });
  useStagedSandboxStore.getState().stage(input.surfaceKey, PERSONAL_NEW);
  useStagedSandboxStore
    .getState()
    .report(input.surfaceKey, { draftStart: true, ownerId: input.ownerId });
  const run = runStagedSandbox(
    input.surfaceKey,
    false,
    { taskId: input.taskId, resume: false },
    deps,
  );

  return {
    auth: built.auth,
    deps,
    directory: built.directory,
    dispatched: dispatched.promise,
    run,
    resolve: answer.resolve,
    dispose: async (result) => {
      answer.resolve(result);
      await Promise.allSettled([run]);
      built.directory.dispose();
    },
  };
}

async function adoptPendingSend(input: {
  readonly prepared: PreparedDraftCreate;
  readonly fromSurfaceKey: string;
  readonly epicId: string;
  readonly id: string;
  readonly landingMode: "browser" | null;
}): Promise<AdoptedPendingSend> {
  await input.prepared.dispatched;
  const send = pendingSend({ id: input.id, epicId: input.epicId });
  const expectedStage = readStagedSandbox(input.fromSurfaceKey);
  if (expectedStage === null)
    throw new Error("Draft stage disappeared before Send");
  const id = handPendingSandboxSend({
    fromSurfaceKey: input.fromSurfaceKey,
    expectedStage,
    epicId: input.epicId,
    request: send.request,
    content: send.content,
    text: send.text,
    settings: send.settings,
    epicConfirmed: true,
    ...(input.landingMode === null ? {} : { landingMode: input.landingMode }),
    now: 2_000,
  });
  if (id === null) throw new Error("Send did not adopt the staged create");
  const key = pendingSendSurfaceKey(id);
  onTestFinished(holdHandoffOwner(key, null, ownerGoneOnUnmount));
  const ownership = holdPendingSandboxSendOwnership(id);
  if (!(await ownership.ready))
    throw new Error("Pending send ownership was denied");
  return {
    id,
    key,
    release: ownership.release,
    run: (taskId, deps) =>
      runStagedSandbox(key, false, { taskId, resume: true }, deps),
  };
}

function sendText(id: string): string {
  return usePendingSandboxSendStore.getState().sends[id].text;
}

async function cleanupAdoption(
  prepared: PreparedDraftCreate,
  adopted: AdoptedPendingSend,
  answer: SandboxCreateFetchResult,
): Promise<void> {
  adopted.release();
  await prepared.dispose(answer);
}

afterEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  vi.restoreAllMocks();
});

describe("a draft sandbox create handed to a pending send", () => {
  it("joins the in-flight browser create and keeps one held message", async () => {
    const prepared = prepareDraftCreate({
      surfaceKey: sourceKey,
      taskId: null,
      ownerId: "landing-draft",
    });
    const adopted = await adoptPendingSend({
      prepared,
      fromSurfaceKey: sourceKey,
      epicId: LANDING_EPIC_ID,
      id: "browser-new-task-send",
      landingMode: "browser",
    });
    try {
      const pendingRun = adopted.run(LANDING_EPIC_ID, prepared.deps);
      expect(prepared.auth.requests).toHaveLength(1);
      prepared.resolve(created);
      await Promise.all([prepared.run, pendingRun]);

      expect(prepared.auth.requests).toHaveLength(1);
      expect(readStagedSandbox(adopted.key)?.createdSandboxId).toBe(SANDBOX_ID);
      expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
        adopted.id,
      ]);
      expect(sendText(adopted.id)).toBe("fix the login bug");
    } finally {
      await cleanupAdoption(prepared, adopted, created);
    }
  });

  it("keeps the refused create retryable and retains the held message", async () => {
    const prepared = prepareDraftCreate({
      surfaceKey: sourceKey,
      taskId: null,
      ownerId: "landing-draft",
    });
    const adopted = await adoptPendingSend({
      prepared,
      fromSurfaceKey: sourceKey,
      epicId: LANDING_EPIC_ID,
      id: "browser-failed-create-send",
      landingMode: "browser",
    });
    const refusalAnswer = refusal(502, "provider_failed");
    try {
      const pendingRun = adopted.run(LANDING_EPIC_ID, prepared.deps);
      prepared.resolve(refusalAnswer);
      await Promise.all([prepared.run, pendingRun]);

      const requests = prepared.auth.requests;
      expect(requests).toHaveLength(1);
      expect(readStagedSandbox(adopted.key)?.failure).toMatchObject({
        kind: "refused",
        freshCreateKey: true,
      });
      expect(readStagedSandbox(adopted.key)?.clientRequestId).toBe(
        requests[0].clientRequestId,
      );
      expect(sendText(adopted.id)).toBe("fix the login bug");
      expect(
        usePendingSandboxSendStore.getState().sends[adopted.id]?.delivery,
      ).toBeNull();
    } finally {
      await cleanupAdoption(prepared, adopted, refusalAnswer);
    }
  });

  it("replays the persisted landing request unchanged after handoff restart", async () => {
    chooseAcme();
    const prepared = prepareDraftCreate({
      surfaceKey: sourceKey,
      taskId: null,
      ownerId: "landing-draft",
    });
    await prepared.dispatched;
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    const adopted = await adoptPendingSend({
      prepared,
      fromSurfaceKey: sourceKey,
      epicId: LANDING_EPIC_ID,
      id: "browser-restarted-send",
      landingMode: "browser",
    });
    try {
      const initialRequests = prepared.auth.requests;
      expect(initialRequests).toHaveLength(1);
      const originalRequest = initialRequests[0];
      expect(originalRequest.accountContext).toEqual(ACME_ACCOUNT);
      const requestId = originalRequest.clientRequestId;
      const target = readStagedSandbox(adopted.key)?.target;
      if (requestId === null)
        throw new Error("Handed stage lost its create key");
      if (target === undefined) throw new Error("Handed stage lost its target");

      vi.resetModules();
      const [runner, stageStore, sendStore, ownershipModule, freshHarness] =
        await Promise.all([
          import("@/lib/sandboxes/staged-sandbox-run"),
          import("@/stores/composer/staged-sandbox-store"),
          import("@/stores/sandboxes/pending-sandbox-send-store"),
          import("@/lib/sandboxes/pending-sandbox-send-ownership"),
          import("./staged-sandbox-run-harness"),
        ]);
      await Promise.all([
        stageStore.useStagedSandboxStore.persist.rehydrate(),
        sendStore.usePendingSandboxSendStore.persist.rehydrate(),
      ]);
      expect(stageStore.readStagedSandbox(adopted.key)).toMatchObject({
        clientRequestId: requestId,
        createTaskId: null,
        target,
      });
      const persistedSend =
        sendStore.usePendingSandboxSendStore.getState().sends[adopted.id];
      expect(persistedSend.text).toBe("fix the login bug");

      const replay = freshHarness.harness({}, true, 1_000_000);
      replay.auth.getSandboxCatalogue = () =>
        Promise.resolve({ kind: "ok", catalogue: budgetCatalogue(480_000) });
      const replayOwnership = ownershipModule.holdPendingSandboxSendOwnership(
        adopted.id,
      );
      expect(await replayOwnership.ready).toBe(true);
      onTestFinished(replayOwnership.release);
      await runner.runStagedSandbox(
        adopted.key,
        false,
        { taskId: persistedSend.epicId, resume: true },
        replay.deps,
      );

      const replayRequests = replay.auth.requests;
      expect(replayRequests).toHaveLength(1);
      expect(replayRequests[0]).toEqual(originalRequest);
      replay.directory.dispose();
    } finally {
      await cleanupAdoption(prepared, adopted, created);
    }
  });

  it("keeps the modal epic id on the create handed to its send", async () => {
    const modalKey = newConversationSurfaceKey(MODAL_EPIC_ID);
    const prepared = prepareDraftCreate({
      surfaceKey: modalKey,
      taskId: MODAL_EPIC_ID,
      ownerId: "modal-draft",
    });
    const adopted = await adoptPendingSend({
      prepared,
      fromSurfaceKey: modalKey,
      epicId: MODAL_EPIC_ID,
      id: "modal-held-send",
      landingMode: null,
    });
    try {
      expect(readStagedSandbox(adopted.key)?.createTaskId).toBe(MODAL_EPIC_ID);
      const pendingRun = adopted.run(MODAL_EPIC_ID, prepared.deps);
      prepared.resolve(created);
      await Promise.all([prepared.run, pendingRun]);

      const requests = prepared.auth.requests;
      expect(requests).toHaveLength(1);
      const request = requests[0];
      expect(request.createdByTaskId).toBe(MODAL_EPIC_ID);
      expect(readStagedSandbox(adopted.key)?.createdSandboxId).toBe(SANDBOX_ID);
    } finally {
      await cleanupAdoption(prepared, adopted, created);
    }
  });
});
