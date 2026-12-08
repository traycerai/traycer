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
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import type { ArtifactBodyResidentLease } from "@/stores/epics/open-epic/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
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
const HASH = "b".repeat(64);
const TODAYS_MESSAGE = "Couldn't add the image to this artifact.";
const methods = ["epic.prepareArtifactImage", "epic.finishArtifactImage"];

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
  commit: () => CommitArtifactImageResponse;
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
  };
  return server;
}

function imageElement(pasteId: string | null): Y.XmlElement {
  const image = new Y.XmlElement("image");
  image.setAttribute("src", SRC);
  image.setAttribute("alt", "shot.png");
  image.setAttribute("attachmentHash", HASH);
  image.setAttribute("mediaType", "image/png");
  if (pasteId !== null) image.setAttribute("pasteId", pasteId);
  return image;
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
  };
}

/**
 * A real session of the task, with the artifact's body served from a document
 * of the test's own. Not yet in the registry and not yet serving: the owner
 * waits for the task to be served, which `serve` makes true.
 */
function sessionWithBody(initialBody: ReadonlyArray<Y.XmlElement>) {
  const handle: OpenedStoreForTest = openLoadedEpicSession(EPIC_ID);
  const body = new Y.Doc().getXmlFragment("artifact-body");
  body.insert(0, [...initialBody]);
  const state = handle.store.getState;
  const release = vi.fn<() => void>();
  vi.spyOn(handle.store, "getState").mockImplementation(() => ({
    ...state(),
    acquireResidentArtifactBodyLease: (): ArtifactBodyResidentLease => ({
      release,
      resident: Promise.resolve(),
    }),
    getArtifactFragment: () => body,
    getArtifactBodyAvailability: () => "ready",
  }));
  return { handle, body, release };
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
function serve(handle: OpenedStoreForTest, server: FakeServer): void {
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

    const finished = finishOwedArtifactImage(owedImage("paste-1"));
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

    await expect(finishOwedArtifactImage(owedImage("paste-1"))).resolves.toBe(
      "refused",
    );

    expect(pasteIdsInBody(body)).toEqual([null]);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).toHaveBeenCalledWith(
      TODAYS_MESSAGE,
      expect.anything(),
      expect.anything(),
    );
  });

  it("settles as removed, and prepares nothing, when the person deleted the node", async () => {
    const server = fakeServer(() => true);
    const { handle } = sessionWithBody([imageElement(null)]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(finishOwedArtifactImage(owedImage("paste-1"))).resolves.toBe(
      "removed",
    );

    expect(server.calls).toEqual([]);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("refuses, removes the node and shows today's message when the server twice no longer holds the operation with no move between", async () => {
    const server = fakeServer(() => true);
    server.commit = () =>
      artifactImageFinishResponseFixtures.commit.unknownOperation;
    const { handle, body } = sessionWithBody([imageElement("paste-1")]);
    openedHandles.push(handle);
    mountEpicSession(handle);
    serve(handle, server);

    await expect(finishOwedArtifactImage(owedImage("paste-1"))).resolves.toBe(
      "refused",
    );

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

    await finishOwedArtifactImage(owedImage("paste-1"));
    stop();

    expect(seen).toEqual(["owed:paste-1", "settled:paste-1:committed"]);
  });
});
