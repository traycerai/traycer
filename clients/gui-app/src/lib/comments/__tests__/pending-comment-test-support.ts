// A task session on a computer that saves comments under the app's ids: the
// real registry, store and `HostClient`, with only the computer's answers faked.
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  HostTransportFailureError,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  EpicEditArtboardRequest,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
  ListCommentThreadsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  HostMethodVersionUnsatisfiedError,
  markTargetAnswer,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { vi } from "vitest";
import type { HostRpcRegistry } from "@/lib/host";
import {
  getOpenEpicRegistry,
  handleHostClients,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { savePendingComment } from "@/lib/comments/pending-comment-sender";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
  readPendingComment,
  usePendingCommentStore,
  type PendingComment,
} from "@/stores/comments/pending-comment-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

export const EPIC_ID = "epic-pending";
export const ARTIFACT_ID = "canvas-pending";
export const HOST_ID = mockLocalHostEntry.hostId;
export const CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Needs attention" }] },
  ],
};

export function pendingDraft(
  overrides: Partial<AnchoredCommentDraft>,
): AnchoredCommentDraft {
  return {
    draftId: "draft-1",
    tileId: "tile-1",
    artifactId: ARTIFACT_ID,
    artifactType: "canvas",
    anchor: {
      kind: "element",
      artboard: "index.html",
      elementId: "el-1",
      label: "p",
    },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: null,
    retargeted: false,
    ...overrides,
  };
}

/** Presses Comment on a draft the app saves under its own ids. */
export async function pressComment(
  overrides: Partial<AnchoredCommentDraft>,
): Promise<PendingComment> {
  const saved = await savePendingComment(
    EPIC_ID,
    pendingDraft(overrides),
    CONTENT,
    null,
  );
  const pending =
    saved === null || saved === "page-changed"
      ? null
      : readPendingComment(EPIC_ID, saved.threadId);
  if (pending === null) throw new Error("the comment was not taken");
  return pending;
}

export function recordCommentVersion(minor: number): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.createCommentThread": { major: 1, minor },
  });
}

/** A create the computer received, and when. */
export interface SentCreate {
  readonly request: CreateCommentThreadRequest;
  readonly key: string | null;
  readonly requiredMinor: number | null;
  readonly at: number;
}

export type CreateAnswer = (
  request: CreateCommentThreadRequest,
) => CreateCommentThreadResponse | Promise<CreateCommentThreadResponse>;

export function answerSaved(
  request: CreateCommentThreadRequest,
): CreateCommentThreadResponse {
  return {
    threadId: request.ids?.threadId ?? "",
    commentId: request.ids?.commentId ?? "",
  };
}

const answerNever: CreateAnswer = () => new Promise(() => undefined);

/** The connection drops after the request was sent. */
export function lostAnswer(): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "The connection dropped after the request was sent.",
    requestId: "lost",
    method: "epic.createCommentThread",
    fatalDetails: null,
  });
}

export const answerLost: CreateAnswer = () => {
  throw lostAnswer();
};

/** The computer's own error answer. */
export function answerError(code: RpcErrorCode): CreateAnswer {
  return () => {
    const error = new HostRpcError({
      code,
      message: "transport text that is never shown",
      requestId: "answered",
      method: "epic.createCommentThread",
      fatalDetails: null,
    });
    markTargetAnswer(error);
    throw error;
  };
}

export interface CommentSession {
  readonly client: HostClient<HostRpcRegistry>;
  readonly sends: SentCreate[];
  /** The element edits the computer received. */
  readonly edits: EpicEditArtboardRequest[];
  /** How the computer answers an element edit from now on. */
  editAnswer: (
    request: EpicEditArtboardRequest,
  ) => EpicEditArtboardResponse | Promise<EpicEditArtboardResponse>;
  /** How the computer answers from now on. */
  answer: CreateAnswer;
  /** The minor version a send's own handshake finds. */
  handshakeMinor: number;
  /** What the computer's thread list holds from now on. */
  list: () => ListCommentThreadsResponse | Promise<ListCommentThreadsResponse>;
}

/** Installs fake timers, a signed-in person and the task's session. */
export function openCommentSession(): CommentSession {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "performance",
    ],
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  recordCommentVersion(4);
  const sends: SentCreate[] = [];
  const edits: EpicEditArtboardRequest[] = [];
  let requiredMinor: number | null = null;
  let key: string | null = null;
  const mock = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pending",
    handlers: {
      "epic.createCommentThread": (request) => {
        sends.push({ request, key, requiredMinor, at: Date.now() });
        return session.answer(request);
      },
      "epic.listCommentThreads": () => session.list(),
      "epic.editArtboard": (request) => {
        edits.push(request);
        return session.editAnswer(request);
      },
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
    },
  });
  // The mock has no handshake, so the version floor a send carries is checked
  // here, as the real transport does before writing the request.
  const messenger: IHostMessenger<HostRpcRegistry> = {
    request: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
      const required = options.requiredHostMethodVersion;
      if (
        required !== null &&
        session.handshakeMinor < required.version.minor
      ) {
        recordCommentVersion(session.handshakeMinor);
        return Promise.reject(
          new HostMethodVersionUnsatisfiedError({
            requirement: required,
            negotiated: { major: 1, minor: session.handshakeMinor },
            requestId: "handshake",
            method,
            hostId: HOST_ID,
          }),
        );
      }
      requiredMinor = required?.version.minor ?? null;
      key = options.idempotencyKey;
      return mock.request(method, params, options);
    },
    requestWithResponseTimeout: (method, params, timeoutMs, options) =>
      mock.requestWithResponseTimeout(method, params, timeoutMs, options),
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  const client = spine.createRequester(mockLocalHostEntry);
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const session: CommentSession = {
    client,
    sends,
    edits,
    editAnswer: () => ({
      ok: false,
      reason: "stale",
      detail: "The artboard changed. Select the element again and retry.",
    }),
    answer: answerNever,
    handshakeMinor: 4,
    list: () => ({ threads: [] }),
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "viewer",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  getOpenEpicRegistry().acquireMounted(EPIC_ID, () => handle);
  handleHostIds.set(handle, HOST_ID);
  handleHostClients.set(handle, client);
  handle.store.setState({ hostTransportStatus: "open" });
  return session;
}

/** Ends every pending comment and the session. */
export function closeCommentSession(): void {
  usePendingCommentStore.getState().clear();
  getOpenEpicRegistry().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
}
