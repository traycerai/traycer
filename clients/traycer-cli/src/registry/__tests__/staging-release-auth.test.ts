import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_ERROR_CODES } from "../../runner/errors";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalToken = process.env.TRAYCER_STAGING_RELEASE_TOKEN;
const originalPath = process.env.PATH;
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const relocationDirs: string[] = [];

const AUTHN_BASE_URL = "https://authn.staging.test/authn";
const GRANT_URL = `${AUTHN_BASE_URL}/api/v3/hosts/release-grant`;
const CDN_URL = "https://releases.dev.traycer.ai/host/archive";
const MANAGED_MESSAGE =
  "Could not get this machine access to Traycer Staging releases. Try again.";
let managedHome: string | null = null;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("../../config");
  if (managedHome !== null) {
    rmSync(join(managedHome, "cli-auth-mode"), {
      recursive: true,
      force: true,
    });
    rmSync(join(managedHome, "identity"), { recursive: true, force: true });
    managedHome = null;
  }
  process.env.HOME = originalHome;
  process.env.USERPROFILE = originalUserProfile;
  for (const dir of relocationDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
  if (originalToken === undefined) {
    Reflect.deleteProperty(process.env, "TRAYCER_STAGING_RELEASE_TOKEN");
  } else {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = originalToken;
  }
  if (originalPath === undefined) {
    Reflect.deleteProperty(process.env, "PATH");
  } else {
    process.env.PATH = originalPath;
  }
});

async function loadRegistryFetch(environment: "production" | "staging") {
  vi.doMock("../../config", () => ({
    config: {
      environment,
      releaseRepo: "traycerai/traycer-internal",
      authnBaseUrl: AUTHN_BASE_URL,
    },
    configuredReleaseRepo: () => "traycerai/traycer-internal",
  }));
  return (await import("../staging-release-auth")).registryFetch;
}

/**
 * Moves the Traycer data root off `<HOME>/.traycer` through the real location
 * record, under a fresh HOME so the data-root cache resolves it again.
 */
function relocateDataRoot(): string {
  const home = mkdtempSync(join(tmpdir(), "traycer-relocated-home-"));
  const root = mkdtempSync(join(tmpdir(), "traycer-relocated-root-"));
  relocationDirs.push(home, root);
  mkdirSync(join(home, ".traycer-bootstrap"));
  writeFileSync(
    join(home, ".traycer-bootstrap", "location.json"),
    JSON.stringify({ version: 1, generation: 1, root, migrationId: null }),
    "utf8",
  );
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  return root;
}

type ModeMarker = "managed" | "unreadable";
type CredentialFile = "device-credentials.json" | "team-credential.json";

/** The staging host data directory this CLI reads, under the test's HOME. */
async function stagingHostHome(): Promise<string> {
  const { hostHomeDir } = await import("../../store/paths");
  managedHome = hostHomeDir("staging");
  mkdirSync(managedHome, { recursive: true });
  return managedHome;
}

async function markMachine(mode: ModeMarker): Promise<void> {
  const home = await stagingHostHome();
  const marker = join(home, "cli-auth-mode");
  if (mode === "managed") writeFileSync(marker, "managed\n", "utf8");
  else mkdirSync(marker);
}

function hostToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none", typ: "JWT" })}.${part({ aud: "host", hostId: "host-1", familyId: "family-1", ...claims })}.c2ln`;
}

async function storeCredential(
  file: CredentialFile,
  claims: Record<string, unknown>,
  refreshToken: string | null,
): Promise<string> {
  const directory = join(await stagingHostHome(), "identity");
  mkdirSync(directory, { recursive: true });
  const token = hostToken(claims);
  writeFileSync(
    join(directory, file),
    JSON.stringify({ token, refreshToken }),
    "utf8",
  );
  return token;
}

function inAnHour(): number {
  return Math.floor(Date.now() / 1000) + 3600;
}

function grantCookie(expires: number): string {
  return `Cloud-CDN-Cookie=URLPrefix=abc:Expires=${expires}:KeyName=test:Signature=sig`;
}

