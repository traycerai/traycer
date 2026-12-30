/**
 * A computer that records every comment write reaching it, behind the real
 * `HostClient` with the production scheduling policy.
 */
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type {
  CommentThreadWire,
  CreateCommentThreadResponse,
  EditCommentResponse,
  ReplyToCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createDeferred, type Deferred } from "./comment-submit-test-support";

export interface SentWrite {
  readonly method: string;
  readonly params: unknown;
}

export interface CommentHost {
  readonly client: HostClient<HostRpcRegistry>;
  readonly sent: SentWrite[];
  /** What it answers when asked for an artifact's threads. */
  threads: CommentThreadWire[];
  /** While set, replies stay unanswered; answer them through `replies`. */
  holdReplies: boolean;
  readonly replyKeys: readonly (string | null)[];
  readonly replies: Deferred<ReplyToCommentThreadResponse>[];
  holdCommentEdits: boolean;
  readonly commentEdits: Deferred<EditCommentResponse>[];
  holdCreates: boolean;
  readonly creates: Deferred<CreateCommentThreadResponse>[];
  /** While set, element edits stay unanswered; answer them through `edits`. */
  holdEdits: boolean;
  readonly edits: Deferred<EpicEditArtboardResponse>[];
}

export function writtenElementId(): EpicEditArtboardResponse {
  return {
    ok: true,
    tid: "written-id",
    sha256After: "b".repeat(64),
    splices: [],
  };
}

export function createCommentHost(): CommentHost {
  const sent: SentWrite[] = [];
  const replies: Deferred<ReplyToCommentThreadResponse>[] = [];
  const commentEdits: Deferred<EditCommentResponse>[] = [];
  const creates: Deferred<CreateCommentThreadResponse>[] = [];
  const edits: Deferred<EpicEditArtboardResponse>[] = [];
  const record = (method: string, params: unknown): { ok: true } => {
    sent.push({ method, params });
    return { ok: true };
  };
  let requests = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `comment-${String((requests += 1))}`,
    handlers: {
      "epic.replyToCommentThread": (request) => {
        const ok = record("reply", request);
        if (!host.holdReplies) return ok;
        const answer = createDeferred<ReplyToCommentThreadResponse>();
        replies.push(answer);
        return answer.promise;
      },
      "epic.editComment": (request) => {
        const ok = record("edit", request);
        if (!host.holdCommentEdits) return ok;
        const answer = createDeferred<EditCommentResponse>();
        commentEdits.push(answer);
        return answer.promise;
      },
      "epic.setCommentThreadResolved": (request) => record("resolve", request),
      "epic.deleteComment": (request) => record("deleteComment", request),
      "epic.deleteCommentThread": (request) => record("deleteThread", request),
      "epic.createCommentThread": (request) => {
        record("create", request);
        if (host.holdCreates) {
          const answer = createDeferred<CreateCommentThreadResponse>();
          creates.push(answer);
          return answer.promise;
        }
        return {
          threadId: request.ids?.threadId ?? "thread-new",
          commentId: request.ids?.commentId ?? "comment-new",
        };
      },
      "epic.editArtboard": (request) => {
        record("editArtboard", request);
        if (!host.holdEdits) return writtenElementId();
        const answer = createDeferred<EpicEditArtboardResponse>();
        edits.push(answer);
        return answer.promise;
      },
      "epic.listCommentThreads": () => ({ threads: host.threads }),
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  const client = spine.createRequester(mockLocalHostEntry);
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const host: CommentHost = {
    client,
    sent,
    threads: [],
    replies,
    holdReplies: false,
    get replyKeys() {
      return messenger.calls
        .filter(({ method }) => method === "epic.replyToCommentThread")
        .map(({ idempotencyKey }) => idempotencyKey);
    },
    edits,
    holdCommentEdits: false,
    commentEdits,
    holdCreates: false,
    creates,
    holdEdits: false,
  };
  return host;
}
