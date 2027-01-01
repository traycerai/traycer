import { readGitHubCliToken } from "./github-cli";
import { AuthenticationRequiredError, trimSecret } from "./redact";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  STAGING_RELEASE_TOKEN_ENV,
  type CredentialLease,
} from "./types";

export class GitHubReleaseCredentialResolver {
  private lease: CredentialLease | null = null;
  private inFlight: Promise<CredentialLease> | null = null;
  // Bumped by every discard, so a resolution that started before one can tell
  // that its answer is already stale.
  private generation = 0;

  discardLease(): void {
    this.lease = null;
    // Invalidate pending reads too. A `gh auth token` read that finishes
    // after a 401 could otherwise repopulate the cache with the rejected
    // token, which later requests would reuse until the next discard.
    this.generation += 1;
    this.inFlight = null;
  }

  async resolveOrThrow(): Promise<CredentialLease> {
    if (this.lease !== null) return this.lease;
    // One resolution at a time: concurrent callers join it rather than racing
    // to be the one that assigns.
    if (this.inFlight !== null) return this.inFlight;
    const pending = this.resolveFresh(this.generation);
    this.inFlight = pending;
    try {
      return await pending;
    } finally {
      if (this.inFlight === pending) this.inFlight = null;
    }
  }

  private async resolveFresh(generation: number): Promise<CredentialLease> {
    const environmentToken = trimSecret(
      process.env[STAGING_RELEASE_TOKEN_ENV] ?? "",
    );
    if (environmentToken.length > 0) {
      return this.adopt(
        { source: "environment", token: environmentToken },
        generation,
      );
    }
    const cliToken = await readGitHubCliToken(process.env);
    if (cliToken !== null) {
      return this.adopt({ source: "github-cli", token: cliToken }, generation);
    }
    throw new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
  }

  private adopt(lease: CredentialLease, generation: number): CredentialLease {
    // A late lease may still be valid for its caller, but a discard during
    // the read prevents caching it for future callers.
    if (generation === this.generation) this.lease = lease;
    return lease;
  }
}
