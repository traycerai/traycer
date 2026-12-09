import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  artifactImageFinishResponseFixtures,
  type CommitArtifactImageResponse,
  type FinishArtifactImageRequest,
  type PrepareArtifactImageResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  handleHostClients,
} from "@/lib/registries/epic-session-registry";
import {
  mountEpicSession,
  openLoadedEpicSessionOf,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import type { ArtifactBodyResidentLease } from "@/stores/epics/open-epic/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { EpicArtifactRoomAvailability } from "@/stores/epics/open-epic/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import {
  finishOwedArtifactImage,
  observeOwedArtifactImages,
  type OwedArtifactImage,
  type OwedArtifactImageOutcome,
} from "../owed-artifact-images";

const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));

const EPIC_ID = "epic-owed-image";
const ARTIFACT_ID = "artifact-owed-image";
const SRC = "images/shot.png";
const OTHER_SRC = "images/unrelated.png";
const HASH = "b".repeat(64);
const TODAYS_MESSAGE = "Couldn't add the image to this artifact.";

type Attachment = "found" | "missing" | "downloading" | "throws";

/** What a server negotiated for `epic.fetchArtifactAttachment`. */
type NegotiatedAttachmentVersion = { major: number; minor: number } | null;

/** Records what the mock host negotiated, as a handshake's `openAck` does. */
function negotiateAttachmentRead(version: NegotiatedAttachmentVersion): void {
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "epic.prepareArtifactImage": { major: 1, minor: 0 },
    "epic.finishArtifactImage": { major: 1, minor: 0 },
    ...(version === null ? {} : { "epic.fetchArtifactAttachment": version }),
  });
}

interface ServerCall {
  readonly method: "prepare" | "commit" | "abort";
  /** Whether a session was serving the task when the call arrived. */
  readonly servingWhenCalled: boolean;
  readonly operationId: string | null;
}

interface FakeServer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly calls: ServerCall[];
  /** The `epic.fetchArtifactAttachment` reads this server was asked. */
  fetches: number;
  /** What this server answers a Prepare with; may throw. */
  prepare: () => PrepareArtifactImageResponse;
  /** What this server answers a commit with; may throw. */
  commit: () =>
    | CommitArtifactImageResponse
    | Promise<CommitArtifactImageResponse>;
  /** What the server answers when asked for the attachment. */
  attachment: Attachment;
}

function targetAnswer(code: string): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    { code, message: "The server answered." },
    "owed-image-answer",
    "epic.finishArtifactImage",
  );
  markTargetAnswer(error);
  return error;
}

function readOnlyAnswer(): HostRpcError {
  return targetAnswer("E_EPIC_READ_ONLY");
}

function callMethods(server: FakeServer): string[] {
  return server.calls.map((call) => call.method);
}

function fakeServer(isServing: () => boolean): FakeServer {
  return fakeServerAt(isServing, mockLocalHostEntry);
}

function fakeServerAt(
  isServing: () => boolean,
  entry: HostDirectoryEntry,
): FakeServer {
  const calls: ServerCall[] = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "owed-image-request",
    handlers: {
      "epic.prepareArtifactImage": () => {
        calls.push({
          method: "prepare",
          servingWhenCalled: isServing(),
          operationId: null,
        });
        return server.prepare();
      },
      "epic.fetchArtifactAttachment": () => {
        server.fetches += 1;
        switch (server.attachment) {
          case "found":
            return { ok: true, bytesBase64: "AQID", mediaType: "image/png" };
          case "missing":
            return { ok: false, reason: "missing" };
          case "downloading":
            return {
              ok: false,
              reason: "downloading",
              receivedBytes: 1,
              totalBytes: 2,
            };
          case "throws":
            throw targetAnswer("E_FETCH_FAILED");
        }
      },
      "epic.finishArtifactImage": (request: FinishArtifactImageRequest) => {
        calls.push({
          method: request.commit ? "commit" : "abort",
          servingWhenCalled: isServing(),
          operationId: request.operationId,
        });
        return request.commit
          ? server.commit()
          : artifactImageFinishResponseFixtures.abort.aborted;
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(createAppQueryClient()),
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger,
  });
  const client = spine.createRequester(entry);
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok",
    }),
  );
  const server: FakeServer = {
    client,
    calls,
    fetches: 0,
    prepare: () => ({
      ok: true,
      operationId: "op-1",
      attachmentHash: HASH,
      mediaType: "image/png",
      src: SRC,
    }),
    commit: () => artifactImageFinishResponseFixtures.commit.committed,
    attachment: "missing",
  };
  return server;
}

