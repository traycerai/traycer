import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import {
  draftKindRigs,
  RIG_ADDRESS,
  RIG_BLOCK_ID,
  type DraftKindRig,
} from "@/lib/drafts/__tests__/draft-kind-rigs";
import {
  forgetDraftComputers,
  registerDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { FakeDraftCloud } from "@/lib/drafts/__tests__/fake-draft-cloud";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  bindInterviewDraftHost,
  bindLandingAdoptionHost,
  deleteLandingDraftThroughHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useInterviewDraftStore } from "@/stores/composer/interview-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const HOST_ID = "host-team";
const VIEWER = "user-1";
/** The scope `FakeDraftCloud` names. */
const SCOPE = "scp_testdraftsscopeid000001";

const surface = vi.hoisted(() => ({ hostClient: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () =>
    surface.hostClient === null ? null : { hostClient: surface.hostClient },
}));

function rig(name: string): DraftKindRig {
  const found = draftKindRigs(HOST_ID).find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`no rig ${name}`);
  return found;
}

function bindRig(name: string): void {
  if (name === "a Start page draft") bindLandingAdoptionHost(HOST_ID);
  else if (name === "a composer draft")
    bindComposerDraftHost(RIG_ADDRESS, HOST_ID);
  else if (name === "a question's answers")
    bindInterviewDraftHost(RIG_ADDRESS, RIG_BLOCK_ID, HOST_ID);
  else throw new Error(`unexpected rig ${name}`);
}

/** The person's cloud, saying of each write what the counter now is. */
function setup() {
  const cloud = new FakeDraftCloud(VIEWER);
  surface.hostClient = cloud.hostClient;
  const stream = new FakeStreamClient(true);
  cloudDraftChanges.setStreamClient(stream, VIEWER);
  let seq = 0;
  const frame = (): void => {
    stream.sessions
      .at(-1)
      ?.emit(
        { kind: "changed", hasBinaryPayload: false, scopeId: SCOPE, seq },
        null,
      );
  };
  const moved = () => {
    seq += 1;
    return { scopeId: SCOPE, seq };
  };
  cloud.handlers.save = (request) => ({
    ...cloud.serve.save(request),
    change: moved(),
  });
  cloud.handlers.delete = (request) => ({
    ...cloud.serve.delete(request),
    outcome: "deleted",
    change: moved(),
  });
  const acquire = () =>
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: cloud.client,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
  /** Another device's change: the counter moves, then the frame says so. */
  const elsewhere = (): void => {
    moved();
    frame();
  };
  return { cloud, stream, acquire, frame, elsewhere };
}

/** Lets every request and apply finish, well short of the 30 s listing. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1_000);
}

/** A team computer's session, listed, with its stream's first frame heard. */
async function startedSession() {
  const window_ = setup();
  window_.acquire();
  await settle();
  window_.frame();
  await settle();
  return window_;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  registerDraftComputers(
    new Map([[HOST_ID, { kind: "team", id: "team-1", name: "Team" }]]),
  );
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  cloudDraftChanges.setStreamClient(null, null);
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  useAuthStore.getState().setSignedOut();
  forgetDraftComputers();
  surface.hostClient = null;
  vi.useRealTimers();
});

