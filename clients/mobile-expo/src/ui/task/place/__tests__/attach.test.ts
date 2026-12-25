import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { RpcErrorCode } from "@traycer/protocol/framework";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../../client";
import { createAccountReads } from "../../../settings/accountReads";
import { Refusal } from "../../writes";
import { attachToTeam } from "../attach";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  environments: vi.fn(),
  attach: vi.fn(),
}));
// The last is the post to the cloud; the others reach native modules.
vi.mock("../../../../native/iap", () => ({
  readIapKey: null,
  iapProxyToken: () => Promise.resolve(null),
}));
vi.mock("../../../create/creation", () => ({ request: mocks.request }));
vi.mock("../../../settings/machine/fleet", () => ({
  fleetOf: () => ({ environments: { value: mocks.environments } }),
}));
vi.mock("../../writes", () => ({ Refusal: class Refusal extends Error {} }));
vi.mock(
  "@traycer-clients/shared/host-client/task-environment-attachment",
  () => ({ attachTaskEnvironmentViaHttp: mocks.attach }),
);

/** What was asked and sent, in order. */
let done: string[] = [];
let signIn = new AbortController();
let token: string | null = "token";

beforeEach(() => {
  done = [];
  signIn = new AbortController();
  token = "token";
  mocks.request.mockReset().mockImplementation(() => {
    done.push("prepare");
    return Promise.resolve({});
  });
  mocks.environments.mockReset().mockResolvedValue([
    { environmentId: "env-own", ownerKind: "user", ownerId: "team" },
    { environmentId: "env-other", ownerKind: "organization", ownerId: "other" },
    { environmentId: "env-team", ownerKind: "organization", ownerId: "team" },
  ]);
  mocks.attach.mockReset().mockImplementation(() => {
    done.push("attach");
    return Promise.resolve({ kind: "ok" });
  });
});

const remote: NonNullable<ComputerClient["remote"]> = {
  session: { sendUnary: vi.fn() },
  streamClient: new FakeStreamClient(true),
  hostId: "own",
  userId: "user",
  signal: new AbortController().signal,
  unaryVersion: () => null,
  connection: {
    get: () => ({ state: "connected", since: 0, refusal: null }),
    subscribe: () => () => undefined,
    retry: () => undefined,
  },
};

const signedOut: ComputerClient = {
  account: null,
  pool: () => null,
  copies: () => null,
  name: "Computer",
  remote,
  tasks: () => Promise.resolve([]),
  chats: () => Promise.resolve([]),
  open: () => {
    throw new Error("No chat is opened here.");
  },
  dispose: () => undefined,
};

function signedIn(): ComputerClient {
  const reads = createAccountReads(
    "https://authn.example.test",
    () => token,
    signIn.signal,
  );
  return {
    ...signedOut,
    accountReads: {
      ...reads,
      server: {
        baseUrl: "https://server.example.test",
        proxyToken: () => Promise.resolve(null),
      },
    },
  };
}

const run = () => attachToTeam(signedIn(), signedOut, "task", "team");

function hostError(code: RpcErrorCode): HostRpcError {
  return new HostRpcError({
    code,
    message: "no",
    requestId: "request",
    method: "epic.attachEnvironment",
    fatalDetails: null,
  });
}

/** The message the person is refused with. */
async function refusal(attempt: Promise<void>): Promise<string> {
  const error: unknown = await attempt.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof Refusal)) throw new Error("Expected a Refusal");
  return error.message;
}

describe("attachToTeam", () => {
  it("asks the person's computer first, then attaches that team's environment", async () => {
    let answer = (): void => undefined;
    mocks.request.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          done.push("prepare");
          answer = resolve;
        }),
    );
    const attempt = run();
    await vi.waitFor(() => expect(done).toEqual(["prepare"]));
    expect(mocks.environments).not.toHaveBeenCalled();
    answer();
    await attempt;
    expect(done).toEqual(["prepare", "attach"]);
    expect(mocks.request).toHaveBeenCalledWith(
      remote,
      "epic.attachEnvironment",
      { epicId: "task" },
    );
    expect(mocks.attach).toHaveBeenCalledExactlyOnceWith(
      "https://server.example.test",
      "token",
      null,
      expect.anything(),
      { taskId: "task", environmentId: "env-team" },
    );
  });

  it.each<[string, () => Promise<void>]>([
    [
      "no computer of the person's own",
      () => attachToTeam(signedIn(), null, "task", "team"),
    ],
    [
      "an own computer that is not connected",
      () =>
        attachToTeam(
          signedIn(),
          { ...signedOut, remote: null },
          "task",
          "team",
        ),
    ],
    ["no account", () => attachToTeam(signedOut, signedOut, "task", "team")],
  ])("refuses and sends nothing with %s", async (_, attempt) => {
    await refusal(attempt());
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it("returns quietly when the computer doesn't serve the step", async () => {
    mocks.request.mockRejectedValue(hostError("E_HOST_UNSUPPORTED"));
    await expect(run()).resolves.toBeUndefined();
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ["the sign-in ends", () => signIn.abort()],
    [
      "there is no token left",
      () => {
        token = null;
      },
    ],
  ])("posts nothing when %s while the rest is asked", async (_, signOut) => {
    mocks.environments.mockImplementation(() => {
      signOut();
      return Promise.resolve([
        {
          environmentId: "env-team",
          ownerKind: "organization",
          ownerId: "team",
        },
      ]);
    });
    await refusal(run());
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it.each<[string, RpcErrorCode]>([
    ["a computer is needed", "E_COMPUTER_NEEDED"],
    ["the computer forbids it", "FORBIDDEN"],
    ["the task is still being set up", "E_SHARE_PENDING_BUSY"],
  ])("refuses and posts nothing when %s", async (_, code) => {
    mocks.request.mockRejectedValue(hostError(code));
    await refusal(run());
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it("tells a forbidden task apart from one still being set up", async () => {
    mocks.request.mockRejectedValue(hostError("FORBIDDEN"));
    const forbidden = await refusal(run());
    mocks.request.mockRejectedValue(hostError("E_SHARE_PENDING_BUSY"));
    expect(await refusal(run())).not.toBe(forbidden);
  });

  it("refuses a team it cannot find", async () => {
    await refusal(attachToTeam(signedIn(), signedOut, "task", "unknown"));
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it("refuses what the cloud turns down, naming a missing plan apart", async () => {
    mocks.attach.mockResolvedValue({ kind: "no_response" });
    const unanswered = await refusal(run());
    mocks.attach.mockResolvedValue({ kind: "team_plan_required" });
    expect(await refusal(run())).not.toBe(unanswered);
  });
});
