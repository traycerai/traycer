import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installWebLocks } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";
import { WebRunnerHost } from "../src/web-runner-host";
import { signInAs, WEB_RUNNER_HOST_OPTIONS } from "./web-runner-host-options";

const STORED = "access-token";
const CALLER = "caller-token";
const HELD = "step-up-secret";
const CHANGE = { email: "ada@example.com", code: "123456" };

interface SentRequest {
  readonly url: string;
  readonly authorization: string | null;
}

/**
 * A host signed in as `ada` that holds a step-up credential. `sent` lists the
 * requests made since, and `answer` is what the next ones get.
 */
async function holdingStepUp() {
  const sent: SentRequest[] = [];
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
              access_token: HELD,
              token_type: "Bearer",
              expires_in: 900,
            })
          : network.answer(),
      );
    }),
  );
  const host = new WebRunnerHost(WEB_RUNNER_HOST_OPTIONS);
  await signInAs(host, STORED, "ada");
  await host.refreshHostFleet();
  await expect(
    host.verifyStepUpChallenge(STORED, "123456"),
  ).resolves.toMatchObject({ kind: "ok" });
  sent.length = 0;
  return {
    host,
    sent,
    network,
    authorizations: () => sent.map((request) => request.authorization),
  };
}

type Call = (host: WebRunnerHost, bearer: string) => Promise<unknown>;

const signal = new AbortController().signal;
const approval = { os: "linux", turnOnCount: 1, approvalNumber: 1 } as const;
const policy = {
  updatePolicy: "manual",
  desiredVersion: undefined,
  force: undefined,
} as const;

/** Every call that takes the caller's bearer and may not use the held one. */
const CALLS: ReadonlyArray<readonly [string, Call]> = [
  ["validateAuthTokenIdentity", (h, b) => h.validateAuthTokenIdentity(b, null)],
  ["listRegisteredHosts", (h, b) => h.listRegisteredHosts(b, undefined)],
  ["claimWhatsNew", (h, b) => h.claimWhatsNew(b, "2.0")],
  ["listUserSessions", (h, b) => h.listUserSessions(b, signal)],
  ["revokeUserSession", (h, b) => h.revokeUserSession(b, "family-1", false)],
  ["updateUserEmail", (h, b) => h.updateUserEmail(b, CHANGE, false)],
  [
    "mintHostCredential",
    (h, b) =>
      h.mintHostCredential(b, {
        hostId: "host-1",
        hostLabel: "Mac",
        platform: null,
      }),
  ],
  ["requestStepUpChallenge", (h, b) => h.requestStepUpChallenge(b)],
  ["verifyStepUpChallenge", (h, b) => h.verifyStepUpChallenge(b, "123456")],
  ["mintLinkLoginCode", (h, b) => h.mintLinkLoginCode(b, signal)],
  ["linkLoginStatus", (h, b) => h.linkLoginStatus(b, "ABCD-EFGH", signal)],
  ["respondLinkLogin", (h, b) => h.respondLinkLogin(b, "ABCD-EFGH", true)],
  [
    "updateHostVersionPolicy",
    (h, b) => h.updateHostVersionPolicy(b, "host-1", policy),
  ],
  ["readHostOwnership", (h, b) => h.readHostOwnership(b, "host-1")],
  ["listTeamComputers", (h, b) => h.listTeamComputers(b, "env-1")],
  [
    "mintTeamComputerInstallToken",
    (h, b) => h.mintTeamComputerInstallToken(b, "env-1"),
  ],
  [
    "releaseTeamComputer",
    (h, b) => h.releaseTeamComputer(b, "host-1", "env-1"),
  ],
  [
    "deregisterHostFromAccount",
    (h, b) => h.deregisterHostFromAccount(b, "host-1"),
  ],
  ["listSandboxSetupBuilds", (h, b) => h.listSandboxSetupBuilds(b, "env-1")],
  [
    "readSandboxSetupBuildLog",
    (h, b) => h.readSandboxSetupBuildLog(b, "env-1", "build-1", null),
  ],
  [
    "rebuildSandboxSetup",
    (h, b) => h.rebuildSandboxSetup(b, "env-1", approval),
  ],
  [
    "cancelSandboxSetupBuild",
    (h, b) => h.cancelSandboxSetupBuild(b, "env-1", approval),
  ],
  [
    "useSandboxSetupBuild",
    (h, b) => h.useSandboxSetupBuild(b, "env-1", "build-1", 1),
  ],
  ["listSandboxes", (h, b) => h.listSandboxes(b, undefined)],
  ["listEnvironments", (h, b) => h.listEnvironments(b)],
  ["saveAutoPolicy", (h, b) => h.saveAutoPolicy(b, "{}")],
  [
    "attachTaskEnvironment",
    (h, b) =>
      h.attachTaskEnvironment(b, { taskId: "task-1", environmentId: "env-1" }),
  ],
  [
    "botConnectorSettings",
    (h, b) =>
      h.botConnectorSettings(b, {
        op: "bindings.list",
        bot: {
          taskId: "task-1",
          botOwnerKey: "owner-1",
          botChatId: "chat-1",
        },
      }),
  ],
  [
    "taskMove",
    (h, b) => h.taskMove(b, { op: "get", body: { taskId: "task-1" } }),
  ],
  ["skillsRequest", (h, b) => h.skillsRequest(b, "list", {})],
  ["a2aReviewRequest", (h, b) => h.a2aReviewRequest(b, "list", {})],
  ["getSandboxCost", (h, b) => h.getSandboxCost(b, "sbx_1", null)],
  ["getSandbox", (h, b) => h.getSandbox(b, "sbx_1")],
  ["getSandboxCatalogue", (h, b) => h.getSandboxCatalogue(b, null)],
  ["getTraycerModels", (h, b) => h.getTraycerModels(b)],
  [
    "getNotificationEntryStates",
    (h, b) =>
      h.getNotificationEntryStates(b, ["6f1c2b4e-8a3d-4c55-9b7e-2d1f0a9c8e71"]),
  ],
  ["getVoiceAvailability", (h, b) => h.getVoiceAvailability(b)],
  [
    "mintVoiceSession",
    (h, b) =>
      h.mintVoiceSession(b, {
        offerSdp: "v=0",
        input: "hello",
        voice: null,
        voicePolicy: null,
      }),
  ],
  [
    "answerVoiceCard",
    (h, b) =>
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
  ],
  ["endVoiceSession", (h, b) => h.endVoiceSession(b, "voice-1")],
  [
    "createSandbox",
    (h, b) =>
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
  ],
  ["destroySandbox", (h, b) => h.destroySandbox(b, "sbx_1", true, undefined)],
  [
    "patchSandbox",
    (h, b) =>
      h.patchSandbox(b, "sbx_1", {
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
      }),
  ],
  [
    "updateSandboxVersionPolicy",
    (h, b) => h.updateSandboxVersionPolicy(b, "sbx_1", policy),
  ],
  ["keepSandbox", (h, b) => h.keepSandbox(b, "sbx_1")],
  [
    "runSandboxVerb",
    (h, b) =>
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
  ],
  [
    "cancelSandboxWake",
    (h, b) =>
      h.cancelSandboxWake(b, "sbx_1", "6f1c2b4e-8a3d-4c55-9b7e-2d1f0a9c8e71"),
  ],
  ["getSandboxAutomation", (h, b) => h.getSandboxAutomation(b, null)],
  ["openSandboxAutomation", (h, b) => h.openSandboxAutomation(b, null)],
  ["getSandboxGrants", (h, b) => h.getSandboxGrants(b, "env-1", "host-1")],
  ["getTeamEnvironment", (h, b) => h.getTeamEnvironment(b, "team-1")],
  [
    "replaceEnvironmentApiKey",
    (h, b) =>
      h.replaceEnvironmentApiKey(b, {
        environmentId: "env-1",
        profileId: "profile-1",
        harnessId: "claude",
        key: "test-key",
        expectedHostId: null,
      }),
  ],
  ["getEnvironmentProviders", (h, b) => h.getEnvironmentProviders(b, "env-1")],
];