const REFUSED_PREPARE: PrepareArtifactImageResponse = {
  ok: false,
  state: "invalid-image",
  message: "The image could not be read.",
};

function imageElement(): Y.XmlElement {
  return imageElementAt(SRC);
}

function imageElementAt(src: string): Y.XmlElement {
  const image = new Y.XmlElement("image");
  image.setAttribute("src", src);
  image.setAttribute("alt", "shot.png");
  image.setAttribute("attachmentHash", HASH);
  image.setAttribute("mediaType", "image/png");
  return image;
}

function srcsInBody(body: Y.XmlFragment): string[] {
  return body
    .toArray()
    .filter(
      (node): node is Y.XmlElement =>
        node instanceof Y.XmlElement && node.nodeName === "image",
    )
    .map((image) => String(image.getAttribute("src")));
}

function owedImage(userId: string | null): OwedArtifactImage {
  return {
    epicId: EPIC_ID,
    artifactId: ARTIFACT_ID,
    userId,
    bytes: new Uint8Array([1, 2, 3]),
    src: SRC,
    attachmentHash: HASH,
  };
}

function expectTodaysMessageOnce(): void {
  expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  expect(reportableErrorToast).toHaveBeenCalledWith(
    TODAYS_MESSAGE,
    expect.anything(),
    expect.anything(),
  );
}

/**
 * A real session of the task, with the artifact's body served from a document
 * of the test's own. Not yet in the registry and not yet serving: the owner
 * waits for the task to be served, which `serve` makes true.
 */
function sessionWithBody(initialBody: ReadonlyArray<Y.XmlElement>) {
  return sessionOfWithBody(initialBody, null);
}

/** `sessionWithBody`, opened for the account `userId`. */
function sessionOfWithBody(
  initialBody: ReadonlyArray<Y.XmlElement>,
  userId: string | null,
) {
  return serveBodyOn(
    openLoadedEpicSessionOf(EPIC_ID, "test-host", userId),
    initialBody,
  );
}

/** `handle`'s artifact body, served from a document of the test's own. */
function serveBodyOn<Handle extends OpenEpicStoreHandle>(
  handle: Handle,
  initialBody: ReadonlyArray<Y.XmlElement>,
) {
  const body = new Y.Doc().getXmlFragment("artifact-body");
  body.insert(0, [...initialBody]);
  const state = handle.store.getState;
  const release = vi.fn<() => void>();
  /** Whether the artifact was marked read-only at each lease taken. */
  const readOnlyAtAcquire: boolean[] = [];
  const control: { availability: EpicArtifactRoomAvailability } = {
    availability: "ready",
  };
  vi.spyOn(handle.store, "getState").mockImplementation(() => ({
    ...state(),
    acquireResidentArtifactBodyLease: (): ArtifactBodyResidentLease => {
      readOnlyAtAcquire.push(
        state().artifactRooms.readOnlyByArtifactId?.[ARTIFACT_ID] === true,
      );
      return { release, resident: Promise.resolve() };
    },
    getArtifactFragment: () => body,
    getArtifactBodyAvailability: () => control.availability,
  }));
  return { handle, body, release, readOnlyAtAcquire, control };
}

/** Marks the artifact read-only, or clears the mark, on `handle`. */
function setReadOnly(handle: OpenEpicStoreHandle, readOnly: boolean): void {
  const { artifactRooms } = handle.store.getState();
  const { [ARTIFACT_ID]: _cleared, ...others } =
    artifactRooms.readOnlyByArtifactId ?? {};
  handle.store.setState({
    artifactRooms: {
      ...artifactRooms,
      readOnlyByArtifactId: readOnly
        ? { ...others, [ARTIFACT_ID]: true }
        : others,
    },
  });
}

