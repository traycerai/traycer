import type { SaveThreadChange } from "@/lib/comments/pending-thread-changes";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  call,
  type HostMethod,
  type Params,
  type Remote,
} from "../../../live/directory/rpc";
import { toast } from "../../parts";

export interface ThreadPlace {
  readonly epicId: string;
  readonly artifactType: CommentArtifactKind;
  readonly artifactId: string;
  readonly threadId: string;
}

const UNKNOWN = "Your computer didn’t answer. Check whether it was saved.";

const REFUSED: Readonly<Record<string, string>> = {
  FORBIDDEN: "You can’t comment on this task.",
  E_EPIC_READ_ONLY: "You can’t comment on this task.",
  E_COMMENT_ARTIFACT_FULL: "This artifact has no room for more comments.",
  E_COMMENT_QUOTE_TOO_LONG: "The selected text is too long. Select less text.",
  E_COMMENT_BOARD_STALE:
    "The page changed. Select the element again. Your text is kept.",
  E_COMMENT_BOARD_UNAVAILABLE: "Connect a computer to save this comment.",
};

export class CommentFailure extends Error {}

async function write<M extends HostMethod>(
  remote: Remote,
  method: M,
  params: Params<M>,
  failed: string,
) {
  try {
    return await call(remote, method, params, null);
  } catch (cause) {
    const error = toHostRpcError(cause, method);
    const message =
      REFUSED[error.code] ??
      (hostWriteFailureOutcome(error, remote.hostId) === "unknown"
        ? UNKNOWN
        : failed);
    throw new CommentFailure(message, { cause });
  }
}

/** The ids make a repeated send of the same comment write nothing twice. */
export function createThread(
  remote: Remote,
  request: CreateCommentThreadRequest,
): Promise<CreateCommentThreadResponse> {
  return write(
    remote,
    "epic.createCommentThread",
    request,
    "The comment could not be saved. Try again.",
  );
}

async function told<T>(saving: Promise<T>): Promise<T> {
  try {
    return await saving;
  } catch (error) {
    if (error instanceof CommentFailure)
      toast({ message: error.message, tone: "error" });
    throw error;
  }
}

/** How the shared pending changes reach the computer. */
export function changeSaver(remote: Remote): SaveThreadChange {
  return (change) => {
    switch (change.kind) {
      case "reply":
        return told(
          write(
            remote,
            "epic.replyToCommentThread",
            change.variables,
            "Couldn’t post reply.",
          ),
        );
      case "edit":
        return told(
          write(
            remote,
            "epic.editComment",
            change.variables,
            "Couldn’t update comment.",
          ),
        );
      case "resolve":
        return told(
          write(
            remote,
            "epic.setCommentThreadResolved",
            change.variables,
            "Couldn’t update thread.",
          ),
        );
    }
  };
}

/** Older computers can only keep a comment on words of a document. */
export function canCommentOnElements(remote: Remote): boolean {
  const served = remote.unaryVersion("epic.createCommentThread");
  return served?.major === 1 && served.minor >= 2;
}

export function deleteComment(
  remote: Remote,
  place: ThreadPlace,
  commentId: string,
): Promise<unknown> {
  return write(
    remote,
    "epic.deleteComment",
    { ...place, commentId },
    "Couldn’t delete comment.",
  );
}

export function deleteThread(
  remote: Remote,
  place: ThreadPlace,
): Promise<unknown> {
  return write(
    remote,
    "epic.deleteCommentThread",
    { ...place },
    "Couldn’t delete thread.",
  );
}