async function rejection(request: Promise<unknown>): Promise<unknown> {
  try {
    await request;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

function expectManagedRefusal(error: unknown): void {
  expect(error).toMatchObject({
    code: CLI_ERROR_CODES.RELEASE_AUTHENTICATION_REQUIRED,
    message: MANAGED_MESSAGE,
  });
}

describe("registryFetch staging authentication", () => {
  it("passes non-staging requests through to fetch untouched", async () => {
    const fetch = vi.fn(
      async (input: string | URL | Request, init: RequestInit | undefined) => {
        expect(input).toBe("https://example.test/manifest");
        expect(init).toEqual({ method: "GET" });
        return new Response("ok", { status: 200 });
      },
    );
    vi.stubGlobal("fetch", fetch);
    const registryFetch = await loadRegistryFetch("production");
    await expect(
      registryFetch("https://example.test/manifest", { method: "GET" }),
    ).resolves.toHaveProperty("status", 200);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("renews a rejected cookie by fresh private asset ID and resumes the same CDN range", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "registry-token";
    const registryFetch = await loadRegistryFetch("staging");
    const cdn = "https://releases.dev.traycer.ai/host/archive";
    const api =
      "https://api.github.com/repos/traycerai/traycer-internal/releases";
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const cookie = (id: number) =>
      `Cloud-CDN-Cookie=URLPrefix=abc:Expires=${expires + id}:KeyName=test:Signature=sig`;
    const seen: Array<string | null> = [];
    let generation = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        if (url === cdn) {
          expect(init.redirect).toBe("error");
          expect(headers.has("authorization")).toBe(false);
          expect(headers.get("range")).toBe("bytes=512-");
          seen.push(headers.get("cookie"));
          const status = seen.length === 1 || seen.length === 3 ? 403 : 206;
          return new Response(null, { status });
        }
        expect(headers.get("cookie")).toBeNull();
        expect(headers.get("authorization")).toBe("token registry-token");
        if (url === api + "/tags/staging-cdn-grants") {
          generation += 1;
          const assets = [0, generation].map((id) => ({
            id: 100 + id,
            name: `grant-${expires + id}.json`,
            state: "uploaded",
          }));
          return Response.json({ assets });
        }
        expect(url).toBe(api + "/assets/" + (100 + generation));
        return Response.json({
          cookie: cookie(generation),
          expires: expires + generation,
        });
      }),
    );
    for (let i = 0; i < 3; i++) {
      const response = await registryFetch(cdn, {
        headers: {
          range: "bytes=512-",
          authorization: "other",
          cookie: "unrelated",
        },
      });
      expect(response.status).toBe(206);
    }
    expect(seen).toEqual([null, cookie(1), cookie(1), cookie(2), cookie(2)]);
    expect(generation).toBe(2);
  });

  it("refuses an expired grant without sending it to the CDN", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "registry-token";
    const registryFetch = await loadRegistryFetch("staging");
    const expires = Math.floor(Date.now() / 1000) - 1;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(
        Response.json({
          assets: [
            { id: 42, name: `grant-${expires}.json`, state: "uploaded" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          expires,
          cookie: `Cloud-CDN-Cookie=URLPrefix=abc:Expires=${expires}:KeyName=test:Signature=expired`,
        }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(
      registryFetch(
        "https://releases.dev.traycer.ai/cli/versions.signed.json",
        {},
      ),
    ).rejects.toThrow("Invalid or expired staging CDN grant");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("uses public staging without looking up a grant", async () => {
    const registryFetch = await loadRegistryFetch("staging");
    const fetch = vi.fn(async () => new Response("public"));
    vi.stubGlobal("fetch", fetch);
    const response = await registryFetch(
      "https://releases.dev.traycer.ai/host/feed",
      {},
    );
    expect(await response.text()).toBe("public");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("maps missing staging credentials to E_RELEASE_AUTHENTICATION_REQUIRED", async () => {
    Reflect.deleteProperty(process.env, "TRAYCER_STAGING_RELEASE_TOKEN");
    process.env.PATH = "/path/that/does/not/exist";
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "win32",
    });
    const registryFetch = await loadRegistryFetch("staging");
    let thrown: unknown;
    try {
      await registryFetch(
        "https://api.github.com/repos/traycerai/traycer-internal/releases",
        {},
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: CLI_ERROR_CODES.RELEASE_AUTHENTICATION_REQUIRED,
      message: expect.stringContaining(
        "Set TRAYCER_STAGING_RELEASE_TOKEN or sign in with GitHub CLI (gh auth login).",
      ),
    });
  });

  it("resolves staging browser download URLs through the tag listing and API asset", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "registry-token";
    const registryFetch = await loadRegistryFetch("staging");
    const calls: Array<{
      url: string;
      method: string;
      accept: string | null;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const headers = new Headers(init?.headers);
        const url = typeof input === "string" ? input : input.toString();
        calls.push({
          url,
          method: init?.method ?? "GET",
          accept: headers.get("accept"),
        });
        if (calls.length === 1) {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  name: "versions.json",
                  url: "https://api.github.com/repos/traycerai/traycer-internal/releases/assets/17",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 200 });
      }),
    );
    const response = await registryFetch(
      "https://github.com/traycerai/traycer-internal/releases/download/host-v1.2.3/versions.json",
      {},
    );
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        url: "https://api.github.com/repos/traycerai/traycer-internal/releases/tags/host-v1.2.3",
        method: "GET",
        accept: "application/vnd.github+json",
      },
      {
        url: "https://api.github.com/repos/traycerai/traycer-internal/releases/assets/17",
        method: "GET",
        accept: "application/octet-stream",
      },
    ]);
  });
});

