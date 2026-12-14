/**
 * `readManagedActor`: the account a machine's managed door confirms for the
 * stored credential, over a synthetic credential file and a stubbed door. It
 * fails closed on anything the door does not vouch for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MANAGED_CLI_HOST_HEADER,
  MANAGED_CLI_WAITING,
  MANAGED_CLI_WAITING_HEADER,
} from "@traycer/protocol/host/managed-cli-auth";
import { CLI_ERROR_CODES } from "../../runner/errors";
import {
  managedUnavailable,
  managedWaiting,
  readManagedActor,
} from "../managed-host-auth";

const home = vi.hoisted(() => ({ current: "" }));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, hostHomeDir: () => home.current };
});

const HOST_ID = "host-1";
const ENDPOINT = { hostId: HOST_ID, websocketUrl: "ws://127.0.0.1:9/rpc" };
const OWNER = "user-owner-1";
const TEAM = "team-1";
const ENVIRONMENT = "env-team-1";

function segment(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function storeCredential(
  filename: "device-credentials.json" | "team-credential.json",
  claims: object,
): Promise<void> {
  const token = `${segment({ alg: "none" })}.${segment({
    aud: "host",
    hostId: HOST_ID,
    exp: Math.floor(Date.now() / 1000) + 3_600,
    ...claims,
  })}.signature`;
  const directory = join(home.current, "identity");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, filename),
    JSON.stringify({ token, refreshToken: null }),
  );
}

const ownerCredential = () =>
  storeCredential("device-credentials.json", { id: OWNER });
const teamCredential = (environmentId: string | undefined) =>
  storeCredential("team-credential.json", {
    principal: "team",
    teamId: TEAM,
    ...(environmentId === undefined ? {} : { environmentId }),
  });

const ownerAccount = {
  kind: "user",
  id: OWNER,
  label: OWNER,
  user: { id: OWNER, email: "owner@example.test", name: "Owner" },
  authnBaseUrl: "https://authn.example.test",
};
const teamAccount = { kind: "team", id: TEAM, label: TEAM };

const fetchMock = vi.fn<typeof fetch>();

/** The door's probe answers as the host's own; `account` answers the identity read. */
function doorAnswers(account: () => Response | Promise<Response>): void {
  fetchMock.mockImplementation(async (_url, init) =>
    init?.method === "HEAD"
      ? new Response(null, {
          status: 204,
          headers: { [MANAGED_CLI_HOST_HEADER]: HOST_ID },
        })
      : account(),
  );
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200 });

function accountReads(): number {
  return fetchMock.mock.calls.filter(([, init]) => init?.method !== "HEAD")
    .length;
}

beforeEach(async () => {
  home.current = await mkdtemp(join(tmpdir(), "managed-actor-"));
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(home.current, { recursive: true, force: true });
});

describe("readManagedActor", () => {
  it("names a person's machine's owner when the door confirms the same account, asking with the stored bearer", async () => {
    await ownerCredential();
    doorAnswers(() => json(ownerAccount));

    await expect(readManagedActor(ENDPOINT, null)).resolves.toEqual({
      kind: "user",
      userId: OWNER,
    });
    const read = fetchMock.mock.calls.find(
      ([, init]) => init?.method !== "HEAD",
    );
    expect(String(read?.[0])).toBe("http://127.0.0.1:9/cli-auth/v1");
    expect(new Headers(read?.[1]?.headers).get("authorization")).toMatch(
      /^Bearer \S+\.\S+\.signature$/,
    );
  });

  it("names a team machine's environment when the door confirms the team", async () => {
    await teamCredential(ENVIRONMENT);
    doorAnswers(() => json(teamAccount));

    await expect(readManagedActor(ENDPOINT, null)).resolves.toEqual({
      kind: "team",
      userId: ENVIRONMENT,
    });
  });

  it("refuses a team credential that names no environment before any read", async () => {
    await teamCredential(undefined);
    doorAnswers(() => json(teamAccount));

    await expect(readManagedActor(ENDPOINT, null)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
    });
    expect(accountReads()).toBe(0);
  });

  it.each([
    ["another user", { ...ownerAccount, id: "user-other-1" }],
    [
      "a user whose profile names another id",
      { ...ownerAccount, user: { ...ownerAccount.user, id: "user-other-1" } },
    ],
    ["a team where a user is stored", teamAccount],
  ])("fails closed when the door confirms %s", async (_name, body) => {
    await ownerCredential();
    doorAnswers(() => json(body));

    await expect(readManagedActor(ENDPOINT, null)).rejects.toEqual(
      managedUnavailable(false),
    );
  });

  it("fails closed when a team is stored and the door confirms a user", async () => {
    await teamCredential(ENVIRONMENT);
    doorAnswers(() => json(ownerAccount));

    await expect(readManagedActor(ENDPOINT, null)).rejects.toEqual(
      managedUnavailable(false),
    );
  });

  it("waits, as a retryable state, when the door answers 503 with the waiting header", async () => {
    await ownerCredential();
    doorAnswers(
      () =>
        new Response(null, {
          status: 503,
          headers: { [MANAGED_CLI_WAITING_HEADER]: "1" },
        }),
    );

    const refusal = await readManagedActor(ENDPOINT, null).then(
      () => null,
      (error: unknown) => error,
    );

    expect(refusal).toEqual(managedWaiting());
    expect(refusal).toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      message: MANAGED_CLI_WAITING,
    });
  });

  it.each([
    [
      "a 503 without the waiting header",
      () => new Response(null, { status: 503 }),
    ],
    ["a 500", () => new Response(null, { status: 500 })],
    [
      "a body that is not JSON",
      () => new Response("not json", { status: 200 }),
    ],
    [
      "a network failure",
      () => {
        throw new TypeError("network down");
      },
    ],
  ])("fails as retryable on %s", async (_name, answer) => {
    await ownerCredential();
    doorAnswers(answer);

    await expect(readManagedActor(ENDPOINT, null)).rejects.toEqual(
      managedUnavailable(true),
    );
  });

  it.each([401, 403, 404])("fails as not retryable on a %s", async (status) => {
    await ownerCredential();
    doorAnswers(() => new Response(null, { status }));

    await expect(readManagedActor(ENDPOINT, null)).rejects.toEqual(
      managedUnavailable(false),
    );
  });
});
