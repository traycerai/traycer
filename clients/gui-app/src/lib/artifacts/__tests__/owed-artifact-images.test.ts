import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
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
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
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
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { releaseUnsyncedExitFence } from "@/lib/windows/unsynced-exit-fence";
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
  finishOwedArtifactImageAfterReadOnly,
  type OwedArtifactImage,
} from "../owed-artifact-images";

const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));

const EPIC_ID = "epic-owed-image";
const ARTIFACT_ID = "artifact-owed-image";
const SRC = "images/shot.png";
const OTHER_SRC = "images/unrelated.png";
const HASH = "b".repeat(64);
/** The account every fixture session, client and owed image belongs to unless a case names another. */
const OWNER = AUTHENTICATED_USER_FIXTURE_ID;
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
  /** What the client's requests reach, at the transport edge. */
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly calls: ServerCall[];
  /** The `epic.fetchArtifactAttachment` reads this server was asked. */
  fetches: number;
  /** What this server answers a Prepare with; may throw. */
  prepare: () =>
    | PrepareArtifactImageResponse
    | Promise<PrepareArtifactImageResponse>;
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

/** Makes `client` request as `account`, which is what a session of that account's client does. */
function requestAs(client: HostClient<HostRpcRegistry>, account: string): void {
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok",
      identity: { userId: account, username: account, providerHandle: null },
    }),
  );
}

function fakeServer(isServing: () => boolean): FakeServer {
  return fakeServerAs(isServing, OWNER);
}

/** A server whose client requests as `account`, as a session of that account's client does. */
function fakeServerAs(isServing: () => boolean, account: string): FakeServer {
  return fakeServerAt(isServing, mockLocalHostEntry, account);
}