describe("registryFetch on a managed host", () => {
  it("renews a cached cookie the CDN rejects from authn under a relocated data root", async () => {
    const root = relocateDataRoot();
    await markMachine("managed");
    const token = await storeCredential(
      "device-credentials.json",
      {
        id: "user-1",
        exp: inAnHour(),
      },
      null,
    );
    expect(managedHome?.startsWith(root)).toBe(true);
    const first = inAnHour();
    const grants = [first, first + 1];
    const registryFetch = await loadRegistryFetch("staging");
    const cdnCookies: Array<string | null> = [];
    const authnCalls: Array<{
      authorization: string | null;
      redirect: string;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        if (url === GRANT_URL) {
          authnCalls.push({
            authorization: headers.get("authorization"),
            redirect: String(init.redirect),
          });
          const expires = grants[authnCalls.length - 1];
          return Response.json({ expires, cookie: grantCookie(expires) });
        }
        expect(url).toBe(CDN_URL);
        expect(headers.has("authorization")).toBe(false);
        expect(headers.get("range")).toBe("bytes=512-");
        cdnCookies.push(headers.get("cookie"));
        const rejected = cdnCookies.length === 1 || cdnCookies.length === 3;
        return new Response(null, { status: rejected ? 403 : 206 });
      }),
    );
    for (let i = 0; i < 3; i++) {
      const response = await registryFetch(CDN_URL, {
        headers: { range: "bytes=512-" },
      });
      expect(response.status).toBe(206);
    }
    const sent = { authorization: `Bearer ${token}`, redirect: "error" };
    expect(authnCalls).toEqual([sent, sent]);
    expect(cdnCookies).toEqual([
      null,
      grantCookie(first),
      grantCookie(first),
      grantCookie(first + 1),
      grantCookie(first + 1),
    ]);
  });

  it.each<{
    name: string;
    refreshToken: string | null;
    authn: (() => Promise<Response>) | null;
  }>([
    {
      name: "authn 404",
      refreshToken: null,
      authn: async () => new Response(null, { status: 404 }),
    },
    {
      name: "a network error",
      refreshToken: null,
      authn: async () => {
        throw new TypeError("fetch failed");
      },
    },
    {
      name: "an invalid grant body",
      refreshToken: null,
      authn: async () => Response.json({ expires: inAnHour(), cookie: "nope" }),
    },
    {
      name: "only an owner-minted credential",
      refreshToken: "refresh-1",
      authn: null,
    },
  ])(
    "refuses with the managed message after $name",
    async ({ refreshToken, authn }) => {
      await markMachine("managed");
      await storeCredential(
        "device-credentials.json",
        { id: "user-1", exp: inAnHour() },
        refreshToken,
      );
      const registryFetch = await loadRegistryFetch("staging");
      const urls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          urls.push(url);
          if (url === CDN_URL) return new Response(null, { status: 403 });
          if (authn === null)
            throw new Error("authn called without a machine credential");
          return authn();
        }),
      );
      expectManagedRefusal(await rejection(registryFetch(CDN_URL, {})));
      expect(urls).toEqual(authn === null ? [CDN_URL] : [CDN_URL, GRANT_URL]);
    },
  );

  it("sends an unexpired team credential and skips an expired device token", async () => {
    await markMachine("managed");
    await storeCredential(
      "device-credentials.json",
      {
        id: "user-1",
        exp: Math.floor(Date.now() / 1000) - 1,
      },
      null,
    );
    const teamToken = await storeCredential(
      "team-credential.json",
      {
        principal: "team",
        teamId: "team-1",
        exp: inAnHour(),
      },
      null,
    );
    const expires = inAnHour();
    const registryFetch = await loadRegistryFetch("staging");
    const sent: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url === CDN_URL) {
          const cookie = new Headers(init.headers).get("cookie");
          return new Response(null, { status: cookie === null ? 403 : 200 });
        }
        sent.push(new Headers(init.headers).get("authorization"));
        return Response.json({ expires, cookie: grantCookie(expires) });
      }),
    );
    await expect(registryFetch(CDN_URL, {})).resolves.toHaveProperty(
      "status",
      200,
    );
    expect(sent).toEqual([`Bearer ${teamToken}`]);
  });

  it("refuses without any request when the mode marker cannot be read", async () => {
    await markMachine("unreadable");
    await storeCredential(
      "device-credentials.json",
      {
        id: "user-1",
        exp: inAnHour(),
      },
      null,
    );
    const registryFetch = await loadRegistryFetch("staging");
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expectManagedRefusal(await rejection(registryFetch(CDN_URL, {})));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a GitHub mirror URL without using a GitHub credential", async () => {
    await markMachine("managed");
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "synthetic-github-token";
    const registryFetch = await loadRegistryFetch("staging");
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expectManagedRefusal(
      await rejection(
        registryFetch(
          "https://github.com/traycerai/traycer-internal/releases/download/host-v1.2.3/versions.json",
          {},
        ),
      ),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  /** A managed fetchText on the CDN URL whose authn call settles only by its own signal. */
  async function fetchTextWithStalledAuthn() {
    await markMachine("managed");
    await storeCredential(
      "device-credentials.json",
      { id: "user-1", exp: inAnHour() },
      null,
    );
    await loadRegistryFetch("staging");
    const { fetchText } = await import("../fetch-resource");
    let authnCalled: () => void = () => {};
    const authnStarted = new Promise<void>((resolve) => {
      authnCalled = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url === CDN_URL) return new Response(null, { status: 403 });
        authnCalled();
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        });
      }),
    );
    return { fetchText, authnStarted };
  }

  it("reports an authn call stalled past the fetchText watchdog as the managed refusal", async () => {
    const { fetchText, authnStarted } = await fetchTextWithStalledAuthn();
    vi.useFakeTimers();
    const outcome = rejection(
      fetchText(CDN_URL, { signal: null, onHeartbeat: null }),
    );
    await authnStarted;
    await vi.advanceTimersByTimeAsync(10_000);
    expectManagedRefusal(await outcome);
    expect(fetch).toHaveBeenCalledTimes(2); // One CDN request and one grant.
  });

  it("reports the caller's cancellation during the authn call as a cancellation", async () => {
    const { fetchText, authnStarted } = await fetchTextWithStalledAuthn();
    const caller = new AbortController();
    const outcome = rejection(
      fetchText(CDN_URL, { signal: caller.signal, onHeartbeat: null }),
    );
    await authnStarted;
    caller.abort(new Error("operation cancelled"));
    expect(await outcome).toMatchObject({
      code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
      message: `host registry: GET ${CDN_URL} failed: operation cancelled`,
    });
  });
});