describe("WebRunnerHost step-up credential", () => {
  beforeEach(() => {
    installWebLocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { useStepUpCredential: true, bearer: HELD },
    { useStepUpCredential: false, bearer: CALLER },
  ])(
    "changes the email with $bearer when asked for the credential: $useStepUpCredential",
    async ({ useStepUpCredential, bearer }) => {
      const { host, authorizations } = await holdingStepUp();

      await host.updateUserEmail(CALLER, CHANGE, useStepUpCredential);

      expect(authorizations()).toEqual([`Bearer ${bearer}`]);
    },
  );

  it("drops a credential the server answers step_up_required to", async () => {
    const { host, network, authorizations } = await holdingStepUp();
    network.answer = () =>
      Response.json({ reason: "step_up_required" }, { status: 401 });

    await host.updateUserEmail(CALLER, CHANGE, true);
    await host.updateUserEmail(CALLER, CHANGE, true);

    expect(authorizations()).toEqual([`Bearer ${HELD}`, `Bearer ${CALLER}`]);
  });

  it.each(CALLS)("sends %s with the caller's bearer", async (_name, call) => {
    const { host, authorizations } = await holdingStepUp();

    await call(host, CALLER);

    expect(new Set(authorizations())).toEqual(new Set([`Bearer ${CALLER}`]));
  });

  // The cost read refuses any bearer but the stored one.
  it("sends getSandboxCosts with the caller's bearer", async () => {
    const { host, authorizations } = await holdingStepUp();

    await host.getSandboxCosts(STORED, null);

    expect(new Set(authorizations())).toEqual(new Set([`Bearer ${STORED}`]));
  });

  it("forgets the credential when another account signs in", async () => {
    const { host, sent, authorizations } = await holdingStepUp();

    await signInAs(host, "second-token", "grace");
    expect(host.selectionIdentity.current().identityKey).toBe("grace");
    await host.refreshHostFleet();
    sent.length = 0;
    await host.updateUserEmail("second-token", CHANGE, true);

    expect(authorizations()).toEqual(["Bearer second-token"]);
  });
});
