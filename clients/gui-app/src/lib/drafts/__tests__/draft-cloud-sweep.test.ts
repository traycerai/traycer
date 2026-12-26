/**
 * The sweep of Start page copies that the cloud directory no longer lists,
 * for a computer that may keep no drafts itself.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  cloudDraftIngestSeq,
  resetDraftMirrorCoordinatorForTests,
  sweepAbsentCloudDraftMirrors,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  forgetDraftComputers,
  registerDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { FakeDraftCloud } from "@/lib/drafts/__tests__/fake-draft-cloud";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const COMPUTER = "host-unknown-owner";
let cloud: FakeDraftCloud;

/** A read-only copy of one of that computer's drafts. */
function copy(id: string): LandingDraftTab {
  return {
    id,
    content: EMPTY_LANDING_DRAFT_CONTENT,
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    ...freshLandingMirrorState(),
    adoption: { state: "adopted", hostId: COMPUTER },
    ownerHostId: COMPUTER,
    origin: "replica",
    hostRevision: 1,
  };
}

function copyIds(): readonly string[] {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.id);
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  cloud = new FakeDraftCloud("user-1");
  binding.current = { hostClient: cloud.hostClient };
  registerDraftComputers(new Map([[COMPUTER, null]]));
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  forgetDraftComputers();
  useAuthStore.getState().setSignedOut();
  binding.current = null;
});

describe("a copy of a computer whose owner is not known", () => {
  it("goes only on the pool's tombstone, not on the directory's silence", async () => {
    // The directory leaves out both; the cloud still holds the first.
    cloud.put({
      ...landingDocument("still-held", 1, "still held"),
      ownerHostId: COMPUTER,
    });
    cloud.remove("deleted");
    useLandingDraftStore.setState({
      drafts: [copy("still-held"), copy("deleted")],
      activeDraftId: null,
    });

    const dropped = Promise.withResolvers<void>();
    onTestFinished(
      useLandingDraftStore.subscribe(({ drafts }) => {
        if (drafts.length === 1) dropped.resolve();
      }),
    );
    expect(
      sweepAbsentCloudDraftMirrors(
        "host-ingesting",
        new Map(),
        cloudDraftIngestSeq(),
      ),
    ).toEqual([]);
    expect(copyIds()).toEqual(["still-held", "deleted"]);

    await dropped.promise;
    expect(copyIds()).toEqual(["still-held"]);
    expect(cloud.listings.map(({ hostId }) => hostId)).toEqual([COMPUTER]);
  });
});