/**
 * Lets everything the code can do without a change run, on a fake clock: the
 * owner has no timer, so nothing can move it but an event, and a negative
 * assertion is an advance past any budget.
 */
async function advanceWithoutAnyEvent(): Promise<void> {
  vi.useFakeTimers();
  try {
    await vi.advanceTimersByTimeAsync(60_000);
  } finally {
    vi.useRealTimers();
  }
}

const openedHandles: OpenedStoreForTest[] = [];

beforeEach(() => {
  reportableErrorToast.mockReset();
  negotiateAttachmentRead({ major: 1, minor: 1 });
});

afterEach(() => {
  vi.restoreAllMocks();
  __getOpenEpicRegistryForTests().disposeAll();
  openedHandles.splice(0).forEach((handle) => handle.dispose());
  __resetEpicDraftGuardForTests();
  resetNegotiatedManifests();
});

/** Makes `handle` the session that serves the task with `server`. */
function serve(handle: OpenEpicStoreHandle, server: FakeServer): void {
  handleHostClients.set(handle, server.client);
  handle.store.setState({
    hostTransportStatus: "open",
    permissionRole: "editor",
    artifacts: {
      byId: {
        [ARTIFACT_ID]: {
          id: ARTIFACT_ID,
          kind: "spec",
          title: "notes",
          folderName: "",
          parentId: null,
          artifactRoomId: null,
          createdAt: 0,
          updatedAt: 0,
          status: null,
          createdManually: true,
        },
      },
      allIds: [ARTIFACT_ID],
    },
  });
}

/** Mounts a session of `userId` serving `initialBody` through `server`. */
function mountServingOf(
  server: FakeServer,
  initialBody: ReadonlyArray<Y.XmlElement>,
  userId: string | null,
) {
  const session = sessionOfWithBody(initialBody, userId);
  openedHandles.push(session.handle);
  mountEpicSession(session.handle);
  serve(session.handle, server);
  return session;
}

/** `mountServingOf`, for a session with no account. */
function mountServing(
  server: FakeServer,
  initialBody: ReadonlyArray<Y.XmlElement>,
) {
  return mountServingOf(server, initialBody, null);
}

