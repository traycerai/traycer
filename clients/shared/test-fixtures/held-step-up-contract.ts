import { afterEach, describe, expect, it, vi } from "vitest";
import type { StepUpPurpose } from "../auth/step-up-holder";
import type { InPageRunnerHost } from "../host-client/in-page-runner-host";
import { unsignedJwt } from "./unsigned-jwt";

const STORED = "access-token";
const CALLER = "caller-token";
const CHANGE = { email: "ada@example.com", code: "123456" };

export interface SentRequest {
  readonly url: string;
  readonly authorization: string | null;
}

/** One of each purpose a confirm can have. */
export const PURPOSES: Record<StepUpPurpose["kind"], StepUpPurpose> = {
  "session-sign-out": { kind: "session-sign-out" },
  "email-change": { kind: "email-change", email: CHANGE.email },
};

/** Every public method of `T`. */
export type MethodName<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];

type Call<Host> = (host: Host, bearer: string) => Promise<unknown>;

/**
 * What one method puts on the wire while the shell holds a step-up credential:
 * the bearer it was handed, the stored sign-in's (it takes no other), or no
 * bearer of its own.
 */
type Row<Host> =
  | { readonly sends: "caller" | "stored"; readonly call: Call<Host> }
  | { readonly sends: "no-bearer" };

/** The only methods that may send the held credential. */
type HeldName = "revokeUserSession" | "updateUserEmail" | "revokeAllSessions";

interface HeldRow {
  /** The purpose its credential has to be confirmed for. */
  readonly purpose: StepUpPurpose;
  readonly asked: Call<InPageRunnerHost>;
  /** The same call not asking for the credential, where the method can. */
  readonly unasked: Call<InPageRunnerHost> | null;
}

const signal = new AbortController().signal;
const approval = { os: "linux", turnOnCount: 1, approvalNumber: 1 } as const;
const policy = {
  updatePolicy: "manual",
  desiredVersion: undefined,
  force: undefined,
} as const;

const HELD_ROWS: Record<HeldName, HeldRow> = {
  revokeUserSession: {
    purpose: PURPOSES["session-sign-out"],
    asked: (h, b) => h.revokeUserSession(b, "family-1", true),
    unasked: (h, b) => h.revokeUserSession(b, "family-1", false),
  },
  updateUserEmail: {
    purpose: PURPOSES["email-change"],
    asked: (h, b) => h.updateUserEmail(b, CHANGE, true),
    unasked: (h, b) => h.updateUserEmail(b, CHANGE, false),
  },
  revokeAllSessions: {
    purpose: PURPOSES["session-sign-out"],
    asked: (h, b) => h.revokeAllSessions(b),
    unasked: null,
  },
};

/** A row for every other method the two shells share. */
const SHARED_ROWS: Record<
  Exclude<MethodName<InPageRunnerHost>, HeldName>,
  Row<InPageRunnerHost>
