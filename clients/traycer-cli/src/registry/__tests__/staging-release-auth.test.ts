import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_ERROR_CODES } from "../../runner/errors";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalToken = process.env.TRAYCER_STAGING_RELEASE_TOKEN;
const originalPath = process.env.PATH;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("../../config");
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
    config: { environment, releaseRepo: "traycerai/traycer-internal" },
    configuredReleaseRepo: () => "traycerai/traycer-internal",
  }));
  return (await import("../staging-release-auth")).registryFetch;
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
