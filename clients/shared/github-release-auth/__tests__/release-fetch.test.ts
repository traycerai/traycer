import type { CliAuthMode } from "@traycer/protocol/config/managed-cli-auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReleaseFetch, ReleaseAuthRequiredError } from "../release-fetch";
import { clearGitHubReleaseListingCache } from "..";
import { discardStagingCdnGrant, RegistryWatchdogAbort } from "../staging-cdn";
import { STAGING_RELEASE_TOKEN_ENV } from "../types";

const REPO = "traycerai/traycer-internal";
const AUTHN_BASE_URL = "https://authn.staging.test/authn";
const GRANT_URL = `${AUTHN_BASE_URL}/api/v3/hosts/release-grant`;
const CDN_URL = "https://releases.dev.traycer.ai/host/archive";
const GITHUB_URL = `https://github.com/${REPO}/releases/download/host-v1.2.3/versions.json`;
const API = `https://api.github.com/repos/${REPO}/releases`;
const FAKE_GITHUB_TOKEN = "fake-github-token";
const FAKE_HOST_TOKEN = "fake-host-token";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalToken = process.env[STAGING_RELEASE_TOKEN_ENV];
const originalPath = process.env.PATH;

interface Recorded {
  readonly url: string;
  readonly authorization: string | null;
  readonly cookie: string | null;
  readonly redirect: RequestRedirect | undefined;
}

function grantCookie(expires: number): string {
  return `Cloud-CDN-Cookie=URLPrefix=abc:Expires=${expires}:KeyName=test:Signature=sig`;
}

function inAnHour(): number {
  return Math.floor(Date.now() / 1000) + 3600;
}

function stubFetch(
  answer: (url: string, init: RequestInit) => Response,
): Recorded[] {
  const seen: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      seen.push({
        url,
        authorization: headers.get("authorization"),
        cookie: headers.get("cookie"),
        redirect: init.redirect,
      });
      return answer(url, init);
    }),
  );
  return seen;
}

function staging(
  mode: CliAuthMode,
  hostToken: string | null,
  releaseRepo: string,
) {
  const readManagedHostToken = vi.fn(async () => hostToken);
  const releaseFetch = createReleaseFetch({
    environment: "staging",
    releaseRepo,
    authnBaseUrl: AUTHN_BASE_URL,
    readAuthMode: () => mode,
    readManagedHostToken,
  });
  return { releaseFetch, readManagedHostToken };
}