describe("a team computer's drafts following the cloud's changes", () => {
  it("does not list again for its own save", async () => {
    const { cloud, frame } = await startedSession();
    const listings = cloud.listings.length;

    rig("a composer draft").type(HOST_ID, "mine");
    await settle();
    expect(cloud.saves).toHaveLength(1);
    frame();
    await settle();

    expect(cloud.listings).toHaveLength(listings);
  });

  it("does not list again for its own delete", async () => {
    const { cloud, frame } = await startedSession();
    const draftId = rig("a Start page draft").type(HOST_ID, "mine");
    await settle();
    frame();
    await settle();
    const listings = cloud.listings.length;

    deleteLandingDraftThroughHost(draftId, HOST_ID, cloud.client);
    await settle();
    expect(cloud.deletes).toHaveLength(1);
    frame();
    await settle();

    expect(cloud.listings).toHaveLength(listings);
  });

  it.each(["a Start page draft", "a composer draft", "a question's answers"])(
    "lists once and shows the text another device saved: %s",
    async (name) => {
      const { cloud, elsewhere } = await startedSession();
      bindRig(name);
      const target = rig(name);
      const listings = cloud.listings.length;

      cloud.put(target.document("draft-elsewhere", 1, "from the phone"));
      elsewhere();
      await settle();

      expect(cloud.listings).toHaveLength(listings + 1);
      expect(target.held()?.text).toBe("from the phone");
    },
  );

  it("lists once more when a frame arrives during an in-flight listing and installs the newer text", async () => {
    const { cloud, elsewhere } = await startedSession();
    bindComposerDraftHost(RIG_ADDRESS, HOST_ID);
    const composer = rig("a composer draft");
    const listings = cloud.listings.length;
    const listingStarted = Promise.withResolvers<void>();
    const releaseListing = Promise.withResolvers<void>();

    cloud.put(composer.document("draft-elsewhere", 1, "older"));
    cloud.handlers.list = async (request) => {
      const snapshot = cloud.serve.list(request);
      cloud.handlers.list = cloud.serve.list;
      listingStarted.resolve();
      await releaseListing.promise;
      return snapshot;
    };
    elsewhere();
    await listingStarted.promise;

    cloud.put(composer.document("draft-elsewhere", 2, "newer"));
    elsewhere();
    releaseListing.resolve();
    await settle();

    expect(cloud.listings).toHaveLength(listings + 2);
    expect(composer.held()?.text).toBe("newer");
  });

  it("lists and shows the other device's text when another device saved before our own save landed", async () => {
    const { cloud, frame, elsewhere } = await startedSession();
    bindComposerDraftHost(RIG_ADDRESS, HOST_ID);
    const composer = rig("a composer draft");
    const start = rig("a Start page draft");
    const listings = cloud.listings.length;
    const saveStarted = Promise.withResolvers<void>();
    const allowSave = Promise.withResolvers<void>();
    const defaultSave = cloud.handlers.save;
    cloud.handlers.save = async (request) => {
      cloud.handlers.save = defaultSave;
      saveStarted.resolve();
      await allowSave.promise;
      return defaultSave(request);
    };

    start.type(HOST_ID, "mine");
    await vi.advanceTimersByTimeAsync(0);
    await saveStarted.promise;

    cloud.put(composer.document("draft-elsewhere", 1, "from the phone"));
    elsewhere();
    expect(cloud.listings).toHaveLength(listings);

    allowSave.resolve();
    await settle();
    frame();
    await settle();

    expect(cloud.listings).toHaveLength(listings + 1);
    expect(composer.held()?.text).toBe("from the phone");
  });

  it("lists another device's change when a save conflict carries its mark", async () => {
    const { cloud, stream, frame } = await startedSession();
    bindComposerDraftHost(RIG_ADDRESS, HOST_ID);
    const composer = rig("a composer draft");
    const start = rig("a Start page draft");
    const startId = start.type(HOST_ID, "mine v1");
    await settle();
    frame();
    await settle();
    const listings = cloud.listings.length;

    cloud.put(start.document(startId, 2, "theirs"));
    cloud.put(composer.document("draft-elsewhere", 1, "from the phone"));
    const defaultSave = cloud.handlers.save;
    cloud.handlers.save = (request) => {
      cloud.handlers.save = defaultSave;
      const answer = cloud.serve.save(request);
      return { ...answer, change: { scopeId: SCOPE, seq: 2 } };
    };

    start.type(HOST_ID, "mine v2");
    await vi.advanceTimersByTimeAsync(0);
    stream.sessions
      .at(-1)
      ?.emit(
        { kind: "changed", hasBinaryPayload: false, scopeId: SCOPE, seq: 2 },
        null,
      );
    await settle();

    expect(cloud.listings).toHaveLength(listings + 1);
    expect(composer.held()?.text).toBe("from the phone");
  });

  it("opens a closed stream again when a composer opens on the session", async () => {
    const { stream, acquire } = await startedSession();
    stream.sessions[0]?.emitStatus("closed");

    acquire();

    expect(stream.sessions).toHaveLength(2);
  });
});

describe("a person's own computer", () => {
  it("opens no changes stream", async () => {
    registerPersonalDraftComputers(VIEWER, [HOST_ID]);
    const { stream } = setup();
    const request = vi.fn((_method: string) =>
      Promise.resolve({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: null,
      }),
    );

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: withDraftTestRequestMethods({ request }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await settle();

    expect(request).toHaveBeenCalled();
    expect(stream.subscribes).toEqual([]);
  });
});
