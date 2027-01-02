import { afterEach, describe, it, expect, vi } from "vitest";
import {
  BOOKED_MAC_ROW,
  EMPTY_BOOKING,
  REUSE_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { macSetupTarget } from "@/lib/sandboxes/mac-setup-task";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { openMacSetupTask } from "../open-mac-setup-task";

const row = BOOKED_MAC_ROW;
const { hostId, environmentId } = row;
const { payer } = row.booking;

function open(
  sandboxes: SandboxSummary[],
  current: SandboxSummary,
  free: boolean,
) {
  const target = macSetupTarget({
    environmentId,
    payer,
    list: { sandboxes, bookings: free ? [EMPTY_BOOKING] : [] },
    offers: free ? [REUSE_OFFER] : [],
    now: row.createdAt,
  });
  if (!target) throw new Error("Missing destination");
  const host = hostScopeOptionFixture({
    hostId,
    name: row.displayName,
    kind: "sandbox",
    isLocalMachine: false,
    connectable: current.state === "awake",
    sandbox: {
      state: current.state,
      registryState: current.state,
      frozen: false,
      teamOwned: false,
      ownerKind: "user",
      summary: current,
    },
  });
  const openDraft = vi.fn();
  const openSheet = vi.fn();
  openMacSetupTask({
    target,
    environmentId,
    payer,
    readHosts: () => [host],
    openDraft,
    openSheet,
  });
  return { openDraft, openSheet };
}

afterEach(() => {
  for (const draft of useLandingDraftStore.getState().drafts)
    useStagedSandboxStore.getState().clear(landingDraftOwnSurfaceKey(draft.id));
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  vi.restoreAllMocks();
});

describe("Set up with an agent on macOS", () => {
  it("opens a draft for the exact awake host without staging a wake or create", () => {
    vi.spyOn(Date, "now").mockReturnValue(row.createdAt);
    mountTestSelectionAuthority({
      hosts: [{ hostId, kind: "sandbox", teamOwned: false, route: "relay" }],
      readyComputers: [hostId],
    });
    const opened = open([row], row, true);
    const [draft] = useLandingDraftStore.getState().drafts;
    expect(draft.namedHostId).toBe(hostId);
    expect(opened.openDraft).toHaveBeenCalledWith(draft.id);
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(draft.id))).toBeNull();
    expect(opened.openSheet).not.toHaveBeenCalled();
  });
  it("keeps Start staged for Send on the exact stopped sandbox", () => {
    vi.spyOn(Date, "now").mockReturnValue(row.createdAt);
    const stopped = { ...row, state: "stopped" } as const;
    const opened = open([stopped], stopped, true);
    const [draft] = useLandingDraftStore.getState().drafts;
    const target = {
      kind: "existing",
      hostId,
      sandboxId: row.id,
      name: row.displayName,
      verb: "start",
      configuration: { kind: "personal" },
    };
    expect(draft.returnedSandbox).toMatchObject({
      target,
      clientRequestId: null,
    });
    expect(JSON.stringify(draft.content)).toContain("Set up this environment.");
    expect(
      readStagedSandbox(landingDraftOwnSurfaceKey(draft.id)),
    ).toMatchObject({ phase: "staged", target, clientRequestId: null });
    expect(opened.openDraft).toHaveBeenCalledWith(draft.id);
    expect(opened.openSheet).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    "takes an ineligible stopped Mac to the sheet with free offer available=%s",
    (free) => {
      const stopped = {
        ...row,
        state: "stopped",
        booking: { ...row.booking, status: "ended" },
      } as const;
      const opened = open([stopped], stopped, free);
      expect(opened.openSheet).toHaveBeenCalledWith({
        os: "macos",
        payer,
        environmentId,
        choice: free ? { kind: "reuse", offer: REUSE_OFFER } : { kind: "book" },
        message: "Set up this environment.",
      });
      expect(opened.openDraft).not.toHaveBeenCalled();
      expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    },
  );
  it("does not silently substitute another Mac at the gesture", () => {
    vi.spyOn(Date, "now").mockReturnValue(row.createdAt);
    const opened = open(
      [row],
      { ...row, booking: { ...row.booking, generation: 22 } },
      true,
    );
    expect(opened.openDraft).not.toHaveBeenCalled();
    expect(opened.openSheet).not.toHaveBeenCalled();
  });
});