async function rejection(request: Promise<unknown>): Promise<unknown> {
  try {
    await request;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

function expectRefusal(error: unknown, managed: boolean): void {
  expect(error).toBeInstanceOf(ReleaseAuthRequiredError);
  expect(error).toMatchObject({ managed });
}

beforeEach(() => {
  discardStagingCdnGrant();
  clearGitHubReleaseListingCache();
});

afterEach(() => {
  discardStagingCdnGrant();
  clearGitHubReleaseListingCache();
  vi.unstubAllGlobals();
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
  if (originalToken === undefined) {
    Reflect.deleteProperty(process.env, STAGING_RELEASE_TOKEN_ENV);
  } else {
    process.env[STAGING_RELEASE_TOKEN_ENV] = originalToken;
  }
  if (originalPath === undefined) {
    Reflect.deleteProperty(process.env, "PATH");
  } else {
    process.env.PATH = originalPath;
  }
});

describe("createReleaseFetch", () => {
  it("passes a production request to the global fetch untouched", async () => {
    const init = { method: "GET" };
    const fetch = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetch);
    const readAuthMode = vi.fn((): CliAuthMode => "managed");
    const readManagedHostToken = vi.fn(async () => FAKE_HOST_TOKEN);
    const releaseFetch = createReleaseFetch({
      environment: "production",
      releaseRepo: REPO,
      authnBaseUrl: AUTHN_BASE_URL,
      readAuthMode,
      readManagedHostToken,
    });
    await releaseFetch("https://example.test/manifest", init);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://example.test/manifest",
      init,
    );
    expect(readAuthMode).not.toHaveBeenCalled();
    expect(readManagedHostToken).not.toHaveBeenCalled();
  });

  it("refuses as managed, sending nothing, when the mode marker is unreadable", async () => {
    const seen = stubFetch(() => new Response(null, { status: 200 }));
    const { releaseFetch } = staging("unreadable", FAKE_HOST_TOKEN, REPO);
    expectRefusal(await rejection(releaseFetch(CDN_URL, {})), true);
    expect(seen).toEqual([]);
  });

  it("refuses an invalid release repository on an interactive machine without sending", async () => {
    const seen = stubFetch(() => new Response(null, { status: 200 }));
    const { releaseFetch } = staging("interactive", null, "not-a-repo");
    const error = await rejection(releaseFetch(CDN_URL, {}));
    expectRefusal(error, false);
    expect(seen).toEqual([]);
  });

  it("refuses a managed machine's non-CDN origin without using the GitHub token", async () => {
    process.env[STAGING_RELEASE_TOKEN_ENV] = FAKE_GITHUB_TOKEN;
    const seen = stubFetch(() => new Response(null, { status: 200 }));
    const { releaseFetch, readManagedHostToken } = staging(
      "managed",
      FAKE_HOST_TOKEN,
      REPO,
    );
    expectRefusal(await rejection(releaseFetch(GITHUB_URL, {})), true);
    expect(seen).toEqual([]);
    expect(readManagedHostToken).not.toHaveBeenCalled();
  });

  it("reads the CDN on a managed machine with an authn grant and no GitHub credential", async () => {
    process.env[STAGING_RELEASE_TOKEN_ENV] = FAKE_GITHUB_TOKEN;
    const expires = inAnHour();
    const seen = stubFetch((url) => {
      if (url === GRANT_URL)
        return Response.json({ expires, cookie: grantCookie(expires) });
      return new Response(null, { status: seen.length === 1 ? 403 : 200 });
    });
    const { releaseFetch } = staging("managed", FAKE_HOST_TOKEN, REPO);
    const response = await releaseFetch(CDN_URL, {
      headers: { authorization: "other" },
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual([
      { url: CDN_URL, authorization: null, cookie: null, redirect: "error" },
      {
        url: GRANT_URL,
        authorization: `Bearer ${FAKE_HOST_TOKEN}`,
        cookie: null,
        redirect: "error",
      },
      {
        url: CDN_URL,
        authorization: null,
        cookie: grantCookie(expires),
        redirect: "error",
      },
    ]);
  });

  it("refuses as managed without calling authn when there is no host token", async () => {
    const seen = stubFetch(() => new Response(null, { status: 403 }));
    const { releaseFetch, readManagedHostToken } = staging(
      "managed",
      null,
      REPO,
    );
    expectRefusal(await rejection(releaseFetch(CDN_URL, {})), true);
    expect(readManagedHostToken).toHaveBeenCalledTimes(1);
    expect(seen.map(({ url }) => url)).toEqual([CDN_URL]);
  });

  it("resolves an interactive GitHub release URL through the tag listing and API asset", async () => {
    process.env[STAGING_RELEASE_TOKEN_ENV] = FAKE_GITHUB_TOKEN;
    const seen = stubFetch((url) =>
      url === `${API}/tags/host-v1.2.3`
        ? Response.json({
            assets: [{ name: "versions.json", url: `${API}/assets/17` }],
          })
        : new Response("{}", { status: 200 }),
    );
    const { releaseFetch, readManagedHostToken } = staging(
      "interactive",
      null,
      REPO,
    );
    const response = await releaseFetch(GITHUB_URL, {});
    expect(response.status).toBe(200);
    expect(seen.map(({ url, authorization }) => [url, authorization])).toEqual([
      [`${API}/tags/host-v1.2.3`, `token ${FAKE_GITHUB_TOKEN}`],
      [`${API}/assets/17`, `token ${FAKE_GITHUB_TOKEN}`],
    ]);
    expect(readManagedHostToken).not.toHaveBeenCalled();
  });

  it("holds one GitHub credential lease for the life of one created fetch", async () => {
    const first = "fake-github-token-first";
    process.env[STAGING_RELEASE_TOKEN_ENV] = first;
    const seen = stubFetch((url) =>
      url.includes("/tags/")
        ? Response.json({
            assets: [{ name: "versions.json", url: `${API}/assets/17` }],
          })
        : new Response("{}", { status: 200 }),
    );
    const { releaseFetch } = staging("interactive", null, REPO);
    const download = (tag: string) =>
      `https://github.com/${REPO}/releases/download/${tag}/versions.json`;
    await releaseFetch(download("host-v1.0.0"), {});
    process.env[STAGING_RELEASE_TOKEN_ENV] = "fake-github-token-second";
    await releaseFetch(download("host-v2.0.0"), {});
    expect(seen.map(({ url, authorization }) => [url, authorization])).toEqual([
      [`${API}/tags/host-v1.0.0`, `token ${first}`],
      [`${API}/assets/17`, `token ${first}`],
      [`${API}/tags/host-v2.0.0`, `token ${first}`],
      [`${API}/assets/17`, `token ${first}`],
    ]);
  });

  it("refuses an interactive machine with no GitHub credential as not managed", async () => {
    Reflect.deleteProperty(process.env, STAGING_RELEASE_TOKEN_ENV);
    process.env.PATH = "/path/that/does/not/exist";
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "win32",
    });
    const seen = stubFetch(() => new Response(null, { status: 200 }));
    const { releaseFetch } = staging("interactive", null, REPO);
    const error = await rejection(releaseFetch(GITHUB_URL, {}));
    expectRefusal(error, false);
    expect(seen).toEqual([]);
  });

  it("coalesces concurrent staging CDN 403 grant refreshes into a single grant lookup", async () => {
    const expires = inAnHour();
    const cookie = grantCookie(expires);
    let grantLookups = 0;
    const grantStarted = Promise.withResolvers<void>();
    const grantGate = Promise.withResolvers<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        if (url === GRANT_URL) {
          grantLookups += 1;
          grantStarted.resolve();
          await grantGate.promise;
          return Response.json({ expires, cookie });
        }
        if (headers.get("cookie") === cookie) {
          return new Response("ok", { status: 200 });
        }
        return new Response(null, { status: 403 });
      }),
    );
    const { releaseFetch } = staging("managed", FAKE_HOST_TOKEN, REPO);
    const urls = [
      `${CDN_URL}/descriptor.json`,
      `${CDN_URL}/descriptor.json.minisig`,
      `${CDN_URL}/descriptor.json.minisig.mldsa`,
    ];
    const pending = Promise.all(urls.map((url) => releaseFetch(url, {})));
    await grantStarted.promise;
    grantGate.resolve();
    const responses = await pending;
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    expect(grantLookups).toBe(1);
  });

  it.each(["watchdog", "caller"])(
    "keeps the shared managed grant alive when the first waiter stops (%s)",
    async (cause) => {
      const expires = inAnHour();
      const cookie = grantCookie(expires);
      const started = Promise.withResolvers<AbortSignal>();
      const release = Promise.withResolvers<void>();
      const { releaseFetch, readManagedHostToken } = staging(
        "managed",
        FAKE_HOST_TOKEN,
        REPO,
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          if (url === GRANT_URL) {
            if (!init.signal) throw new Error("Expected a grant signal");
            started.resolve(init.signal);
            await release.promise;
            return Response.json({ expires, cookie });
          }
          return new Response(null, {
            status:
              new Headers(init.headers).get("cookie") === cookie ? 200 : 403,
          });
        }),
      );

      const first = new AbortController();
      const second = new AbortController();
      const joined = vi.spyOn(second.signal, "addEventListener");
      const stopped = rejection(
        releaseFetch(CDN_URL, { signal: first.signal }),
      );
      const grantSignal = await started.promise;
      const remaining = releaseFetch(CDN_URL, { signal: second.signal });
      await vi.waitFor(() =>
        expect(joined).toHaveBeenCalledWith("abort", expect.any(Function), {
          once: true,
        }),
      );

      const reason =
        cause === "watchdog"
          ? new RegistryWatchdogAbort()
          : new Error("caller cancelled");
      first.abort(reason);
      const error = await stopped;
      release.resolve();
      if (cause === "watchdog") expectRefusal(error, true);
      else expect(error).toBe(reason);
      expect(grantSignal.aborted).toBe(false);
      expect((await remaining).status).toBe(200);
      expect(readManagedHostToken).toHaveBeenCalledTimes(1);
    },
  );

  it("starts a fresh staging CDN grant refresh when a prior in-flight refresh was cancelled", async () => {
    const expires = inAnHour();
    const cookie = grantCookie(expires);
    let grantLookups = 0;
    const firstGrantStarted = Promise.withResolvers<void>();
    const firstGrantRelease = Promise.withResolvers<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        if (url === GRANT_URL) {
          grantLookups += 1;
          if (grantLookups === 1) {
            firstGrantStarted.resolve();
            await firstGrantRelease.promise;
            throw new DOMException("The operation was aborted.", "AbortError");
          }
          return Response.json({ expires, cookie });
        }
        if (headers.get("cookie") === cookie) {
          return new Response("ok", { status: 200 });
        }
        return new Response(null, { status: 403 });
      }),
    );
    const { releaseFetch } = staging("managed", FAKE_HOST_TOKEN, REPO);
    const firstAbort = new AbortController();
    const firstReq = releaseFetch(`${CDN_URL}/first`, {
      signal: firstAbort.signal,
    });
    await firstGrantStarted.promise;
    firstAbort.abort(new Error("caller-1 cancelled"));
    await expect(firstReq).rejects.toThrow("caller-1 cancelled");

    // First grant promise has NOT settled yet, but its controller is aborted.
    // A second live caller must start a fresh grant lookup instead of joining the aborted one.
    const secondRes = await releaseFetch(`${CDN_URL}/second`, {});
    firstGrantRelease.resolve();
    expect(secondRes.status).toBe(200);
    expect(grantLookups).toBe(2);
  });

  it("rejects an already-aborted caller before starting a shared grant refresh", async () => {
    let grantLookups = 0;
    const abortController = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === GRANT_URL) {
          grantLookups += 1;
          return Response.json({
            expires: inAnHour(),
            cookie: grantCookie(inAnHour()),
          });
        }
        // Abort right as the 403 response is returned, before grant refresh starts.
        abortController.abort(new Error("aborted before grant"));
        return new Response(null, { status: 403 });
      }),
    );
    const { releaseFetch } = staging("managed", FAKE_HOST_TOKEN, REPO);
    await expect(
      releaseFetch(`${CDN_URL}/aborted`, { signal: abortController.signal }),
    ).rejects.toThrow("aborted before grant");
    expect(grantLookups).toBe(0);
  });

  it("rethrows any other error as it is", async () => {
    process.env[STAGING_RELEASE_TOKEN_ENV] = FAKE_GITHUB_TOKEN;
    stubFetch((url) =>
      url === CDN_URL
        ? new Response(null, { status: 403 })
        : new Response(null, { status: 500 }),
    );
    const { releaseFetch } = staging("interactive", null, REPO);
    const error = await rejection(releaseFetch(CDN_URL, {}));
    expect(error).not.toBeInstanceOf(ReleaseAuthRequiredError);
    expect(error).toMatchObject({
      message: "Staging CDN grant lookup returned HTTP 500",
    });
  });
});
