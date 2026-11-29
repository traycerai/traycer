import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StagedSandboxRunner } from "@/components/composer/use-staged-sandbox-send";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";

const DRAFT_ID = "setup-draft";
const WINDOW_SURFACE = "landing:window-test";
const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 8192,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
};

function installDraft(): void {
  const installed = useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Set up" }] },
      ],
    },
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    composerMode: "chat",
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    durability: "in-memory",
  });
  if (!installed) throw new Error("expected the draft to install");
}

/** A create the draft sent, on its way under `surfaceKey`; its create key. */
function beginCreate(surfaceKey: string): string {
  const store = useStagedSandboxStore.getState();
  store.stage(surfaceKey, NEW_STAGE);
  const clientRequestId = store.begin(surfaceKey, true, 1, false);
  if (clientRequestId === null) throw new Error("expected the create to begin");
  store.report(surfaceKey, { ownerId: DRAFT_ID, sendTaken: true });
  return clientRequestId;
}

function fork(runner: StagedSandboxRunner): string {
  const forkId = forkLandingDraftInPlace(DRAFT_ID, runner);
  if (forkId === null) throw new Error("expected the draft to fork");
  return forkId;
}

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  installDraft();
});

afterEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
});

describe("a fork of a draft with a sandbox staged for it", () => {
  it("drives a create still on its way under the fork's own key, with the same create key", () => {
    const clientRequestId = beginCreate(landingDraftOwnSurfaceKey(DRAFT_ID));
    const runner = vi.fn<StagedSandboxRunner>();

    const forkId = fork(runner);

    const forkKey = landingDraftOwnSurfaceKey(forkId);
    expect(readStagedSandbox(forkKey)).toMatchObject({
      phase: "creating",
      clientRequestId,
      ownerId: forkId,
      sendTaken: true,
    });
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(DRAFT_ID))).toBeNull();
    expect(runner).toHaveBeenCalledExactlyOnceWith(forkKey, false, {
      taskId: null,
      resume: true,
    });
  });

  it("gives the fork a handoff the draft sent, to resubmit from the fork", () => {
    const draftKey = landingDraftOwnSurfaceKey(DRAFT_ID);
    beginCreate(draftKey);
    useStagedSandboxStore
      .getState()
      .report(draftKey, { phase: "handoff", createdHostId: "sandbox-host" });
    const runner = vi.fn<StagedSandboxRunner>();

    const forkId = fork(runner);

    expect(readStagedSandbox(landingDraftOwnSurfaceKey(forkId))).toMatchObject({
      phase: "handoff",
      createdHostId: "sandbox-host",
      ownerId: forkId,
    });
    expect(readStagedSandbox(draftKey)).toBeNull();
    expect(runner).not.toHaveBeenCalled();
  });

  it("names the fork as the sender of a window stage the draft sent, and leaves it on the window", () => {
    const clientRequestId = beginCreate(WINDOW_SURFACE);
    const runner = vi.fn<StagedSandboxRunner>();

    const forkId = fork(runner);

    expect(readStagedSandbox(WINDOW_SURFACE)).toMatchObject({
      phase: "creating",
      clientRequestId,
      ownerId: forkId,
    });
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(forkId))).toBeNull();
    expect(runner).not.toHaveBeenCalled();
  });
});
