import { afterEach, describe, expect, it, vi } from "vitest";
import type { StepUpPurpose } from "../auth/step-up-holder";
import type { IRunnerHost } from "../platform/runner-host";
import { unsignedJwt } from "./unsigned-jwt";

const ADA = "ada-bearer";
const GRACE = "grace-bearer";
/** The confirm credential authn gives Ada. */
const HELD = unsignedJwt({ id: "ada" });
const ADDRESS = "private-address@example.com";
const CONSOLE_METHODS = [
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "trace",
] as const;

type StepUpCalls = Required<
  Pick<
    IRunnerHost,
    | "requestStepUpChallenge"
    | "verifyStepUpChallenge"
    | "updateUserEmail"
    | "revokeUserSession"
    | "revokeAllSessions"
  >
>;

/** A shell as the step-up contract drives it. */
export interface StepUpShell extends StepUpCalls {
  signIn(userId: string, bearer: string): Promise<unknown>;
}

/** A shell whose signed-in person is whoever its own token store holds. */
export function tokenStoreStepUpShell(
  host: StepUpCalls & Pick<IRunnerHost, "tokenStore">,
): StepUpShell {
  return {
    signIn: (userId, bearer) =>
      host.tokenStore.signIn(
        { token: bearer, refreshToken: `${bearer}-refresh` },
        { id: userId, email: `${userId}@example.com`, name: userId },
      ),
    requestStepUpChallenge: (bearer, purpose) =>
      host.requestStepUpChallenge(bearer, purpose),
    verifyStepUpChallenge: (bearer, code) =>
      host.verifyStepUpChallenge(bearer, code),
    updateUserEmail: (bearer, change, useStepUpCredential) =>
      host.updateUserEmail(bearer, change, useStepUpCredential),
    revokeUserSession: (bearer, familyId, useStepUpCredential) =>
      host.revokeUserSession(bearer, familyId, useStepUpCredential),
    revokeAllSessions: (bearer) => host.revokeAllSessions(bearer),
  };
}

const PATHS = {
  challenge: "/api/v3/user/step-up/challenge",
  verify: "/api/v3/user/step-up/verify",
  "update-email": "/api/user/update-email",
  "revoke-session": "/api/v3/user/sessions/family-1",
  "revoke-all": "/api/v3/user/revoke-sessions",
} as const;

type Endpoint = keyof typeof PATHS;

const ENDPOINTS: readonly Endpoint[] = [
  "challenge",
  "verify",
  "update-email",
  "revoke-session",
  "revoke-all",
];

function confirmAnswer(accessToken: string): Response {
  return Response.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 900,
  });
}

/** As authn answers it: a credential of whoever the request's bearer names. */
function verified(bearer: string | null): Response {
  return confirmAnswer(unsignedJwt({ id: bearer === GRACE ? "grace" : "ada" }));
}

const ACCEPTED: Record<Endpoint, (bearer: string | null) => Response> = {
  challenge: () => Response.json({ ok: true, expires_in: 600 }),
  verify: verified,
  "update-email": () => Response.json({ success: true }),
  "revoke-session": () =>
    Response.json({ familyId: "family-1", revoked: true }),
  "revoke-all": () =>
    Response.json({ ok: true, tokenVersion: 2, hostsSignaled: 0 }),
};

/** How a case makes the next request to an endpoint go wrong. */
interface AuthnFaults {
  answerNext(endpoint: Endpoint, response: Response): void;
  loseNext(endpoint: Endpoint, error: Error): void;
}

