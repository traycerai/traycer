import {
  toRetainedStepUpVerifyResult,
  type RetainedStepUpVerifyFetchResult,
  type StepUpChallengeFetchResult,
  type StepUpVerifyFetchResult,
} from "./devices-sessions-fetcher";
import { readAccessTokenUserId } from "./jwt-exp";
import { isSameEmail } from "./same-email";

const EXPIRY_SKEW_MS = 5_000;

/**
 * What a person confirms: that they may sign sessions out, or change their
 * email to this one address.
 */
export type StepUpPurpose =
  | { readonly kind: "session-sign-out" }
  | { readonly kind: "email-change"; readonly email: string };

/** The credential a confirm gave, whose it is and what it was confirmed for. */
interface HeldStepUpCredential {
  readonly accessToken: string;
  readonly expiresAtMs: number;
  readonly userId: string;
  readonly purpose: StepUpPurpose;
}

/** The newest confirm whose code was asked for and not yet accepted. */
interface StartedStepUp {
  readonly userId: string;
  readonly purpose: StepUpPurpose;
  /** The window that asked; `null` in a shell with one page. */
  readonly windowId: number | null;
}

function isSamePurpose(a: StepUpPurpose, b: StepUpPurpose): boolean {
  if (a.kind === "email-change" && b.kind === "email-change") {
    return isSameEmail(a.email, b.email);
  }
  return a.kind === b.kind;
}

/**
 * A shell's confirm credential, from the request for the code to its last use.
 * It acts as the person who confirmed, so it is spent only for that person and
 * on what the confirm was started for. A page never sees it, and can't change
 * either of the two later.
 */
export class StepUpHolder {
  private started: StartedStepUp | null = null;
  private held: HeldStepUpCredential | null = null;

  /** `signedInUserId` is the shell's own answer, never a page's. */
  constructor(private readonly signedInUserId: () => string | null) {}

  /** Starts a confirm in place of any other. `request` asks for its code. */
  start(
    purpose: StepUpPurpose,
    windowId: number | null,
    request: () => Promise<StepUpChallengeFetchResult>,
  ): Promise<StepUpChallengeFetchResult> {
    const userId = this.signedInUserId();
    if (userId === null) return Promise.resolve({ kind: "unauthorized" });
    this.started = { userId, purpose, windowId };
    return request();
  }

  /**
   * Keeps what the server gives for a code typed in this window. An answer that
   * finds another person signed in, or another confirm started, is dropped. So
   * is a credential of anyone but the person who started: the server gives it
   * to whoever the page's bearer names, which can be the person before.
   */
  async verify(
    windowId: number | null,
    request: () => Promise<StepUpVerifyFetchResult>,
  ): Promise<RetainedStepUpVerifyFetchResult> {
    const started = this.started;
    if (started === null || started.windowId !== windowId) {
      return { kind: "invalid" };
    }
    const result = await request();
    if (result.kind !== "ok") return result;
    if (
      this.started !== started ||
      this.signedInUserId() !== started.userId ||
      readAccessTokenUserId(result.response.access_token) !== started.userId
    ) {
      return { kind: "invalid" };
    }
    this.started = null;
    this.held = {
      accessToken: result.response.access_token,
      expiresAtMs:
        Date.now() +
        Math.max(0, result.response.expires_in * 1_000 - EXPIRY_SKEW_MS),
      userId: started.userId,
      purpose: started.purpose,
    };
    return toRetainedStepUpVerifyResult(result);
  }

  /**
   * The only way out for the credential: its token for one request, or `null`
   * for the caller's own bearer. Call it in the step that builds the request.
   */
  give(purpose: StepUpPurpose): string | null {
    const { held } = this;
    if (held === null) return null;
    if (held.expiresAtMs <= Date.now()) {
      this.held = null;
      return null;
    }
    return held.userId === this.signedInUserId() &&
      isSamePurpose(held.purpose, purpose)
      ? held.accessToken
      : null;
  }

  /** Forgets what was confirmed for this, once it is used up or refused. */
  end(purpose: StepUpPurpose): void {
    if (this.held !== null && isSamePurpose(this.held.purpose, purpose)) {
      this.held = null;
    }
  }

  /**
   * Forgets the credential, whatever it was confirmed for, and a confirm still
   * waiting for its code once the person who started it is no longer signed in.
   * A renewed sign-in of the same person leaves that one waiting.
   */
  clear(): void {
    this.held = null;
    if (this.started?.userId !== this.signedInUserId()) this.started = null;
  }
}