describe("finishOwedArtifactImage", () => {
  it("waits while nothing serves the task, then commits on the session that serves it and writes nothing to the body", async () => {
    let serving = false;
    const server = fakeServer(() => serving);
    const { handle, body } = sessionWithBody([imageElement()]);
    openedHandles.push(handle);
    mountEpicSession(handle);

    const finished = finishOwedArtifactImage(owedImage(null));
    serving = true;
    serve(handle, server);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(server.calls.every((call) => call.servingWhenCalled)).toBe(true);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("settles two owed pastes of the same bytes as one: one promise, one prepare, one commit, one owed and one settled", async () => {
    const server = fakeServer(() => true);
    const { body } = mountServing(server, [imageElement(), imageElement()]);
    const seen: string[] = [];
    const stop = observeOwedArtifactImages({
      owed: () => seen.push("owed"),
      settled: (_image, outcome) => seen.push(`settled:${outcome}`),
    });

    const first = finishOwedArtifactImage(owedImage(null));
    const second = finishOwedArtifactImage(owedImage(null));

    expect(second).toBe(first);
    await expect(first).resolves.toBe("committed");
    stop();
    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(seen).toEqual(["owed", "settled:committed"]);
    expect(srcsInBody(body)).toEqual([SRC, SRC]);
  });

  it("removes every image at its src, and only those, when the server refuses and the attachment is absent, and shows today's message once", async () => {
    const server = fakeServer(() => true);
    server.prepare = () => REFUSED_PREPARE;
    server.attachment = "missing";
    const { body } = mountServing(server, [
      imageElement(),
      imageElementAt(OTHER_SRC),
      imageElement(),
    ]);

    await expect(finishOwedArtifactImage(owedImage(null))).resolves.toBe(
      "refused",
    );

    expect(srcsInBody(body)).toEqual([OTHER_SRC]);
    expect(server.fetches).toBe(1);
    expectTodaysMessageOnce();
  });

  it.each([
    ["found", "found", { major: 1, minor: 1 }],
    ["downloading", "downloading", { major: 1, minor: 1 }],
    ["missing at 1.0", "missing", { major: 1, minor: 0 }],
    ["missing at an unknown version", "missing", null],
    ["a failed read", "throws", { major: 1, minor: 1 }],
  ] as const)(
    "removes nothing when the server refuses and the read answers %s, and shows today's message once",
    async (_name, attachment, version) => {
      negotiateAttachmentRead(version);
      const server = fakeServer(() => true);
      server.prepare = () => REFUSED_PREPARE;
      server.attachment = attachment;
      const { body } = mountServing(server, [
        imageElement(),
        imageElementAt(OTHER_SRC),
        imageElement(),
      ]);

      await expect(finishOwedArtifactImage(owedImage(null))).resolves.toBe(
        "refused",
      );

      expect(srcsInBody(body)).toEqual([SRC, OTHER_SRC, SRC]);
      expect(server.fetches).toBe(1);
      expectTodaysMessageOnce();
    },
  );

  it("removes nothing from a read-only body when the server refuses, and still shows today's message", async () => {
    const server = fakeServer(() => true);
    server.prepare = () => REFUSED_PREPARE;
    server.attachment = "missing";
    const { handle, body } = mountServing(server, [imageElement()]);
    setReadOnly(handle, true);

    await expect(finishOwedArtifactImage(owedImage(null))).resolves.toBe(
      "refused",
    );

    expect(srcsInBody(body)).toEqual([SRC]);
    expectTodaysMessageOnce();
  });

  it("settles as removed, and prepares nothing, when no image with its src is left in the body", async () => {
    const server = fakeServer(() => true);
    mountServing(server, [imageElementAt(OTHER_SRC)]);

    await expect(finishOwedArtifactImage(owedImage(null))).resolves.toBe(
      "removed",
    );

    expect(server.calls).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("a lost operation prepares again at once, then waits for a session change; two devices owing the same bytes lose nothing and both commit", async () => {
    const secondCommit = Promise.withResolvers<void>();
    const lost = fakeServer(() => true);
    lost.commit = () => {
      if (lost.calls.filter((call) => call.method === "commit").length === 2)
        secondCommit.resolve();
      return artifactImageFinishResponseFixtures.commit.unknownOperation;
    };
    const deviceA = mountServingOf(lost, [imageElement()], "user-a");
    const ownerA = finishOwedArtifactImage(owedImage("user-a"));
    const ownerB = finishOwedArtifactImage(owedImage("user-b"));
    await secondCommit.promise;
    await advanceWithoutAnyEvent();

    expect(callMethods(lost)).toEqual([
      "prepare",
      "commit",
      "prepare",
      "commit",
    ]);
    expect(srcsInBody(deviceA.body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();

    // The next session of account B serves, then one of account A again.
    const serverB = fakeServer(() => true);
    const sessionB = sessionOfWithBody([imageElement()], "user-b");
    const serverA = fakeServer(() => true);
    const sessionA = sessionOfWithBody([imageElement()], "user-a");
    openedHandles.push(sessionB.handle, sessionA.handle);
    serve(sessionB.handle, serverB);
    serve(sessionA.handle, serverA);
    replaceMountedEpicSession(deviceA.handle, sessionB.handle);
    await expect(ownerB).resolves.toBe("committed");
    replaceMountedEpicSession(sessionB.handle, sessionA.handle);
    await expect(ownerA).resolves.toBe("committed");

    expect(callMethods(serverB)).toEqual(["prepare", "commit"]);
    expect(callMethods(serverA)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(deviceA.body)).toEqual([SRC]);
    expect(srcsInBody(sessionB.body)).toEqual([SRC]);
    expect(srcsInBody(sessionA.body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it.each(["prepare", "finish"] as const)(
    "a read-only answer to %s is no refusal: no message, one prepare on that session however it changes, demand released, and a writable computer then commits",
    async (answeredBy) => {
      const readOnly = fakeServer(() => true);
      const answered = Promise.withResolvers<void>();
      if (answeredBy === "prepare")
        readOnly.prepare = () => {
          answered.resolve();
          throw readOnlyAnswer();
        };
      else
        readOnly.commit = () => {
          answered.resolve();
          throw readOnlyAnswer();
        };
      const first = warmControllerSession(readOnly, [imageElement()]);
      const finished = finishOwedArtifactImage(owedImage("alice"));
      await answered.promise;

      await vi.waitFor(() => {
        expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
        expect(
          getEpicSessionController().readEntryStatusForTests(EPIC_ID)
            ?.demandHeld,
        ).toBe(false);
      });
      // The session changes without being replaced: it is still read-only.
      first.handle.store.setState({ permissionRole: "owner" });
      first.handle.store.setState({ permissionRole: "editor" });
      await advanceWithoutAnyEvent();

      expect(readOnly.calls.filter((c) => c.method === "prepare")).toHaveLength(
        1,
      );
      expect(reportableErrorToast).not.toHaveBeenCalled();
      expect(srcsInBody(first.body)).toEqual([SRC]);

      // The task's tab closes, so no controller entry follows what mounts
      // next: a computer's session of the same account.
      closeTestEpicTab("tab-owed-image");
      const computer = fakeServer(() => true);
      const successor = sessionOfWithBody([imageElement()], "alice");
      openedHandles.push(successor.handle);
      serve(successor.handle, computer);
      mountEpicSession(successor.handle);

      await expect(finished).resolves.toBe("committed");
      expect(callMethods(computer)).toEqual(["prepare", "commit"]);
      expect(readOnly.calls.filter((c) => c.method === "prepare")).toHaveLength(
        1,
      );
      expect(reportableErrorToast).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "access is lost",
      (handle: OpenEpicStoreHandle) =>
        handle.store.setState({ accessLost: true }),
    ],
    [
      "the artifact is deleted",
      (handle: OpenEpicStoreHandle) =>
        handle.store.setState({
          deletedArtifacts: {
            byId: {
              [ARTIFACT_ID]: {
                id: ARTIFACT_ID,
                kind: "spec",
                title: "notes",
                deletedAt: "2026-01-01T00:00:00Z",
                status: null,
              },
            },
            allIds: [ARTIFACT_ID],
          },
        }),
    ],
    [
      "the body is refused for good",
      (handle: OpenEpicStoreHandle) =>
        handle.store.setState({
          artifactRooms: {
            ...handle.store.getState().artifactRooms,
            terminalRefusalByArtifactId: { [ARTIFACT_ID]: true },
          },
        }),
    ],
  ] as const)(
    "settles refused with today's message once, and sends nothing, when %s",
    async (_name, makeTerminal) => {
      const server = fakeServer(() => true);
      const { handle } = mountServing(server, [imageElement()]);
      makeTerminal(handle);

      await expect(finishOwedArtifactImage(owedImage(null))).resolves.toBe(
        "refused",
      );

      expect(server.calls).toEqual([]);
      expect(server.fetches).toBe(0);
      expectTodaysMessageOnce();
    },
  );

  it("holds the epic's demand and the park guard from the round's start until it settles", async () => {
    const commitStarted = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<CommitArtifactImageResponse>();
    const server = fakeServer(() => true);
    server.commit = () => {
      commitStarted.resolve();
      return answer.promise;
    };
    warmControllerSession(server, [imageElement()]);
    const controller = getEpicSessionController();
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(false);
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    const finished = finishOwedArtifactImage(owedImage("alice"));
    await commitStarted.promise;

    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(true);

    answer.resolve(artifactImageFinishResponseFixtures.commit.committed);
    await expect(finished).resolves.toBe("committed");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
    await vi.waitFor(() =>
      expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(
        false,
      ),
    );
  });

  it("a second move starts during the owner's Finish; the successor takes the next round and the bytes are committed", async () => {
    const commitStarted = Promise.withResolvers<void>();
    const firstCommit = Promise.withResolvers<CommitArtifactImageResponse>();
    const first = fakeServer(() => true);
    first.commit = () => {
      commitStarted.resolve();
      return firstCommit.promise;
    };
    const second = fakeServer(() => true);
    const outgoing = sessionWithBody([imageElement()]);
    const successor = sessionWithBody([imageElement()]);
    openedHandles.push(outgoing.handle, successor.handle);
    mountEpicSession(outgoing.handle);
    serve(outgoing.handle, first);
    serve(successor.handle, second);

    const finished = finishOwedArtifactImage(owedImage(null));
    await commitStarted.promise;
    replaceMountedEpicSession(outgoing.handle, successor.handle);
    firstCommit.resolve(artifactImageFinishResponseFixtures.commit.committed);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(second)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(successor.body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("reports the hand-over and then the outcome to an observer", async () => {
    const server = fakeServer(() => true);
    mountServing(server, [imageElement()]);
    const seen: string[] = [];
    const stop = observeOwedArtifactImages({
      owed: (image) => seen.push(`owed:${image.src}`),
      settled: (image, outcome: OwedArtifactImageOutcome) =>
        seen.push(`settled:${image.src}:${outcome}`),
    });

    await finishOwedArtifactImage(owedImage(null));
    stop();

    expect(seen).toEqual([`owed:${SRC}`, `settled:${SRC}:committed`]);
  });

  it("commits a pool Finish whose answer was lost when the requester that sent it reads the bytes", async () => {
    const unknown = (): HostRpcError =>
      targetAnswer("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
    const pool = poolHostDirectoryEntry("wss://pool.traycer.invalid/rpc");
    if (pool === null) throw new Error("expected a pool entry");
    const server = fakeServerAt(() => true, pool);
    server.commit = () => {
      throw unknown();
    };
    useAuthStore.setState({ status: "signed-in" });
    server.attachment = "found";
    mountServingOf(server, [imageElement()], AUTHENTICATED_USER_FIXTURE_ID);

    await expect(
      finishOwedArtifactImage(owedImage(AUTHENTICATED_USER_FIXTURE_ID)),
    ).resolves.toBe("committed");

    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(server.fetches).toBe(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });
});

function closeTestEpicTab(tabId: string): void {
  const state = useEpicCanvasStore.getState();
  const { [tabId]: _closed, ...tabsById } = state.tabsById;
  useEpicCanvasStore.setState({
    tabsById,
    openTabOrder: state.openTabOrder.filter((id) => id !== tabId),
  });
  __syncEpicParkingOpenTabsForTests();
}

/**
 * A session the controller built for an open tab of the task, then left warm
 * with no surface and no demand, serving `server` with `initialBody`.
 */
function warmControllerSession(
  server: FakeServer,
  initialBody: ReadonlyArray<Y.XmlElement>,
) {
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    resolveHostClient: () => server.client,
  });
  mountTestSelectionAuthority({
    hosts: [
      { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
    ],
    savedPick: "host-a",
    readyComputers: ["host-a"],
    pool: "disabled",
  });
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "alice", userName: "alice", email: "alice" },
    contextMetadata: { userId: "alice", username: "alice" },
  });
  openTestEpicTab("tab-owed-image", EPIC_ID, "Named");
  setEpicSurfaceVisibility(EPIC_ID, "tab-owed-image", true);
  const detach = getEpicSessionController().attachSurface(
    EPIC_ID,
    "tab-owed-image",
  );
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the controller opened no session");
  const session = serveBodyOn(handle, initialBody);
  serve(handle, server);
  // The tab strip evicts the surface: the session is warm, with no demand.
  setEpicSurfaceVisibility(EPIC_ID, "tab-owed-image", false);
  detach();
  expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(handle);
  return session;
}

describe("an image owed after the surface that held its session is evicted", () => {
  afterEach(() => {
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("is committed on the session the controller keeps warm, and stays", async () => {
    const server = fakeServer(() => true);
    const { body } = warmControllerSession(server, [imageElement()]);

    await expect(finishOwedArtifactImage(owedImage("alice"))).resolves.toBe(
      "committed",
    );

    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(body)).toEqual([SRC]);
  });
});