/** Stubs `fetch` with an authn that accepts everything unless told otherwise. */
function stubAuthn() {
  const sent: Array<{
    readonly endpoint: Endpoint;
    readonly bearer: string | null;
  }> = [];
  const next = new Map<Endpoint, () => Promise<Response>>();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      const { pathname } = new URL(url);
      const endpoint = ENDPOINTS.find((name) => PATHS[name] === pathname);
      // A shell also reads its computers, which is none of this contract.
      if (endpoint === undefined) return Promise.resolve(Response.json({}));
      const bearer =
        new Headers(init?.headers)
          .get("Authorization")
          ?.replace("Bearer ", "") ?? null;
      sent.push({ endpoint, bearer });
      const answer = next.get(endpoint);
      next.delete(endpoint);
      return answer === undefined
        ? Promise.resolve(ACCEPTED[endpoint](bearer))
        : answer();
    }),
  );
  return {
    sent,
    /** The bearers the requests to `endpoint` carried, in order. */
    bearers: (endpoint: Endpoint) =>
      sent.flatMap((request) =>
        request.endpoint === endpoint ? [request.bearer] : [],
      ),
    answerNext: (endpoint: Endpoint, response: Response) => {
      next.set(endpoint, () => Promise.resolve(response));
    },
    loseNext: (endpoint: Endpoint, error: Error) => {
      next.set(endpoint, () => Promise.reject(error));
    },
    /** Keeps the next answer from `endpoint` back until it is released. */
    holdNext: (endpoint: Endpoint) => {
      const held = Promise.withResolvers<Response>();
      next.set(endpoint, () => held.promise);
      return held.resolve;
    },
  };
}

const SESSIONS: StepUpPurpose = { kind: "session-sign-out" };
const EMAIL: StepUpPurpose = { kind: "email-change", email: "a@example.com" };

function changeTo(shell: StepUpShell, bearer: string, email: string) {
  return shell.updateUserEmail(bearer, { email, code: "654321" }, true);
}

function changeEmail(shell: StepUpShell, bearer: string) {
  return changeTo(shell, bearer, "a@example.com");
}

function signOutOne(shell: StepUpShell, bearer: string) {
  return shell.revokeUserSession(bearer, "family-1", true);
}

/** Each way to spend the credential on a purpose, on the thing it was for. */
const SPENDS = [
  {
    method: "updateUserEmail",
    endpoint: "update-email",
    purpose: EMAIL,
    spend: changeEmail,
  },
  {
    method: "revokeUserSession",
    endpoint: "revoke-session",
    purpose: SESSIONS,
    spend: signOutOne,
  },
] as const;

async function confirm(
  shell: StepUpShell,
  purpose: StepUpPurpose,
): Promise<void> {
  await shell.requestStepUpChallenge(ADA, purpose);
  await expect(
    shell.verifyStepUpChallenge(ADA, "123456"),
  ).resolves.toMatchObject({ kind: "ok" });
}

/**
 * Who a shell spends its confirm credential for, and on what, observed as the
 * bearer each request carries.
 */
