import { describe, expect, it } from "vitest";
import {
  closeGithubAccounts,
  connectGithubAccount,
  GithubAccountRefused,
  readGithubAccounts,
  readGithubRepositoryNames,
  readGithubRepositoryReach,
  readGithubUnlinkLoss,
  unlinkGithubSignIn,
} from "../configuration-github-accounts";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const VERSION = "a".repeat(64);
const BASE = "/api/v3/environments/team%20a/connector-installs/github";
const CAPABILITIES_HEADER = "x-traycer-host-capabilities";

const account = {
  installationId: "42",
  accountLogin: "octo-org",
  accountType: "Organization",
  repositorySelection: "selected",
  repositoryCount: 3,
  state: "available",
  linkId: null,
  manageUrl:
    "https://github.com/organizations/octo-org/settings/installations/42",
  alsoIn: ["Staging"],
} as const;
const connected = {
  kind: "connected",
  actionSnapshot: { tools: null, install: null },
  githubLink: {
    linkId: "3d9f1d7e-2bd3-4fe0-a2bb-baa594c0f4b3",
    ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
    revision: 1,
    installKey: `github:${"b".repeat(64)}`,
  },
} as const;
const loss = {
  login: "octocat",
  accounts: ["octo-org"],
  partial: [],
  requests: [],
  recognition: true,
} as const;

const signal = (): AbortSignal => new AbortController().signal;

const operations = [
  {
    name: "the account list",
    method: "GET",
    path: `${BASE}/accounts`,
    body: null,
    answer: { login: "octocat", version: VERSION, accounts: [account] },
    run: (cloud: EnvironmentCloud) =>
      readGithubAccounts(cloud, "team a", signal()),
    result: { login: "octocat", version: VERSION, accounts: [account] },
  },
  {
    name: "an account's repository names",
    method: "GET",
    path: `${BASE}/accounts/4%2F2/repositories`,
    body: null,
    answer: { names: ["web"], more: false, manageUrl: null, alsoIn: [] },
    run: (cloud: EnvironmentCloud) =>
      readGithubRepositoryNames(cloud, "team a", "4/2", signal()),
    result: { names: ["web"], more: false, manageUrl: null, alsoIn: [] },
  },
  {
    name: "whether bots reach a repository",
    method: "GET",
    path: `${BASE}/reach/ac%2Fme/bill%20ing`,
    body: null,
    answer: { reached: true, futureField: "ignored" },
    run: (cloud: EnvironmentCloud) =>
      readGithubRepositoryReach(
        cloud,
        "team a",
        { owner: "ac/me", name: "bill ing" },
        signal(),
      ),
    result: { reached: true },
  },
  {
    name: "what Unlink ends",
    method: "GET",
    path: `${BASE}/sign-in/loss`,
    body: null,
    answer: loss,
    run: (cloud: EnvironmentCloud) => readGithubUnlinkLoss(cloud, "team a"),
    result: loss,
  },
  {
    name: "Connect",
    method: "POST",
    path: `${BASE}/accounts/connect`,
    body: { installationId: "42", version: VERSION },
    answer: connected,
    run: (cloud: EnvironmentCloud) =>
      connectGithubAccount(cloud, "team a", {
        installationId: "42",
        version: VERSION,
      }),
    result: connected,
  },
  {
    name: "closing the list",
    method: "POST",
    path: `${BASE}/accounts/close`,
    body: { version: VERSION },
    answer: {},
    run: (cloud: EnvironmentCloud) =>
      closeGithubAccounts(cloud, "team a", VERSION),
    result: undefined,
  },
  {
    name: "Unlink",
    method: "POST",
    path: `${BASE}/sign-in/unlink`,
    body: { version: VERSION },
    answer: { status: "unlinked" },
    run: (cloud: EnvironmentCloud) =>
      unlinkGithubSignIn(cloud, "team a", VERSION),
    result: undefined,
  },
] as const;

function answering(
  status: number,
  body: unknown,
): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  return {
    cloud: {
      ...createEnvironmentCloud("fixture bearer"),
      transport: async (request) => {
        requests.push(request);
        return { status, text: JSON.stringify(body) };
      },
    },
    requests,
  };
}

describe("GitHub account requests", () => {
  it.each(operations)(
    "sends $name to its route with both GitHub capabilities",
    async ({ method, path, body, answer, run, result }) => {
      const { cloud, requests } = answering(200, answer);

      await expect(run(cloud)).resolves.toEqual(result);

      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe(method);
      expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
        path,
      );
      expect(requests[0]?.body ?? null).toEqual(body);
      expect(requests[0]?.headers[CAPABILITIES_HEADER]).toBe(
        "github-connect,github-account-list",
      );
    },
  );

  it.each([
    { status: 409, code: "revision_conflict", kind: "invalid" },
    { status: 409, code: "github_owner_required", kind: "invalid" },
    { status: 503, code: "broker_unavailable", kind: "unavailable" },
    { status: 403, code: "a_later_code", kind: "forbidden" },
  ])("keeps the code $code of a refusal", async ({ status, code, kind }) => {
    const { cloud } = answering(status, { code });

    const failure = await connectGithubAccount(cloud, "team a", {
      installationId: "42",
      version: VERSION,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(GithubAccountRefused);
    expect(failure).toMatchObject({
      code,
      kind,
      message: SETTINGS_REFUSED_MESSAGE,
    });
  });

  it("reports a failure without a code by its status alone", async () => {
    const { cloud } = answering(500, {});

    const failure = await readGithubAccounts(cloud, "team a", signal()).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).not.toBeInstanceOf(GithubAccountRefused);
    expect(failure).toMatchObject({ kind: "unavailable" });
  });

  it("drops an answer that arrives after its sign-in ended", async () => {
    let signedIn = true;
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("fixture bearer"),
      onOriginSignIn: () => signedIn,
      transport: async () => {
        signedIn = false;
        return { status: 200, text: JSON.stringify(connected) };
      },
    };

    await expect(
      connectGithubAccount(cloud, "team a", {
        installationId: "42",
        version: VERSION,
      }),
    ).rejects.toMatchObject({ kind: "no_response" });
  });

  it("sends nothing for a version no read gave out", async () => {
    const { cloud, requests } = answering(200, {});

    await expect(
      closeGithubAccounts(cloud, "team a", "stale"),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(0);
  });
});