> = {
  validateAuthTokenIdentity: {
    sends: "caller",
    call: (h, b) => h.validateAuthTokenIdentity(b, null),
  },
  listRegisteredHosts: {
    sends: "caller",
    call: (h, b) => h.listRegisteredHosts(b, undefined),
  },
  claimWhatsNew: { sends: "caller", call: (h, b) => h.claimWhatsNew(b, "2.0") },
  listUserSessions: {
    sends: "caller",
    call: (h, b) => h.listUserSessions(b, signal),
  },
  mintHostCredential: {
    sends: "caller",
    call: (h, b) =>
      h.mintHostCredential(b, {
        hostId: "host-1",
        hostLabel: "Mac",
        platform: null,
      }),
  },
  requestStepUpChallenge: {
    sends: "caller",
    call: (h, b) => h.requestStepUpChallenge(b, PURPOSES["session-sign-out"]),
  },
  verifyStepUpChallenge: {
    sends: "caller",
    // A code with no confirm started is refused before anything is sent.
    call: async (h, b) => {
      await h.requestStepUpChallenge(b, PURPOSES["session-sign-out"]);
      await h.verifyStepUpChallenge(b, "123456");
    },
  },
  mintLinkLoginCode: {
    sends: "caller",
    call: (h, b) => h.mintLinkLoginCode(b, signal),
  },
  linkLoginStatus: {
    sends: "caller",
    call: (h, b) => h.linkLoginStatus(b, "ABCD-EFGH", signal),
  },
  respondLinkLogin: {
    sends: "caller",
    call: (h, b) => h.respondLinkLogin(b, "ABCD-EFGH", true),
  },
  updateHostVersionPolicy: {
    sends: "caller",
    call: (h, b) => h.updateHostVersionPolicy(b, "host-1", policy),
  },
  readHostOwnership: {
    sends: "caller",
    call: (h, b) => h.readHostOwnership(b, "host-1"),
  },
  listTeamComputers: {
    sends: "caller",
    call: (h, b) => h.listTeamComputers(b, "env-1"),
  },
  mintTeamComputerInstallToken: {
    sends: "caller",
    call: (h, b) => h.mintTeamComputerInstallToken(b, "env-1"),
  },
  releaseTeamComputer: {
    sends: "caller",
    call: (h, b) => h.releaseTeamComputer(b, "host-1", "env-1"),
  },
  deregisterHostFromAccount: {
    sends: "caller",
    call: (h, b) => h.deregisterHostFromAccount(b, "host-1"),
  },
  listSandboxSetupBuilds: {
    sends: "caller",
    call: (h, b) => h.listSandboxSetupBuilds(b, "env-1"),
  },
  readSandboxSetupBuildLog: {
    sends: "caller",
    call: (h, b) => h.readSandboxSetupBuildLog(b, "env-1", "build-1", null),
  },
  rebuildSandboxSetup: {
    sends: "caller",
    call: (h, b) => h.rebuildSandboxSetup(b, "env-1", approval),
  },
  cancelSandboxSetupBuild: {
    sends: "caller",
    call: (h, b) => h.cancelSandboxSetupBuild(b, "env-1", approval),
  },
  useSandboxSetupBuild: {
    sends: "caller",
    call: (h, b) => h.useSandboxSetupBuild(b, "env-1", "build-1", 1),
  },
  listSandboxes: {
    sends: "caller",
    call: (h, b) => h.listSandboxes(b, undefined),
  },
  listEnvironments: { sends: "caller", call: (h, b) => h.listEnvironments(b) },
  saveAutoPolicy: {
    sends: "caller",
    call: (h, b) => h.saveAutoPolicy(b, "{}"),
  },
  attachTaskEnvironment: {
    sends: "caller",
    call: (h, b) =>
      h.attachTaskEnvironment(b, { taskId: "task-1", environmentId: "env-1" }),
  },
  botConnectorSettings: {
    sends: "caller",
    call: (h, b) =>
      h.botConnectorSettings(b, {
        op: "bindings.list",
        bot: {
          taskId: "task-1",
          botOwnerKey: "owner-1",
          botChatId: "chat-1",
        },
      }),
  },
  taskMove: {
    sends: "caller",
    call: (h, b) => h.taskMove(b, { op: "get", body: { taskId: "task-1" } }),
  },
  skillsRequest: {
    sends: "caller",
    call: (h, b) => h.skillsRequest(b, "list", {}),
  },
  a2aReviewRequest: {
    sends: "caller",
    call: (h, b) => h.a2aReviewRequest(b, "list", {}),
  },
  getSandboxCost: {
    sends: "caller",
    call: (h, b) => h.getSandboxCost(b, "sbx_1", null),
  },
  getSandbox: { sends: "caller", call: (h, b) => h.getSandbox(b, "sbx_1") },
  getSandboxCatalogue: {
    sends: "caller",
    call: (h, b) => h.getSandboxCatalogue(b, null),
  },
  getTraycerModels: { sends: "caller", call: (h, b) => h.getTraycerModels(b) },
  getNotificationEntryStates: {
    sends: "caller",
    call: (h, b) =>
      h.getNotificationEntryStates(b, ["6f1c2b4e-8a3d-4c55-9b7e-2d1f0a9c8e71"]),
  },
  getVoiceAvailability: {
    sends: "caller",
    call: (h, b) => h.getVoiceAvailability(b),
  },
  mintVoiceSession: {
    sends: "caller",
    call: (h, b) =>
      h.mintVoiceSession(b, {
        offerSdp: "v=0",
        input: "hello",
        voice: null,
        voicePolicy: null,
      }),
  },
  answerVoiceCard: {
    sends: "caller",
    call: (h, b) =>
      h.answerVoiceCard(b, "voice-1", {
        card: {
          kind: "approval",
          title: null,
          fields: [],
          summary: null,
          candidate: null,
        },
        said: "yes",
      }),
  },
  endVoiceSession: {
    sends: "caller",
    call: (h, b) => h.endVoiceSession(b, "voice-1"),
  },
  createSandbox: {
    sends: "caller",
    call: (h, b) =>
      h.createSandbox(b, {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: null,
        displayName: "build-box",
        idleMinutes: null,
        burst: false,
        createdByHostId: null,
        createdByAgentId: null,
        environmentId: null,
        destroyAfterRestingMinutes: null,
        createdByTaskId: null,
        clientRequestId: null,
      }),
  },
  destroySandbox: {
    sends: "caller",
    call: (h, b) => h.destroySandbox(b, "sbx_1", true, undefined),
  },
  patchSandbox: {
    sends: "caller",
    call: (h, b) =>
      h.patchSandbox(b, "sbx_1", {
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
      }),
  },
  updateSandboxVersionPolicy: {
    sends: "caller",
    call: (h, b) => h.updateSandboxVersionPolicy(b, "sbx_1", policy),
  },
  keepSandbox: { sends: "caller", call: (h, b) => h.keepSandbox(b, "sbx_1") },
  runSandboxVerb: {
    sends: "caller",
    call: (h, b) =>
      h.runSandboxVerb(
        b,
        "sbx_1",
        "resume",
        null,
        60_000,
        undefined,
        undefined,
        undefined,
      ),
  },
  cancelSandboxWake: {
    sends: "caller",
    call: (h, b) =>
      h.cancelSandboxWake(b, "sbx_1", "6f1c2b4e-8a3d-4c55-9b7e-2d1f0a9c8e71"),
  },
  getSandboxAutomation: {
    sends: "caller",
    call: (h, b) => h.getSandboxAutomation(b, null),
  },
  openSandboxAutomation: {
    sends: "caller",
    call: (h, b) => h.openSandboxAutomation(b, null),
  },
  getSandboxGrants: {
    sends: "caller",
    call: (h, b) => h.getSandboxGrants(b, "env-1", "host-1"),
  },
  getTeamEnvironment: {
    sends: "caller",
    call: (h, b) => h.getTeamEnvironment(b, "team-1"),
  },
  replaceEnvironmentApiKey: {
    sends: "caller",
    call: (h, b) =>
      h.replaceEnvironmentApiKey(b, {
        environmentId: "env-1",
        profileId: "profile-1",
        harnessId: "claude",
        key: "test-key",
        expectedHostId: null,
      }),
  },
  getEnvironmentProviders: {
    sends: "caller",
    call: (h, b) => h.getEnvironmentProviders(b, "env-1"),
  },
  refreshHostFleet: { sends: "stored", call: (h) => h.refreshHostFleet() },
  // The cost read refuses any bearer but the stored one.
  getSandboxCosts: {
    sends: "stored",
    call: (h, b) => h.getSandboxCosts(b, null),
  },
  onRegisteredHostsChange: { sends: "no-bearer" },
  beginAuthAttempt: { sends: "no-bearer" },
  fleetHoldsListing: { sends: "no-bearer" },
  environmentTransport: { sends: "no-bearer" },
  supportsCapacityWait: { sends: "no-bearer" },
  getLastKnownLocalHostId: { sends: "no-bearer" },
  getRegisteredUrlSchemes: { sends: "no-bearer" },
  openFullDiskAccessSettings: { sends: "no-bearer" },
  setVoiceSessionIndicator: { sends: "no-bearer" },
  onVoiceTrayAction: { sends: "no-bearer" },
  onLocalHostChange: { sends: "no-bearer" },
  onLocalHostUnresponsive: { sends: "no-bearer" },
  requestHostRespawn: { sends: "no-bearer" },
  forceRestartUnresponsiveHost: { sends: "no-bearer" },
};