export function describeStepUpSpendContract(contract: {
  readonly name: string;
  /** A fresh shell with nobody signed in. */
  readonly createShell: () => Promise<StepUpShell>;
  /** What the shell logged somewhere other than the console. */
  readonly logged: () => readonly unknown[];
}): void {
  async function signedOut() {
    const network = stubAuthn();
    const shell = await contract.createShell();
    return { shell, network };
  }

  async function signedInAsAda() {
    const parts = await signedOut();
    await parts.shell.signIn("ada", ADA);
    return parts;
  }

  describe(`${contract.name} step-up spend`, () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it.each(SPENDS)(
      "gives nothing to $method when another person signs in while the code is checked",
      async ({ purpose, endpoint, spend }) => {
        const { shell, network } = await signedInAsAda();
        await shell.requestStepUpChallenge(ADA, purpose);
        const release = network.holdNext("verify");
        const answer = shell.verifyStepUpChallenge(ADA, "123456");
        await shell.signIn("grace", GRACE);
        release(verified(ADA));
        await expect(answer).resolves.toEqual({ kind: "invalid" });

        await spend(shell, GRACE);

        expect(network.bearers("verify")).toEqual([ADA]);
        expect(network.bearers(endpoint)).toEqual([GRACE]);
      },
    );

    it.each(SPENDS)(
      "does not send one person's confirm from $method for the next",
      async ({ purpose, endpoint, spend }) => {
        const { shell, network } = await signedInAsAda();
        await confirm(shell, purpose);
        await shell.signIn("grace", GRACE);

        await spend(shell, GRACE);

        expect(network.bearers(endpoint)).toEqual([GRACE]);
      },
    );

    it.each(SPENDS)(
      "gives nothing to $method when the page confirmed with another person's bearer",
      async ({ purpose, endpoint, spend }) => {
        const { shell, network } = await signedOut();
        await shell.signIn("grace", GRACE);
        await shell.requestStepUpChallenge(ADA, purpose);
        await expect(
          shell.verifyStepUpChallenge(ADA, "123456"),
        ).resolves.toEqual({ kind: "invalid" });

        await spend(shell, GRACE);

        expect(network.bearers("verify")).toEqual([ADA]);
        expect(network.bearers(endpoint)).toEqual([GRACE]);
      },
    );

    it.each([
      { label: "is no JWT", token: "step-up-secret" },
      // The middle segment is base64url for `not-json`.
      {
        label: "has a payload that is not JSON",
        token: "header.bm90LWpzb24.signature",
      },
      { label: "has no id", token: unsignedJwt({ sub: "ada" }) },
      { label: "has an id that is not text", token: unsignedJwt({ id: 7 }) },
    ])("drops a confirm token that $label", async ({ token }) => {
      const { shell, network } = await signedInAsAda();
      await shell.requestStepUpChallenge(ADA, SESSIONS);
      network.answerNext("verify", confirmAnswer(token));
      await expect(shell.verifyStepUpChallenge(ADA, "123456")).resolves.toEqual(
        { kind: "invalid" },
      );

      await signOutOne(shell, ADA);

      expect(network.bearers("revoke-session")).toEqual([ADA]);
    });

    it("does not change an email on a session confirm, and keeps that confirm", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, SESSIONS);

      await changeEmail(shell, ADA);
      await signOutOne(shell, ADA);

      expect(network.bearers("update-email")).toEqual([ADA]);
      expect(network.bearers("revoke-session")).toEqual([HELD]);
    });

    it("does not sign a session out on an email confirm, and keeps that confirm", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, EMAIL);

      await signOutOne(shell, ADA);
      await changeEmail(shell, ADA);

      expect(network.bearers("revoke-session")).toEqual([ADA]);
      expect(network.bearers("update-email")).toEqual([HELD]);
    });

    it("does not sign every session out on an email confirm", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, EMAIL);

      await shell.revokeAllSessions(ADA);

      expect(network.bearers("revoke-all")).toEqual([ADA]);
    });

    it("sends an email confirm for that address alone, however it is written", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, EMAIL);

      await changeTo(shell, ADA, "b@example.com");
      await changeTo(shell, ADA, "a+tag@example.com");
      await changeTo(shell, ADA, "  A@Example.COM ");

      expect(network.bearers("update-email")).toEqual([ADA, ADA, HELD]);
    });

    it("has used the credential up once the email is changed", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, EMAIL);

      await expect(changeEmail(shell, ADA)).resolves.toEqual({ kind: "ok" });
      await changeEmail(shell, ADA);

      expect(network.bearers("update-email")).toEqual([HELD, ADA]);
    });

    it.each([
      {
        after: "a wrong code",
        spoil: (network: AuthnFaults) =>
          network.answerNext(
            "update-email",
            Response.json(
              { error: "Invalid OTP", reason: "code_wrong" },
              { status: 400 },
            ),
          ),
      },
      {
        after: "a lost answer",
        spoil: (network: AuthnFaults) =>
          network.loseNext("update-email", new Error("offline")),
      },
    ])("keeps the credential for a retry after $after", async ({ spoil }) => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, EMAIL);
      spoil(network);

      await changeEmail(shell, ADA);
      await changeEmail(shell, ADA);

      expect(network.bearers("update-email")).toEqual([HELD, HELD]);
    });

    it("drops the first confirm's answer once another is started", async () => {
      const { shell, network } = await signedInAsAda();
      await shell.requestStepUpChallenge(ADA, SESSIONS);
      const release = network.holdNext("verify");
      const first = shell.verifyStepUpChallenge(ADA, "123456");
      await shell.requestStepUpChallenge(ADA, EMAIL);
      release(verified(ADA));
      await expect(first).resolves.toEqual({ kind: "invalid" });

      await signOutOne(shell, ADA);
      await changeEmail(shell, ADA);
      await expect(
        shell.verifyStepUpChallenge(ADA, "654321"),
      ).resolves.toMatchObject({ kind: "ok" });
      await signOutOne(shell, ADA);
      await changeEmail(shell, ADA);

      expect(network.bearers("revoke-session")).toEqual([ADA, ADA]);
      expect(network.bearers("update-email")).toEqual([ADA, HELD]);
    });

    it("covers two single sign-outs with one session confirm", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, SESSIONS);

      await signOutOne(shell, ADA);
      await signOutOne(shell, ADA);

      expect(network.bearers("revoke-session")).toEqual([HELD, HELD]);
    });

    it("drops the credential after signing every session out, also when that fails", async () => {
      const { shell, network } = await signedInAsAda();
      await confirm(shell, SESSIONS);
      network.loseNext("revoke-all", new Error("offline"));

      await expect(shell.revokeAllSessions(ADA)).resolves.toEqual({
        kind: "network-error",
      });
      await signOutOne(shell, ADA);

      expect(network.bearers("revoke-all")).toEqual([HELD]);
      expect(network.bearers("revoke-session")).toEqual([ADA]);
    });

    it("starts no confirm with nobody signed in", async () => {
      const { shell, network } = await signedOut();

      await expect(
        shell.requestStepUpChallenge(ADA, SESSIONS),
      ).resolves.toEqual({ kind: "unauthorized" });

      expect(network.sent).toEqual([]);
    });

    it("leaves the confirm open after a wrong confirm code", async () => {
      const { shell, network } = await signedInAsAda();
      await shell.requestStepUpChallenge(ADA, SESSIONS);
      network.answerNext("verify", Response.json({}, { status: 400 }));

      await expect(shell.verifyStepUpChallenge(ADA, "000000")).resolves.toEqual(
        { kind: "invalid" },
      );
      await expect(
        shell.verifyStepUpChallenge(ADA, "123456"),
      ).resolves.toMatchObject({ kind: "ok" });
      await signOutOne(shell, ADA);

      expect(network.bearers("revoke-session")).toEqual([HELD]);
    });

    it("refuses a code with no confirm started, and sends nothing", async () => {
      const { shell, network } = await signedInAsAda();

      await expect(shell.verifyStepUpChallenge(ADA, "123456")).resolves.toEqual(
        { kind: "invalid" },
      );

      expect(network.sent).toEqual([]);
    });

    it("sends the caller's bearer once the credential has expired", async () => {
      const { shell, network } = await signedInAsAda();
      vi.useFakeTimers({ toFake: ["Date"] });
      await confirm(shell, SESSIONS);
      vi.setSystemTime(Date.now() + 900_000);

      await signOutOne(shell, ADA);

      expect(network.bearers("revoke-session")).toEqual([ADA]);
    });

    it("keeps the address and the code of a failed change out of the answer and the logs", async () => {
      const spies = CONSOLE_METHODS.map((method) =>
        vi.spyOn(console, method).mockImplementation(() => undefined),
      );
      const { shell, network } = await signedInAsAda();
      await confirm(shell, { kind: "email-change", email: ADDRESS });
      network.loseNext(
        "update-email",
        new Error(`could not send ${ADDRESS} 918273`),
      );

      const answer = await shell.updateUserEmail(
        ADA,
        { email: ADDRESS, code: "918273" },
        true,
      );
      const logged = JSON.stringify(
        [...spies.flatMap((spy) => spy.mock.calls), ...contract.logged()],
        (_key, value: unknown) =>
          value instanceof Error
            ? { message: value.message, stack: value.stack, cause: value.cause }
            : value,
      );
      for (const spy of spies) spy.mockRestore();

      expect(network.bearers("update-email")).toEqual([HELD]);
      expect(answer).toEqual({ kind: "network-error" });
      expect(logged).not.toContain(ADDRESS);
      expect(logged).not.toContain("918273");
    });
  });
}
