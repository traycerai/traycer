import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { captureSentLanding } from "@/lib/persist/confirmed-landing-source";
import { localLandingAuthoredDigest } from "@/lib/drafts/landing-authored-digest";
import { landingSaveScope } from "@/lib/drafts/landing-save-scope";
import { createDesktopLandingHandoff } from "../desktop-landing-handoff";
import {
  desktopPendingLandingReturn,
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { landingImagePartition } from "@/lib/composer/landing-image-store";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import * as pendingOwnership from "@/lib/sandboxes/pending-sandbox-send-ownership";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  type LandingDraftTab,
  projectLandingDraftForDesktop,
  resetLandingDraftsForTests,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  pendingSandboxSendRecordText,
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { PERSONAL_NEW } from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

const SEND_ID = "send-handoff-proof";
const DRAFT_ID = "draft-handoff-proof";
const ACCOUNT_ID = "user-handoff-proof";
const EPIC_ID = "epic-handoff-proof";
const SOURCE_TOKEN = "00000000-0000-4000-8000-000000000001";
const SURFACE = pendingSendSurfaceKey(SEND_ID);

const HOST_ID = "draft-owner";
interface HandoffCase {
  name: string;
  minor: number | null;
  saved?: true;
  route?: "legacy" | "cloud" | "foreign";
}

const cases: HandoffCase[] = [
  { name: "a saved draft on 1.1", minor: 1, saved: true },
  { name: "a draft before its first save on 1.1", minor: 1 },
  { name: "a draft before negotiation", minor: null },
  { name: "a legacy draft", minor: 0, route: "legacy" },
  { name: "a cloud draft", minor: 1, route: "cloud" },
  { name: "a replica", minor: 1, route: "foreign" },
];

function placedDraft(
  draft: LandingDraftTab,
  scenario: HandoffCase,
): LandingDraftTab {
  const { route } = scenario;
  const row: LandingDraftTab = {
    ...draft,
    content: MESSAGE_CONTENT,
    ownerHostId: HOST_ID,
    adoption: { state: "adopted", hostId: HOST_ID },
    origin: route === "foreign" ? "replica" : "own",
    numberedBy: route === "cloud" ? "cloud" : undefined,
  };
  if (!scenario.saved) return row;
  const base = { storeId: crypto.randomUUID(), revision: 1 };
  return {
    ...row,
    hostRevision: base.revision,
    mirrorBase: {
      ...base,
      digest: localLandingAuthoredDigest(row),
      scope: landingSaveScope(DRAFT_ID, HOST_ID, ACCOUNT_ID, base),
    },
  };
}

describe("desktop landing handoff source proof", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetNegotiatedManifests();
    resetLandingDraftsForTests();
    resetUndeliveredSendsForTests();
    setLandingDraftDesktopProjectionBridge(null);
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.setState({ bySurface: {} });
    draftRuntimeRegistry.resetForTesting();
    useAuthStore.getState().setSignedOut();
  });

  it.each(cases)("hands off $name", async (scenario) => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: ACCOUNT_ID, userName: "Proof", email: "proof@example.com" },
        { userId: ACCOUNT_ID, username: "proof" },
        [],
      );
    setLandingDraftDesktopProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === DRAFT_ID);
    if (draft === undefined) throw new Error("landing draft was not created");
    if (scenario.minor !== null) {
      recordNegotiatedHostManifest(HOST_ID, {
        "drafts.deleteChecked": { major: 1, minor: scenario.minor },
      });
    }
    const row = placedDraft(draft, scenario);
    useLandingDraftStore.setState({ drafts: [row] });
    const sentLanding = captureSentLanding(row, ACCOUNT_ID);
    if (!sentLanding) throw new Error("no source captured");
    expect(sentLanding.landing.expectedRevision).toBe(
      scenario.saved ? 1 : null,
    );
    expect(sentLanding.landing.route).toBe(scenario.route);
    draftRuntimeRegistry.configure({
      read: (id) =>
        id === DRAFT_ID
          ? { content: row.content, selection: row.selection }
          : null,
      write: () => undefined,
      writeSelection: () => undefined,
    });
    const runtime = draftRuntimeRegistry.attach(DRAFT_ID);
    if (runtime === null) throw new Error("draft runtime was not attached");
    const claim = draftRuntimeRegistry.captureIdleConsume(
      runtime,
      runtime.store.getState().contentRevision,
      runtime.store.getState().selection,
    );
    if (claim === null) throw new Error("draft consume claim was not captured");
    const source = {
      row,
      runtime,
      claim,
      source: {
        sentLanding,
        draftId: DRAFT_ID,
        windowId: landingImagePartition(),
        ownershipEpoch: row.ownershipEpoch ?? null,
        clearRevision: 0,
      },
      accountId: ACCOUNT_ID,
      writeAdmissionId: 1,
      command: null,
      current: () => true,
      postConsumeCurrent: () => true,
    };
    const send = pendingSend({
      id: SEND_ID,
      userId: ACCOUNT_ID,
      epicId: EPIC_ID,
      epicConfirmed: false,
      dispatch: null,
      landingSource: source.source,
    });
    const raw = pendingSandboxSendRecordText(send);
    usePendingSandboxSendStore.setState({ sends: { [SEND_ID]: send } });
    useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
    const stage = readStagedSandbox(SURFACE);
    if (stage === null) throw new Error("staged sandbox was not created");
    const { retryRequest: _retryRequest, ...storedStage } = stage;
    const values = new Map([
      [
        recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), SEND_ID),
        raw,
      ],
      [
        recordMapStorageKey(persistKey(STORE_KEYS.stagedSandboxSend), SURFACE),
        JSON.stringify(storedStage),
      ],
    ]);
    let getReads = 0;
    let sourceCurrentChecks = 0;
    let sourceTokenCurrent = true;
    installDesktopUndeliveredSends({
      call: (request) => {
        if (request.kind !== "get")
          return { kind: "unavailable", reason: "unused" };
        getReads += 1;
        return {
          kind: "value",
          revision: 0,
          value: values.get(request.key) ?? null,
        };
      },
      onChange: () => ({ dispose: () => undefined }),
      prepareLandingReturn: (request) =>
        Promise.resolve(
          "kind" in request && request.kind === "remove-source"
            ? { kind: "source-removed", token: SOURCE_TOKEN }
            : { kind: "held" },
        ),
      finishLandingReturn: (request) => {
        if (request.kind === "source-current") {
          sourceCurrentChecks += 1;
          return sourceTokenCurrent && request.token === SOURCE_TOKEN
            ? "source-current"
            : "held";
        }
        if (request.kind === "unclaimed-source-absence") return "source-absent";
        if (request.kind === "source-removal-capability")
          return "source-removal-v1";
        return "cancelled";
      },
    });
    const port = desktopPendingLandingReturn();
    if (port === null) throw new Error("desktop landing return port is absent");
    vi.spyOn(preferenceStorage, "currentDesktopClearRevision").mockReturnValue(
      0,
    );
    vi.spyOn(
      pendingOwnership,
      "waitPendingSandboxSendReservation",
    ).mockResolvedValue(() => true);
    const handoff = createDesktopLandingHandoff({
      source,
      expected: projectLandingDraftForDesktop(row),
      id: SEND_ID,
      epicId: EPIC_ID,
      raw,
      revision: 0,
      send,
      stage,
      reservationCurrent: () => true,
      bridgeCurrent: () => true,
      port,
      unwind: () => true,
    });
    if (handoff === null)
      throw new Error("desktop landing handoff was refused");
    try {
      expect(handoff.consume()).toBe("consumed");
      expect(await handoff.removeSource()).toBe(true);

      // Once removed, only the source token must be checked again.
      getReads = 0;
      sourceCurrentChecks = 0;
      expect(handoff.issueCurrent()).toBe(true);
      expect(sourceCurrentChecks).toBeGreaterThan(0);
      expect(getReads).toBe(0);

      sourceTokenCurrent = false;
      getReads = 0;
      sourceCurrentChecks = 0;
      expect(handoff.issueCurrent()).toBe(false);
      expect(sourceCurrentChecks).toBeGreaterThan(0);
      expect(getReads).toBe(0);
    } finally {
      handoff.finishConfirmation();
    }
  });
});