function fakeServerAt(
  isServing: () => boolean,
  entry: HostDirectoryEntry,
  account: string,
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
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  const client = spine.createRequester(entry);
  requestAs(client, account);
  const server: FakeServer = {
    client,
    messenger,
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

function owedImage(userId: string): OwedArtifactImage {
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
  return sessionOfWithBody(initialBody, OWNER);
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
  return serveFragmentOn(handle, body);
}

/** `handle`'s artifact body, served from `body`, a fragment of the test's own. */
function serveFragmentOn<Handle extends OpenEpicStoreHandle>(
  handle: Handle,
  body: Y.XmlFragment,
) {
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
async function advanceWithoutAnyEvent(ms: number): Promise<void> {
  vi.useFakeTimers();
  try {
    await vi.advanceTimersByTimeAsync(ms);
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
  vi.useRealTimers();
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

/** `mountServingOf`, for a session of the default account. */
function mountServing(
  server: FakeServer,
  initialBody: ReadonlyArray<Y.XmlElement>,
) {
  return mountServingOf(server, initialBody, OWNER);
}

describe("finishOwedArtifactImage", () => {
  it("waits while nothing serves the task, then commits on the session that serves it and writes nothing to the body", async () => {
    let serving = false;
    const server = fakeServer(() => serving);
    const { handle, body } = sessionWithBody([imageElement()]);
    openedHandles.push(handle);
    mountEpicSession(handle);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    serving = true;
    serve(handle, server);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(server.calls.every((call) => call.servingWhenCalled)).toBe(true);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("settles two owed pastes of the same bytes as one: one promise, one prepare, one commit", async () => {
    const server = fakeServer(() => true);
    const { body } = mountServing(server, [imageElement(), imageElement()]);

    const first = finishOwedArtifactImage(owedImage(OWNER));
    const second = finishOwedArtifactImage(owedImage(OWNER));

    expect(second).toBe(first);
    await expect(first).resolves.toBe("committed");
    expect(callMethods(server)).toEqual(["prepare", "commit"]);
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

    await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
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

      await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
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

    await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
      "refused",
    );

    expect(srcsInBody(body)).toEqual([SRC]);
    expectTodaysMessageOnce();
  });

  it("settles as removed, and prepares nothing, when no image with its src is left in the body", async () => {
    const server = fakeServer(() => true);
    mountServing(server, [imageElementAt(OTHER_SRC)]);

    await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
      "removed",
    );

    expect(server.calls).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("a lost operation prepares again at once, then waits for a session change; two devices with synced bodies, each owing a copy of the same bytes, lose nothing and both commit", async () => {
    vi.useFakeTimers();
    // Two devices' documents, synced to each other: each holds both pastes.
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    docA.on("update", (update: Uint8Array) => Y.applyUpdate(docB, update));
    docB.on("update", (update: Uint8Array) => Y.applyUpdate(docA, update));
    const bodyA = docA.getXmlFragment("artifact-body");
    const bodyB = docB.getXmlFragment("artifact-body");
    bodyA.insert(0, [imageElement()]);
    bodyB.insert(0, [imageElement()]);
    expect(srcsInBody(bodyA)).toEqual([SRC, SRC]);
    expect(srcsInBody(bodyB)).toEqual([SRC, SRC]);
    const secondCommit = Promise.withResolvers<void>();
    const lost = fakeServerAs(() => true, "user-a");
    lost.commit = () => {
      if (lost.calls.filter((call) => call.method === "commit").length === 2)
        secondCommit.resolve();
      return artifactImageFinishResponseFixtures.commit.unknownOperation;
    };
    const deviceA = serveFragmentOn(
      openLoadedEpicSessionOf(EPIC_ID, "test-host", "user-a"),
      bodyA,
    );
    openedHandles.push(deviceA.handle);
    mountEpicSession(deviceA.handle);
    serve(deviceA.handle, lost);
    const ownerA = finishOwedArtifactImage(owedImage("user-a"));
    const ownerB = finishOwedArtifactImage(owedImage("user-b"));
    await secondCommit.promise;
    // Short of the first retry delay, and with no change of the serving pair.
    await vi.advanceTimersByTimeAsync(1_999);

    expect(callMethods(lost)).toEqual([
      "prepare",
      "commit",
      "prepare",
      "commit",
    ]);
    expect(srcsInBody(bodyA)).toEqual([SRC, SRC]);
    expect(srcsInBody(bodyB)).toEqual([SRC, SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();

    // The next session of account B serves, then one of account A again.
    const serverB = fakeServerAs(() => true, "user-b");
    const sessionB = serveFragmentOn(
      openLoadedEpicSessionOf(EPIC_ID, "test-host", "user-b"),
      bodyB,
    );
    const serverA = fakeServerAs(() => true, "user-a");
    const sessionA = serveFragmentOn(
      openLoadedEpicSessionOf(EPIC_ID, "test-host", "user-a"),
      bodyA,
    );
    openedHandles.push(sessionB.handle, sessionA.handle);
    serve(sessionB.handle, serverB);
    serve(sessionA.handle, serverA);
    replaceMountedEpicSession(deviceA.handle, sessionB.handle);
    await expect(ownerB).resolves.toBe("committed");
    replaceMountedEpicSession(sessionB.handle, sessionA.handle);
    await expect(ownerA).resolves.toBe("committed");

    expect(callMethods(serverB)).toEqual(["prepare", "commit"]);
    expect(callMethods(serverA)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(bodyA)).toEqual([SRC, SRC]);
    expect(srcsInBody(bodyB)).toEqual([SRC, SRC]);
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
      const finished = finishOwedArtifactImage(owedImage(OWNER));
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
      await advanceWithoutAnyEvent(60_000);

      expect(readOnly.calls.filter((c) => c.method === "prepare")).toHaveLength(
        1,
      );
      expect(reportableErrorToast).not.toHaveBeenCalled();
      expect(srcsInBody(first.body)).toEqual([SRC]);

      // The task's tab closes, so no controller entry follows what mounts
      // next: a computer's session of the same account.
      closeTestEpicTab("tab-owed-image");
      const computer = fakeServer(() => true);
      const successor = sessionOfWithBody([imageElement()], OWNER);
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
  ] as const)(
    "settles refused with today's message once, and sends nothing, when %s",
    async (_name, makeTerminal) => {
      const server = fakeServer(() => true);
      const { handle } = mountServing(server, [imageElement()]);
      makeTerminal(handle);

      await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
        "refused",
      );

      expect(server.calls).toEqual([]);
      expect(server.fetches).toBe(0);
      expectTodaysMessageOnce();
    },
  );

  it("waits, with no message and nothing removed or sent, while the body's lane is refused for good, and a later serving change commits it once", async () => {
    const server = fakeServer(() => true);
    const { handle, body } = mountServing(server, [imageElement()]);
    handle.store.setState({
      artifactRooms: {
        ...handle.store.getState().artifactRooms,
        terminalRefusalByArtifactId: { [ARTIFACT_ID]: true },
      },
    });

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await advanceWithoutAnyEvent(60_000);

    expect(await Promise.race([finished, Promise.resolve("waiting")])).toBe(
      "waiting",
    );
    expect(server.calls).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(srcsInBody(body)).toEqual([SRC]);

    // The lane serves again, from another client.
    const second = fakeServer(() => true);
    handle.store.setState({
      artifactRooms: {
        ...handle.store.getState().artifactRooms,
        terminalRefusalByArtifactId: {},
      },
    });
    handleHostClients.set(handle, second.client);
    handle.store.setState({ hostTransportStatus: "open" });

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(second)).toEqual(["prepare", "commit"]);
    expect(server.calls).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(srcsInBody(body)).toEqual([SRC]);
  });

  it("a server whose copy is read-only keeps the image with no message, is asked nothing more and no timer ends the wait; a transport reconnect then sends exactly one Prepare", async () => {
    const server = fakeServer(() => true);
    let prepares = 0;
    server.prepare = () => {
      prepares += 1;
      throw readOnlyAnswer();
    };
    const { handle, body } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await vi.waitFor(() => expect(prepares).toBe(1));
    await advanceWithoutAnyEvent(10 * 60_000);

    expect(prepares).toBe(1);
    expect(await Promise.race([finished, Promise.resolve("waiting")])).toBe(
      "waiting",
    );
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(srcsInBody(body)).toEqual([SRC]);

    handle.store.setState({ hostTransportStatus: "reconnecting" });
    handle.store.setState({ hostTransportStatus: "open" });

    await vi.waitFor(() => expect(prepares).toBe(2));
    await advanceWithoutAnyEvent(10 * 60_000);
    expect(prepares).toBe(2);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(srcsInBody(body)).toEqual([SRC]);
  });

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

    const finished = finishOwedArtifactImage(owedImage(OWNER));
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

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await commitStarted.promise;
    replaceMountedEpicSession(outgoing.handle, successor.handle);
    firstCommit.resolve(artifactImageFinishResponseFixtures.commit.committed);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(second)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(successor.body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("commits a pool Finish whose answer was lost when the requester that sent it reads the bytes", async () => {
    const unknown = (): HostRpcError =>
      targetAnswer("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
    const pool = poolHostDirectoryEntry("wss://pool.traycer.invalid/rpc");
    if (pool === null) throw new Error("expected a pool entry");
    const server = fakeServerAt(() => true, pool, OWNER);
    server.commit = () => {
      throw unknown();
    };
    useAuthStore.setState({ status: "signed-in" });
    server.attachment = "found";
    mountServingOf(server, [imageElement()], OWNER);

    await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
      "committed",
    );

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
    profile: { userId: OWNER, userName: OWNER, email: OWNER },
    contextMetadata: { userId: OWNER, username: OWNER },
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

    await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
      "committed",
    );

    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(body)).toEqual([SRC]);
  });
});

/**
 * Scripts the Prepare answers of `server`, one function per call (the last
 * answers every later call), and records when each call arrived on the fake
 * clock. `reached(n)` settles once n Prepares have arrived.
 */
function scriptPrepares(
  server: FakeServer,
  answers: ReadonlyArray<() => PrepareArtifactImageResponse>,
) {
  const times: number[] = [];
  const waiting: Array<{ n: number; resolve: () => void }> = [];
  server.prepare = () => {
    times.push(Date.now());
    for (const wait of waiting) if (times.length >= wait.n) wait.resolve();
    return answers[Math.min(times.length, answers.length) - 1]();
  };
  return {
    times,
    reached: (n: number): Promise<void> =>
      times.length >= n
        ? Promise.resolve()
        : new Promise((resolve) => waiting.push({ n, resolve })),
  };
}

function prepareRefused(
  state: "budget-exceeded" | "io-error",
): () => PrepareArtifactImageResponse {
  return () => ({ ok: false, state, message: "The server could not take it." });
}

function prepareAccepted(): PrepareArtifactImageResponse {
  return {
    ok: true,
    operationId: "op-1",
    attachmentHash: HASH,
    mediaType: "image/png",
    src: SRC,
  };
}

describe("an owed image the serving session cannot take now", () => {
  it.each(["budget-exceeded", "io-error"] as const)(
    "a Prepare answered %s is no refusal: nothing is removed, no message, no presence read, and the retry after 2 s commits",
    async (state) => {
      vi.useFakeTimers();
      const server = fakeServer(() => true);
      const prepares = scriptPrepares(server, [
        prepareRefused(state),
        prepareAccepted,
      ]);
      const { body } = mountServing(server, [imageElement()]);

      const finished = finishOwedArtifactImage(owedImage(OWNER));
      await prepares.reached(1);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(prepares.times).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      await expect(finished).resolves.toBe("committed");
      expect(prepares.times).toHaveLength(2);
      expect(prepares.times[1] - prepares.times[0]).toBe(2_000);
      expect(srcsInBody(body)).toEqual([SRC]);
      expect(server.fetches).toBe(0);
      expect(reportableErrorToast).not.toHaveBeenCalled();
    },
  );

  it("a 500 answer to Prepare is no refusal: the picture stays, no message, and the retry after 2 s commits", async () => {
    vi.useFakeTimers();
    const server = fakeServer(() => true);
    const prepares = scriptPrepares(server, [
      () => {
        throw targetAnswer("RPC_ERROR");
      },
      prepareAccepted,
    ]);
    const { body } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await prepares.reached(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(prepares.times).toHaveLength(1);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(finished).resolves.toBe("committed");
    expect(prepares.times).toHaveLength(2);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("a commit that does not converge in seven tries is no refusal: the picture stays, no message, and the next round after the backoff commits once", async () => {
    vi.useFakeTimers();
    const server = fakeServer(() => true);
    let commits = 0;
    server.commit = () => {
      commits += 1;
      return commits <= 7
        ? artifactImageFinishResponseFixtures.commit.notYetConverged
        : artifactImageFinishResponseFixtures.commit.committed;
    };
    const { body } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    // The seven tries end, then the backoff before the next round.
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(finished).resolves.toBe("committed");
    expect(commits).toBe(8);
    expect(callMethods(server).filter((m) => m === "prepare")).toHaveLength(2);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it.each([
    ["an unavailable server", "unavailable"],
    ["a transport failure", "moved"],
  ] as const)(
    "after %s on a session that still serves, other changes to that session send nothing before 2 s, and a change of its client sends once at once",
    async (_name, kind) => {
      vi.useFakeTimers();
      const first = fakeServer(() => true);
      const prepares = scriptPrepares(first, [
        kind === "unavailable"
          ? prepareRefused("budget-exceeded")
          : () => {
              throw targetAnswer("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
            },
        prepareAccepted,
      ]);
      const { handle } = mountServing(first, [imageElement()]);
      const second = fakeServer(() => true);

      const finished = finishOwedArtifactImage(owedImage(OWNER));
      await prepares.reached(1);
      await vi.advanceTimersByTimeAsync(0);
      // A chat delta and an unrelated state change on the same session.
      handle.store.setState({ permissionRole: "owner" });
      handle.store.setState({ permissionRole: "editor" });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(prepares.times).toHaveLength(1);
      expect(second.calls).toEqual([]);

      // The session now has another client.
      handleHostClients.set(handle, second.client);
      handle.store.setState({ hostTransportStatus: "open" });

      await expect(finished).resolves.toBe("committed");
      expect(prepares.times).toHaveLength(1);
      expect(callMethods(second)).toEqual(["prepare", "commit"]);
      expect(Date.now() - prepares.times[0]).toBe(1_000);
    },
  );

  it("repeated unavailable answers on one session prepare at 2 s, 4 s and 8 s, doubling to a 5 minute cap, and a transport that leaves open and comes back retries at once", async () => {
    vi.useFakeTimers();
    const server = fakeServer(() => true);
    const prepares = scriptPrepares(server, [prepareRefused("io-error")]);
    const { handle } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await prepares.reached(1);
    const gapsSeconds = [2, 4, 8, 16, 32, 64, 128, 256, 300, 300];
    for (const [index, gap] of gapsSeconds.entries()) {
      await vi.advanceTimersByTimeAsync(gap * 1_000 - 1);
      expect(prepares.times).toHaveLength(index + 1);
      const next = prepares.reached(index + 2);
      await vi.advanceTimersByTimeAsync(1);
      await next;
    }
    expect(
      prepares.times.slice(1).map((at, i) => (at - prepares.times[i]) / 1_000),
    ).toEqual(gapsSeconds);

    // A transport that leaves open and returns is a change of the serving
    // pair: it prepares at once, and the delay starts again at 2 s.
    const count = prepares.times.length;
    const resumed = prepares.reached(count + 1);
    handle.store.setState({ hostTransportStatus: "reconnecting" });
    handle.store.setState({ hostTransportStatus: "open" });
    await resumed;
    expect(prepares.times).toHaveLength(count + 1);
    expect(prepares.times[count] - prepares.times[count - 1]).toBeLessThan(
      300_000,
    );
    const afterReset = prepares.reached(count + 2);
    await vi.advanceTimersByTimeAsync(2_000);
    await afterReset;
    expect(prepares.times[count + 1] - prepares.times[count]).toBe(2_000);

    // End the owed image: a refusal of the picture settles it.
    server.prepare = () => REFUSED_PREPARE;
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(finished).resolves.toBe("refused");
  }, 30_000);

  it("sends the owner's Prepare on its sized 240 000 ms response budget, through the real client and policy", async () => {
    const server = fakeServer(() => true);
    const timeouts = vi.spyOn(server.messenger, "requestWithResponseTimeout");
    mountServing(server, [imageElement()]);

    await expect(finishOwedArtifactImage(owedImage(OWNER))).resolves.toBe(
      "committed",
    );

    expect(
      timeouts.mock.calls.map(([method, , responseTimeoutMs]) => [
        method,
        responseTimeoutMs,
      ]),
    ).toEqual([["epic.prepareArtifactImage", 240_000]]);
  });
});

describe("an owed image of an account that is no longer signed in", () => {
  afterEach(() => {
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  function signInAs(userId: string): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: userId },
      contextMetadata: { userId, username: userId },
    });
  }

  it("releases the epic's demand and the park guard while another account is signed in, and takes them again and commits when a session of the image's account serves", async () => {
    // Counts the holds the owner takes of the real controller, and their releases.
    const controller = getEpicSessionController();
    const realHold = controller.holdOwedWrite.bind(controller);
    const heldEpics: string[] = [];
    vi.spyOn(controller, "holdOwedWrite").mockImplementation((epicId) => {
      const stop = realHold(epicId);
      heldEpics.push(epicId);
      return () => {
        const at = heldEpics.indexOf(epicId);
        if (at >= 0) heldEpics.splice(at, 1);
        stop();
      };
    });
    signInAs(OWNER);
    const unavailable = fakeServer(() => true);
    const prepares = scriptPrepares(unavailable, [
      prepareRefused("budget-exceeded"),
    ]);
    const alice = sessionOfWithBody([imageElement()], OWNER);
    openedHandles.push(alice.handle);
    mountEpicSession(alice.handle);
    serve(alice.handle, unavailable);
    vi.useFakeTimers();

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await prepares.reached(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);
    expect(heldEpics).toEqual([EPIC_ID]);

    // Another account signs in: its session replaces the task's.
    signInAs("bob");
    const bob = sessionOfWithBody([imageElement()], "bob");
    openedHandles.push(bob.handle);
    serve(
      bob.handle,
      fakeServerAs(() => true, "bob"),
    );
    replaceMountedEpicSession(alice.handle, bob.handle);
    await vi.advanceTimersByTimeAsync(0);

    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
    expect(heldEpics).toEqual([]);

    // The account signs back in and a writable session of it serves.
    signInAs(OWNER);
    const writable = fakeServer(() => true);
    const again = sessionOfWithBody([imageElement()], OWNER);
    openedHandles.push(again.handle);
    serve(again.handle, writable);
    replaceMountedEpicSession(bob.handle, again.handle);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(writable)).toEqual(["prepare", "commit"]);
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
    expect(heldEpics).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });
});

describe("finishOwedArtifactImageAfterReadOnly", () => {
  it("does not prepare on the session whose client answered read-only, and a different session then commits", async () => {
    const readOnly = fakeServer(() => true);
    const first = mountServing(readOnly, [imageElement()]);

    const finished = finishOwedArtifactImageAfterReadOnly(
      owedImage(OWNER),
      readOnly.client,
    );
    await advanceWithoutAnyEvent(60_000);
    expect(readOnly.calls).toEqual([]);

    const writable = fakeServer(() => true);
    const successor = sessionWithBody([imageElement()]);
    openedHandles.push(successor.handle);
    serve(successor.handle, writable);
    replaceMountedEpicSession(first.handle, successor.handle);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(writable)).toEqual(["prepare", "commit"]);
    expect(readOnly.calls).toEqual([]);
  });

  it("seeds nothing for a client that is not the serving one: the session is tried", async () => {
    const serving = fakeServer(() => true);
    mountServing(serving, [imageElement()]);
    const other = fakeServer(() => true);

    await expect(
      finishOwedArtifactImageAfterReadOnly(owedImage(OWNER), other.client),
    ).resolves.toBe("committed");

    expect(callMethods(serving)).toEqual(["prepare", "commit"]);
    expect(other.calls).toEqual([]);
  });
});

describe("an owed image against the exit fence", () => {
  const FENCE_ID = "fence-owed-image";

  interface ExitReply {
    readonly heldFenceId: unknown;
    readonly snapshot: unknown;
  }

  /**
   * The preload's `appLifecycle`, faked at its edge, under the real
   * `QuitInterceptBridge`. `askExitSnapshot` is main's fenced, review-only
   * query; `replies` is what the window answered.
   */
  function exitBridge() {
    const handlers: { fresh: ((request: unknown) => void) | null } = {
      fresh: null,
    };
    const replies: ExitReply[] = [];
    const answered = Promise.withResolvers<void>();
    Reflect.set(window, "runnerHost", {
      appLifecycle: {
        setUnsyncedEditsSnapshot: () => Promise.resolve(),
        acknowledgeQuitRequest: () => Promise.resolve(),
        respondToQuitRequest: () => Promise.resolve(),
        onQuitRequested: () => ({ dispose: () => undefined }),
        onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
        onGetFreshUnsyncedSnapshot: (handler: (request: unknown) => void) => {
          handlers.fresh = handler;
          return { dispose: () => undefined };
        },
        onReleaseUnsyncedExitFence: () => ({ dispose: () => undefined }),
        respondFreshUnsyncedSnapshot: (reply: object) => {
          replies.push({
            heldFenceId: Reflect.get(reply, "heldFenceId"),
            snapshot: Reflect.get(reply, "snapshot"),
          });
          answered.resolve();
          return Promise.resolve();
        },
      },
    });
    render(createElement(QuitInterceptBridge));
    return {
      replies,
      answered: answered.promise,
      askExitSnapshot: (): void => {
        if (handlers.fresh === null)
          throw new Error("no fresh-query subscriber");
        handlers.fresh({
          requestId: "exit-1",
          fenceId: FENCE_ID,
          reviewOnly: true,
        });
      },
    };
  }

  afterEach(() => {
    releaseUnsyncedExitFence(FENCE_ID);
    cleanup();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("answers a fenced exit snapshot at once while the owner's Prepare is unanswered, with no unsynced work, and the owner then commits once the fence is released", async () => {
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<PrepareArtifactImageResponse>();
    const server = fakeServer(() => true);
    server.prepare = () => {
      preparing.resolve();
      return prepared.promise;
    };
    mountServing(server, [imageElement()]);
    const exit = exitBridge();
    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await preparing.promise;

    exit.askExitSnapshot();
    await exit.answered;

    expect(exit.replies).toEqual([{ heldFenceId: FENCE_ID, snapshot: [] }]);
    // The Prepare was never part of an admitted write: it goes on, and its
    // commit waits for the exit to let go.
    prepared.resolve(prepareAccepted());
    await advanceWithoutAnyEvent(60_000);
    expect(callMethods(server)).toEqual(["prepare"]);
    releaseUnsyncedExitFence(FENCE_ID);
    await expect(finished).resolves.toBe("committed");
    expect(callMethods(server)).toEqual(["prepare", "commit"]);
  }, 5_000);

  it("removes nothing from a body the task left while the exit held its removal back: the next server takes the next round, and only it removes and shows the message", async () => {
    const preparing = Promise.withResolvers<void>();
    const refusal = Promise.withResolvers<PrepareArtifactImageResponse>();
    const old = fakeServer(() => true);
    old.prepare = () => {
      preparing.resolve();
      return refusal.promise;
    };
    old.attachment = "missing";
    const first = mountServing(old, [imageElement()]);
    const exit = exitBridge();
    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await preparing.promise;
    exit.askExitSnapshot();
    await exit.answered;

    // The old server refuses the picture, and the removal waits on the exit.
    refusal.resolve(REFUSED_PREPARE);
    await vi.waitFor(() => expect(old.fetches).toBe(1));
    // The task moves to another server before the exit is cancelled.
    const next = fakeServer(() => true);
    next.prepare = () => REFUSED_PREPARE;
    const successor = sessionWithBody([imageElement()]);
    openedHandles.push(successor.handle);
    serve(successor.handle, next);
    replaceMountedEpicSession(first.handle, successor.handle);
    releaseUnsyncedExitFence(FENCE_ID);

    await expect(finished).resolves.toBe("refused");
    expect(srcsInBody(first.body)).toEqual([SRC]);
    expect(srcsInBody(successor.body)).toEqual([]);
    expect(callMethods(old)).toEqual(["prepare"]);
    expect(callMethods(next)).toEqual(["prepare"]);
    expectTodaysMessageOnce();
  }, 5_000);

  it("holds a fenced exit snapshot back while the owner's Finish is in flight, and answers once it lands", async () => {
    const committing = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<CommitArtifactImageResponse>();
    const server = fakeServer(() => true);
    server.commit = () => {
      committing.resolve();
      return answer.promise;
    };
    mountServing(server, [imageElement()]);
    const exit = exitBridge();
    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await committing.promise;

    exit.askExitSnapshot();
    await advanceWithoutAnyEvent(60_000);
    expect(exit.replies).toEqual([]);

    answer.resolve(artifactImageFinishResponseFixtures.commit.committed);
    await exit.answered;
    await expect(finished).resolves.toBe("committed");
    expect(exit.replies).toEqual([{ heldFenceId: FENCE_ID, snapshot: [] }]);
  }, 5_000);
});

describe("an owed image whose account is switched before its send", () => {
  const OTHER = "someone-else";

  function committedCount(server: FakeServer): number {
    return callMethods(server).filter((method) => method === "commit").length;
  }

  async function expectStillWaiting(finished: Promise<string>): Promise<void> {
    expect(await Promise.race([finished, Promise.resolve("waiting")])).toBe(
      "waiting",
    );
  }

  it("sends no Commit and no Abort as the other account, keeps the image with no message, and commits once the owner is back", async () => {
    vi.useFakeTimers();
    const server = fakeServer(() => true);
    const answer = server.prepare;
    let switched = false;
    server.prepare = () => {
      if (!switched) requestAs(server.client, OTHER);
      switched = true;
      return answer();
    };
    const { body } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(callMethods(server)).toEqual(["prepare"]);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    await expectStillWaiting(finished);

    requestAs(server.client, OWNER);
    await vi.advanceTimersByTimeAsync(300_000);

    await expect(finished).resolves.toBe("committed");
    expect(committedCount(server)).toBe(1);
    expect(callMethods(server)).not.toContain("abort");
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("sends no second Commit as the other account between retries, and commits once the owner is back", async () => {
    vi.useFakeTimers();
    const server = fakeServer(() => true);
    const firstCommit = Promise.withResolvers<void>();
    let commits = 0;
    server.commit = () => {
      commits += 1;
      if (commits > 1)
        return artifactImageFinishResponseFixtures.commit.committed;
      firstCommit.resolve();
      return artifactImageFinishResponseFixtures.commit.notYetConverged;
    };
    const { body } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await firstCommit.promise;
    requestAs(server.client, OTHER);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(committedCount(server)).toBe(1);
    expect(callMethods(server)).not.toContain("abort");
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    await expectStillWaiting(finished);

    requestAs(server.client, OWNER);
    await vi.advanceTimersByTimeAsync(300_000);

    await expect(finished).resolves.toBe("committed");
    expect(committedCount(server)).toBe(2);
    expect(callMethods(server)).not.toContain("abort");
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("sends no Prepare as the other account, keeps the image with no message, and prepares and commits once the owner is back", async () => {
    vi.useFakeTimers();
    const server = fakeServerAs(() => true, OTHER);
    const { body } = mountServing(server, [imageElement()]);

    const finished = finishOwedArtifactImage(owedImage(OWNER));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(server.calls).toEqual([]);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    await expectStillWaiting(finished);

    requestAs(server.client, OWNER);
    await vi.advanceTimersByTimeAsync(300_000);

    await expect(finished).resolves.toBe("committed");
    expect(callMethods(server)).toEqual(["prepare", "commit"]);
    expect(srcsInBody(body)).toEqual([SRC]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });
});
