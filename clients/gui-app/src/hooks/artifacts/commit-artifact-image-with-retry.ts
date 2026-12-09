import type { CommitArtifactImageResponse } from "@traycer/protocol/host/epic/unary-schemas";

const FINISH_RETRY_DELAYS_MS = [25, 50, 100, 200, 400, 800] as const;

/** The server holds no prepared image under this operation id. */
export class ArtifactImageOperationUnknownError extends Error {
  constructor() {
    super("The artifact image operation is no longer available.");
    this.name = "ArtifactImageOperationUnknownError";
  }
}

/**
 * The server kept answering that the body has not yet converged with the
 * image's node: it cannot take the commit now, which says nothing about the
 * picture.
 */
export class ArtifactImageNotConvergedError extends Error {
  constructor() {
    super("The artifact image could not be committed yet.");
    this.name = "ArtifactImageNotConvergedError";
  }
}

/** Sends one operation's Commit, numbering each attempt, until it lands. */
export async function commitArtifactImageWithRetry(
  commit: (attempt: number) => Promise<CommitArtifactImageResponse>,
): Promise<void> {
  for (
    let attempt = 0;
    attempt <= FINISH_RETRY_DELAYS_MS.length;
    attempt += 1
  ) {
    const response = await commit(attempt);
    if ("committed" in response) return;
    if (response.status === "unknown-operation") {
      throw new ArtifactImageOperationUnknownError();
    }
    if (attempt < FINISH_RETRY_DELAYS_MS.length) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, FINISH_RETRY_DELAYS_MS[attempt]),
      );
    }
  }
  throw new ArtifactImageNotConvergedError();
}
