import { afterEach, expect, it, vi } from "vitest";

type HeaderVerdict = {
  requestHeaders?: Record<string, string>;
  cancel?: boolean;
};
type BeforeSend = (
  request: { url: string; requestHeaders: Record<string, string> },
  callback: (result: HeaderVerdict) => void,
) => void;
const hooks = vi.hoisted(() => ({
  before: vi.fn<(handle: BeforeSend) => void>(),
  completed:
    vi.fn<
      (
        filter: { urls: string[] },
        handle: (details: { statusCode: number }) => void,
      ) => void
    >(),
}));
vi.mock("electron-updater/out/electronHttpExecutor", () => ({
  getNetSession: () => ({
    webRequest: {
      onBeforeSendHeaders: hooks.before,
      onCompleted: hooks.completed,
    },
  }),
}));
vi.mock("../../../config", () => ({
  config: { environment: "staging" },
  configuredDesktopReleaseRepo: () => "traycerai/traycer-internal",
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("authorizes staging installer and blockmap hops, drops the grant on redirect, and renews after a denial", async () => {
  vi.stubEnv("TRAYCER_STAGING_RELEASE_TOKEN", "repo-reader");
  const origin = "https://releases.dev.traycer.ai";
  const api =
    "https://api.github.com/repos/traycerai/traycer-internal/releases";
  const index = origin + "/desktop/staging/index.json";
  const expires = Math.floor(Date.now() / 1000) + 3600;
  let generation = 0;
  const cookie = () =>
    `Cloud-CDN-Cookie=URLPrefix=YWJj:Expires=${expires}:KeyName=staging:Signature=grant${generation}`;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      if (url === index) {
        expect(headers.has("authorization")).toBe(false);
        return Promise.resolve(
          new Response(null, {
            status: headers.get("cookie") === cookie() ? 200 : 403,
          }),
        );
      }
      expect(headers.has("cookie")).toBe(false);
      expect(headers.has("authorization")).toBe(true);
      if (url === api + "/tags/staging-cdn-grants") {
        generation++;
        return Promise.resolve(
          Response.json({
            assets: [
              {
                id: generation,
                name: `grant-${expires}.json`,
                state: "uploaded",
              },
            ],
          }),
        );
      }
      expect(url).toBe(api + "/assets/" + generation);
      return Promise.resolve(Response.json({ expires, cookie: cookie() }));
    }),
  );
  const { fetchDesktopReleaseObject } = await import("../staging-release-auth");
  const response = await fetchDesktopReleaseObject(index, {});
  expect(response.status).toBe(200);
  const before = hooks.before.mock.calls[0]?.[0];
  const completed = hooks.completed.mock.calls[0]?.[1];
  if (!before || !completed) throw new Error("Missing updater session hooks");
  const hop = (url: string, requestHeaders: Record<string, string>) =>
    new Promise<HeaderVerdict>((resolve) =>
      before({ url, requestHeaders }, resolve),
    );
  const first = cookie();
  expect(
    await hop(origin + "/desktop/installer.zip", {
      Range: "bytes=0-100",
      Authorization: "wrong audience",
    }),
  ).toEqual({ requestHeaders: { Range: "bytes=0-100", Cookie: first } });
  expect(
    await hop("https://release-assets.githubusercontent.com/installer.zip", {
      Cookie: first,
      Accept: "application/octet-stream",
    }),
  ).toEqual({ requestHeaders: { Accept: "application/octet-stream" } });
  completed({ statusCode: 403 });
  const blockMap = await hop(origin + "/desktop/installer.zip.blockmap", {});
  expect(blockMap.requestHeaders?.Cookie).toBe(cookie());
  expect(blockMap.requestHeaders?.Cookie).not.toBe(first);
});