/**
 * The held step-up credential as one shell built on `InPageRunnerHost` sends
 * it. A method with no row, in the shared tables or the shell's own, is a type
 * error.
 */
export function describeHeldStepUpContract<
  Host extends InPageRunnerHost,
>(shell: {
  readonly name: string;
  readonly createHost: () => Host;
  /** A row for every method the shell adds to `InPageRunnerHost`. */
  readonly ownRows: Record<
    Exclude<MethodName<Host>, MethodName<InPageRunnerHost>>,
    Row<Host>
  >;
  /**
   * The log of requests sent. The contract adds the `fetch` ones; a shell with
   * another transport adds that transport's.
   */
  readonly sent: SentRequest[];
}): void {
  const sent = shell.sent;
  // A failed cost read is remembered per account, across tests.
  const userIdFor = (purpose: StepUpPurpose) => `ada-${purpose.kind}`;
  const heldFor = (purpose: StepUpPurpose) =>
    unsignedJwt({ id: userIdFor(purpose) });
  const authorizations = () => sent.map((request) => request.authorization);

  /**
   * A host signed in as `ada` that holds a step-up credential confirmed for
   * `purpose`, with `sent` emptied. `answer` is what the next requests through
   * `fetch` get.
   */
  async function holdingStepUp(purpose: StepUpPurpose) {
    const network = { answer: () => Response.json({}) };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        sent.push({
          url,
          authorization: new Headers(init?.headers).get("Authorization"),
        });
        return Promise.resolve(
          url.endsWith("/api/v3/user/step-up/verify")
            ? Response.json({
                access_token: heldFor(purpose),
                token_type: "Bearer",
                expires_in: 900,
              })
            : network.answer(),
        );
      }),
    );
    const host = shell.createHost();
    await host.tokenStore.signIn(
      { token: STORED, refreshToken: `${STORED}-refresh` },
      { id: userIdFor(purpose), email: CHANGE.email, name: "Ada" },
    );
    await host.refreshHostFleet();
    await host.requestStepUpChallenge(STORED, purpose);
    await expect(
      host.verifyStepUpChallenge(STORED, "123456"),
    ).resolves.toMatchObject({ kind: "ok" });
    sent.length = 0;
    return { host, network };
  }

  const held = Object.entries<HeldRow>(HELD_ROWS).map(([method, row]) => ({
    method,
    ...row,
  }));
  const droppable = held.flatMap(({ method, purpose, asked, unasked }) =>
    unasked === null ? [] : [{ method, purpose, asked, unasked }],
  );
  const others = Object.entries<Row<Host>>({
    ...SHARED_ROWS,
    ...shell.ownRows,
  }).flatMap(([method, row]) =>
    row.sends === "no-bearer"
      ? []
      : Object.values(PURPOSES).map((purpose) => ({
          method,
          ...row,
          purpose,
        })),
  );

  describe(`${shell.name} step-up credential`, () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each(held)(
      "sends the held credential from $method when asked",
      async ({ asked, purpose }) => {
        const { host } = await holdingStepUp(purpose);

        await asked(host, CALLER);

        expect(authorizations()).toEqual([`Bearer ${heldFor(purpose)}`]);
      },
    );

    it.each(droppable)(
      "sends the caller's bearer from $method when not asked",
      async ({ unasked, purpose }) => {
        const { host } = await holdingStepUp(purpose);

        await unasked(host, CALLER);

        expect(authorizations()).toEqual([`Bearer ${CALLER}`]);
      },
    );

    it.each(droppable)(
      "drops a credential the server answers step_up_required to on $method",
      async ({ asked, purpose }) => {
        const { host, network } = await holdingStepUp(purpose);
        network.answer = () =>
          Response.json({ reason: "step_up_required" }, { status: 401 });

        await asked(host, CALLER);
        await asked(host, CALLER);

        expect(authorizations()).toEqual([
          `Bearer ${heldFor(purpose)}`,
          `Bearer ${CALLER}`,
        ]);
      },
    );

    /**
     * Holds a sign-out confirm, stores another sign-in, then signs one session
     * out. `bearers` is what that sign-out carried.
     */
    async function signOutAfterStoring(user: {
      readonly id: string;
      readonly email: string;
      readonly name: string;
    }) {
      const purpose = PURPOSES["session-sign-out"];
      const { host } = await holdingStepUp(purpose);
      const before = host.selectionIdentity.current();
      await host.tokenStore.signIn(
        { token: "next-token", refreshToken: "next-refresh" },
        user,
      );
      const after = host.selectionIdentity.current();
      await host.revokeUserSession(CALLER, "family-1", true);
      // A changed identity reads the fleet too, on its own bearer.
      const bearers = sent.flatMap((request) =>
        request.url.endsWith("/api/v3/user/sessions/family-1")
          ? [request.authorization]
          : [],
      );
      return { before, after, bearers, held: heldFor(purpose) };
    }

    it("keeps a confirm when the same person's sign-in is stored again", async () => {
      const { before, after, bearers, held } = await signOutAfterStoring({
        id: userIdFor(PURPOSES["session-sign-out"]),
        email: "renamed@example.com",
        name: "Renamed",
      });

      expect(after).toEqual(before);
      expect(bearers).toEqual([`Bearer ${held}`]);
    });

    it("drops a confirm that waits for its code when the person signs out", async () => {
      const purpose = PURPOSES["session-sign-out"];
      const { host } = await holdingStepUp(purpose);
      await host.requestStepUpChallenge(STORED, purpose);

      await expect(host.tokenStore.delete(STORED)).resolves.not.toBe("kept");
      // Signed out, a code for that confirm is not even sent.
      sent.length = 0;
      await expect(
        host.verifyStepUpChallenge(STORED, "123456"),
      ).resolves.toEqual({ kind: "invalid" });
      expect(
        sent.filter((request) =>
          request.url.endsWith("/api/v3/user/step-up/verify"),
        ),
      ).toEqual([]);
      await host.tokenStore.signIn(
        { token: "next-token", refreshToken: "next-refresh" },
        { id: userIdFor(purpose), email: CHANGE.email, name: "Ada" },
      );

      await expect(
        host.verifyStepUpChallenge(STORED, "123456"),
      ).resolves.toEqual({ kind: "invalid" });
      await host.revokeUserSession(CALLER, "family-1", true);
      // Signing in again reads the fleet too, on its own bearer.
      expect(
        sent.flatMap((request) =>
          request.url.endsWith("/api/v3/user/sessions/family-1")
            ? [request.authorization]
            : [],
        ),
      ).toEqual([`Bearer ${CALLER}`]);
    });

    it("does not send a confirm for another person with the same name and email", async () => {
      const { before, after, bearers } = await signOutAfterStoring({
        id: "another-person",
        email: CHANGE.email,
        name: "Ada",
      });

      expect(after.identityKey).not.toEqual(before.identityKey);
      expect(bearers).toEqual([`Bearer ${CALLER}`]);
    });

    it.each(others)(
      "sends the $sends bearer from $method with a $purpose.kind credential held",
      async ({ sends, call, purpose }) => {
        const { host } = await holdingStepUp(purpose);
        const bearer = sends === "stored" ? STORED : CALLER;

        await call(host, bearer);

        expect(new Set(authorizations())).toEqual(
          new Set([`Bearer ${bearer}`]),
        );
      },
    );
  });
}
