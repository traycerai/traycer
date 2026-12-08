import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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
  openLoadedEpicSession,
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
import type { ArtifactBodyResidentLease } from "@/stores/epics/open-epic/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { EpicArtifactRoomAvailability } from "@/stores/epics/open-epic/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  anchorArtifactImage,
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
const HASH = "b".repeat(64);
const TODAYS_MESSAGE = "Couldn't add the image to this artifact.";
const methods = [
  "epic.prepareArtifactImage",
  "epic.finishArtifactImage",
  "epic.fetchArtifactAttachment",
];

interface ServerCall {
  readonly method: "prepare" | "commit" | "abort";
  /** Whether a session was serving the task when the call arrived. */
  readonly servingWhenCalled: boolean;
  readonly operationId: string | null;
  readonly idempotencyKey: string | null;
}

interface FakeServer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly calls: ServerCall[];
  /** What this server answers a Prepare with. */
  prepare: () => PrepareArtifactImageResponse;
  /** What this server answers a commit with. */
  commit: () =>
    | CommitArtifactImageResponse
    | Promise<CommitArtifactImageResponse>;
  /** Whether the server holds the attachment when asked for it. */
  attachmentExists: boolean;
}

function fakeServer(isServing: () => boolean): FakeServer {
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
          idempotencyKey: null,
        });
        return server.prepare();
      },
      "epic.fetchArtifactAttachment": () =>
        server.attachmentExists
          ? { ok: true, bytesBase64: "AQID", mediaType: "image/png" }
          : { ok: false, reason: "missing" },
      "epic.finishArtifactImage": (request: FinishArtifactImageRequest) => {
        calls.push({
          method: request.commit ? "commit" : "abort",
          servingWhenCalled: isServing(),
          operationId: request.operationId,
          idempotencyKey: null,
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
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  const client = spine.createRequester(mockLocalHostEntry);
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
  );
  const server: FakeServer = {
    client,
    calls,
    prepare: () => ({
      ok: true,
      operationId: "op-1",
      attachmentHash: HASH,
      mediaType: "image/png",
      src: SRC,
    }),
    commit: () => artifactImageFinishResponseFixtures.commit.committed,
    attachmentExists: false,
  };
  return server;
}

function imageElement(pasteId: string | null): Y.XmlElement {
  return imageElementAt(SRC, pasteId);
}

function imageElementAt(src: string, pasteId: string | null): Y.XmlElement {
  const image = new Y.XmlElement("image");
  image.setAttribute("src", src);
  image.setAttribute("alt", "shot.png");
  image.setAttribute("attachmentHash", HASH);
  image.setAttribute("mediaType", "image/png");
  if (pasteId !== null) image.setAttribute("pasteId", pasteId);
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

function pasteIdsInBody(body: Y.XmlFragment): (string | null)[] {
  return body
    .toArray()
    .filter(
      (node): node is Y.XmlElement =>
        node instanceof Y.XmlElement && node.nodeName === "image",
    )
    .map((image) => {
      const pasteId: unknown = image.getAttribute("pasteId");
      return typeof pasteId === "string" ? pasteId : null;
    });
}

function owedImage(pasteId: string): OwedArtifactImage {
  return {
    epicId: EPIC_ID,
    artifactId: ARTIFACT_ID,
    userId: null,
    pasteId,
    bytes: new Uint8Array([1, 2, 3]),
    src: SRC,
    alt: "shot.png",
    attachmentHash: HASH,
    mediaType: "image/png",
    anchor: null,
  };
}

/**
 * A real session of the task, with the artifact's body served from a document
 * of the test's own. Not yet in the registry and not yet serving: the owner
 * waits for the task to be served, which `serve` makes true.
 */
function sessionWithBody(initialBody: ReadonlyArray<Y.XmlElement>) {
  return serveBodyOn(openLoadedEpicSession(EPIC_ID), initialBody);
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

const openedHandles: OpenedStoreForTest[] = [];

beforeEach(() => {
  reportableErrorToast.mockReset();
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, methods);
});

afterEach(() => {
  vi.restoreAllMocks();
  __getOpenEpicRegistryForTests().disposeAll();
  openedHandles.splice(0).forEach((handle) => handle.dispose());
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

describe("finishOwedArtifactImage", () => {
  it("waits while nothing serves the task, then commits on the session that serves it and leaves an ordinary image", async () => {
    let serving = false;
    const server = fakeServer(() => serving);
    const { handle, body } = sessionWithBody([imageElement("paste-1")]);
    openedHandles.push(handle);
    mountEpicSession(handle);

    const finished = finishOwedArtifactImage(owedImage("paste-1"), true);
    serving = true;
    serve(handle, server);

    await expect(finished).resolves.toBe("committed");
    expect(server.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
    expect(server.calls.every((call) => call.servingWhenCalled)).toBe(true);
    expect(pasteIdsInBody(body)).toEqual([null]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("removes only the node it owes when the server refuses, beside the same image committed earlier, and shows today's message once", async () => {
    const server = fakeServer(() => true);
    server.prepare = () => ({
      ok: false,
      state: "invalid-image",
      message: "The image could not be read.",
    });
    const { handle, body } = sessionWithBody([
      imageElement("paste-1"),
      imageElement(null),
    ]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), true),
    ).resolves.toBe("refused");

    expect(pasteIdsInBody(body)).toEqual([null]);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).toHaveBeenCalledWith(
      TODAYS_MESSAGE,
      expect.anything(),
      expect.anything(),
    );
  });

  it.each([
    ["is absent from the server", false, ["images/unrelated.png"]],
    ["exists on the server", true, ["images/unrelated.png", SRC]],
  ] as const)(
    "a refused commit whose pasteId a writer dropped, with the attachment %s, leaves the right images",
    async (_state, attachmentExists, expectedSrcs) => {
      const server = fakeServer(() => true);
      server.attachmentExists = attachmentExists;
      server.prepare = () => ({
        ok: false,
        state: "invalid-image",
        message: "The image could not be read.",
      });
      const { handle, body } = sessionWithBody([
        imageElementAt("images/unrelated.png", null),
        imageElement(null),
      ]);
      openedHandles.push(handle);
      mountEpicSession(handle);
      serve(handle, server);

      await expect(
        finishOwedArtifactImage(owedImage("paste-1"), true),
      ).resolves.toBe("refused");

      expect(srcsInBody(body)).toEqual(expectedSrcs);
      expect(reportableErrorToast).toHaveBeenCalledTimes(1);
      expect(reportableErrorToast).toHaveBeenCalledWith(
        TODAYS_MESSAGE,
        expect.anything(),
        expect.anything(),
      );
    },
  );

  it("a refused image whose pasteId was dropped leaves a later committed copy of the same picture in place", async () => {
    const server = fakeServer(() => true);
    server.attachmentExists = true;
    server.prepare = () => ({
      ok: false,
      state: "invalid-image",
      message: "The image could not be read.",
    });
    const { handle, body } = sessionWithBody([
      imageElement(null),
      imageElement(null),
    ]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), true),
    ).resolves.toBe("refused");

    expect(srcsInBody(body)).toEqual([SRC, SRC]);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  it("a refused image whose pasteId was dropped leaves a later pending copy alone, and that copy still commits", async () => {
    const server = fakeServer(() => true);
    server.attachmentExists = false;
    let prepares = 0;
    const committable = server.prepare;
    server.prepare = () => {
      prepares += 1;
      return prepares === 1
        ? {
            ok: false,
            state: "invalid-image",
            message: "The image could not be read.",
          }
        : committable();
    };
    const { handle, body } = sessionWithBody([
      imageElement(null),
      imageElement("p2"),
    ]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), true),
    ).resolves.toBe("refused");
    expect(pasteIdsInBody(body)).toEqual(["p2"]);

    await expect(finishOwedArtifactImage(owedImage("p2"), true)).resolves.toBe(
      "committed",
    );
    expect(pasteIdsInBody(body)).toEqual([null]);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  it("a refused image whose pasteId was dropped removes the copy nearest where it was inserted", async () => {
    const server = fakeServer(() => true);
    server.attachmentExists = false;
    server.prepare = () => ({
      ok: false,
      state: "invalid-image",
      message: "The image could not be read.",
    });
    const owed = imageElement("paste-1");
    const later = imageElement(null);
    later.setAttribute("alt", "later.png");
    const { handle, body } = sessionWithBody([owed, later]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);
    const anchor = anchorArtifactImage(body, owed);
    owed.removeAttribute("pasteId");

    await expect(
      finishOwedArtifactImage({ ...owedImage("paste-1"), anchor }, true),
    ).resolves.toBe("refused");

    expect(
      body
        .toArray()
        .map((node) =>
          node instanceof Y.XmlElement ? node.getAttribute("alt") : null,
        ),
    ).toEqual(["later.png"]);
  });

  it("settles as removed, and prepares nothing, when no image with its src is left in the body", async () => {
    const server = fakeServer(() => true);
    const { handle } = sessionWithBody([]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), true),
    ).resolves.toBe("removed");

    expect(server.calls).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("a writer drops pasteId from the pending image; the owner still commits the bytes", async () => {
    const server = fakeServer(() => true);
    const { handle, body } = sessionWithBody([imageElement(null)]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), true),
    ).resolves.toBe("committed");

    expect(server.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
    expect(pasteIdsInBody(body)).toEqual([null]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("while the artifact is read-only the owner holds no body lease, and takes one and commits once it is writable", async () => {
    const server = fakeServer(() => true);
    const { handle, readOnlyAtAcquire } = sessionWithBody([
      imageElement("paste-1"),
    ]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);
    setReadOnly(handle, true);

    const finished = finishOwedArtifactImage(owedImage("paste-1"), true);
    // A turn of the event loop runs everything the owner can do while the
    // artifact is read-only: a lease taken now is taken against the mark.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(readOnlyAtAcquire).toEqual([]);
    expect(server.calls).toEqual([]);
    setReadOnly(handle, false);

    await expect(finished).resolves.toBe("committed");
    expect(readOnlyAtAcquire.length).toBeGreaterThan(0);
    expect(readOnlyAtAcquire.every((readOnly) => !readOnly)).toBe(true);
    expect(server.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
  });

  it("a hold taken while writable is given back when the body turns read-only", async () => {
    const server = fakeServer(() => true);
    const { handle, release, readOnlyAtAcquire, control } = sessionWithBody([
      imageElement("paste-1"),
    ]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);
    // The body is not ready yet, so the hold waits on it.
    control.availability = "unavailable";
    const released = Promise.withResolvers<void>();
    release.mockImplementation(() => released.resolve());

    const finished = finishOwedArtifactImage(owedImage("paste-1"), true);
    await vi.waitFor(() => expect(readOnlyAtAcquire).toEqual([false]));
    expect(release).not.toHaveBeenCalled();
    setReadOnly(handle, true);
    await released.promise;

    expect(server.calls).toEqual([]);
    release.mockReset();
    control.availability = "ready";
    setReadOnly(handle, false);

    await expect(finished).resolves.toBe("committed");
    expect(readOnlyAtAcquire).toEqual([false, false]);
    expect(server.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
  });

  it("a second move starts during the owner's Finish; the successor ends with the bytes committed and no pasteId", async () => {
    const commitStarted = Promise.withResolvers<void>();
    const firstCommit = Promise.withResolvers<CommitArtifactImageResponse>();
    const first = fakeServer(() => true);
    first.commit = () => {
      commitStarted.resolve();
      return firstCommit.promise;
    };
    const second = fakeServer(() => true);
    const outgoing = sessionWithBody([imageElement("paste-1")]);
    const successor = sessionWithBody([imageElement("paste-1")]);
    openedHandles.push(outgoing.handle, successor.handle);
    mountEpicSession(outgoing.handle);
    serve(outgoing.handle, first);
    serve(successor.handle, second);

    const finished = finishOwedArtifactImage(owedImage("paste-1"), true);
    await commitStarted.promise;
    replaceMountedEpicSession(outgoing.handle, successor.handle);
    firstCommit.resolve(artifactImageFinishResponseFixtures.commit.committed);

    await expect(finished).resolves.toBe("committed");
    expect(second.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
    expect(pasteIdsInBody(successor.body)).toEqual([null]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("a hand-over with retryLost false rolls back after one more unknown-operation, the second answer in all", async () => {
    const server = fakeServer(() => true);
    server.commit = () =>
      artifactImageFinishResponseFixtures.commit.unknownOperation;
    const { handle, body } = sessionWithBody([imageElement("paste-1")]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), false),
    ).resolves.toBe("refused");

    expect(server.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
    expect(pasteIdsInBody(body)).toEqual([]);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).toHaveBeenCalledWith(
      TODAYS_MESSAGE,
      expect.anything(),
      expect.anything(),
    );
  });

  it("refuses, removes the node and shows today's message when the server twice no longer holds the operation with no move between", async () => {
    const server = fakeServer(() => true);
    server.commit = () =>
      artifactImageFinishResponseFixtures.commit.unknownOperation;
    const { handle, body } = sessionWithBody([imageElement("paste-1")]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(
      finishOwedArtifactImage(owedImage("paste-1"), true),
    ).resolves.toBe("refused");

    expect(
      server.calls.filter((call) => call.method === "prepare"),
    ).toHaveLength(2);
    expect(pasteIdsInBody(body)).toEqual([]);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).toHaveBeenCalledWith(
      TODAYS_MESSAGE,
      expect.anything(),
      expect.anything(),
    );
  });

  it("reports the hand-over and then the outcome to an observer", async () => {
    const server = fakeServer(() => true);
    const { handle } = sessionWithBody([imageElement("paste-1")]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);
    const seen: string[] = [];
    const stop = observeOwedArtifactImages({
      owed: (image) => seen.push(`owed:${image.pasteId}`),
      settled: (image, outcome: OwedArtifactImageOutcome) =>
        seen.push(`settled:${image.pasteId}:${outcome}`),
    });

    await finishOwedArtifactImage(owedImage("paste-1"), true);
    stop();

    expect(seen).toEqual(["owed:paste-1", "settled:paste-1:committed"]);
  });
});

describe("an image owed after the surface that held its session is evicted", () => {
  afterEach(() => {
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("is committed on the session the controller keeps warm, and stays", async () => {
    resetFakeDurableStreamTransports();
    const server = fakeServer(() => true);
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
    const { body } = serveBodyOn(handle, [imageElement("paste-1")]);
    serve(handle, server);
    // The tab strip evicts the surface: the session is warm, with no demand.
    setEpicSurfaceVisibility(EPIC_ID, "tab-owed-image", false);
    detach();
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(handle);

    await expect(
      finishOwedArtifactImage(
        { ...owedImage("paste-1"), userId: "alice" },
        true,
      ),
    ).resolves.toBe("committed");

    expect(server.calls.map((call) => call.method)).toEqual([
      "prepare",
      "commit",
    ]);
    expect(pasteIdsInBody(body)).toEqual([null]);
  });
});
