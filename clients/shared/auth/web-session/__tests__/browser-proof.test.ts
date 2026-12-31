// The proof a web page puts on its requests to the sign-in server, driven
// through the real key store (on `fake-indexeddb`), slot and token store. Only
// the network (`fetch`) and the browser globals are doubled.
import { IDBFactory } from "fake-indexeddb";
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { blockSiteStorage } from "../../../test-fixtures/blocked-site-storage";
import { installWebPage, local } from "./web-page";

const KEY = "traycer-web-session";
const AUTHN = "https://authn.test";
const SERVER = "https://tasks.test/server-api";

const sent: Headers[] = [];

function serve(
  answer: (headers: Headers) => Response | Promise<Response>,
): void {
  vi.stubGlobal("fetch", async (_url: string | URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    sent.push(headers);
    return answer(headers);
  });
}

const ok = (): Response => new Response("{}", { status: 200 });

function decode(part: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(part, "base64url"));
}

function parse(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

/** The claims of a request's proof, after the server's own checks of it. */
async function proofOf(headers: Headers) {
  const proof = headers.get("dpop");
  if (proof === null) throw new Error("no proof was sent");
  const [head, body, signature] = proof.split(".");
  const { typ, alg, jwk } = JSON.parse(
    Buffer.from(head, "base64url").toString("utf8"),
  );
  expect({ typ, alg }).toEqual({ typ: "dpop+jwt", alg: "ES256" });
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  await expect(
    crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      decode(signature),
      new TextEncoder().encode(`${head}.${body}`),
    ),
  ).resolves.toBe(true);
  return parse(body);
}

async function openTab(unboundSignIn: "refuse" | "allow") {
  vi.resetModules();
  const { installBrowserProof } = await import("../browser-proof");
  const keys = await import("../browser-key");
  const { WebTokenStore } = await import("../web-token-store");
  return {
    send: installBrowserProof({
      authnBaseUrl: AUTHN,
      serverBaseUrl: SERVER,
      unboundSignIn,
    }),
    keys,
    store: new WebTokenStore(AUTHN),
  };
}

function seed(v: 1 | 2): void {
  local.setItem(
    KEY,
    JSON.stringify({
      v,
      session: {
        token: "token-1",
        refreshToken: "refresh-1",
        savedAt: "2026-01-01T00:00:00.000Z",
        user: { id: "user-1", email: "", name: "" },
        rotationCode: null,
      },
    }),
  );
}

function blockKeyStore(): void {
  vi.stubGlobal("indexedDB", {
    open: () => {
      throw new Error("blocked");
    },
  });
}

beforeEach(() => {
  installWebPage();
  vi.stubGlobal("indexedDB", new IDBFactory());
  sent.length = 0;
  serve(ok);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("the browser key", () => {
  it("is one for two tabs making it at once, and cannot be read out", async () => {
    const first = await openTab("refuse");
    const second = await openTab("refuse");

    const made = await Promise.all([
      first.keys.ensureBrowserKey(),
      second.keys.ensureBrowserKey(),
    ]);

    const [one, two] = await Promise.all(
      made.map((pair) => crypto.subtle.exportKey("jwk", pair.publicKey)),
    );
    expect(two).toEqual(one);
    await expect(
      crypto.subtle.exportKey("jwk", made[0].privateKey),
    ).rejects.toThrow();
  });
});

describe("what is sent, by stored sign-in and key store", () => {
  type Sends = "with a proof" | "without one" | "nothing";
  const rows: ReadonlyArray<
    [
      string,
      1 | 2 | null,
      "works" | "gone" | "fails",
      "refuse" | "allow",
      Sends,
    ]
  > = [
    ["no sign-in", null, "works", "refuse", "with a proof"],
    ["no sign-in, on the website", null, "fails", "refuse", "nothing"],
    ["no sign-in, in a local copy", null, "fails", "allow", "without one"],
    ["v1", 1, "works", "refuse", "with a proof"],
    ["v1", 1, "fails", "refuse", "without one"],
    ["v2", 2, "works", "refuse", "with a proof"],
    ["v2", 2, "gone", "refuse", "without one"],
    ["v2", 2, "fails", "allow", "nothing"],
  ];

  it.each(rows)(
    "%s (version %s), key store %s, %s: sends %s",
    async (_name, v, keyStore, unboundSignIn, sends) => {
      const tab = await openTab(unboundSignIn);
      if (keyStore === "works") await tab.keys.ensureBrowserKey();
      if (keyStore === "fails") blockKeyStore();
      if (v !== null) seed(v);

      const request = tab.send(`${AUTHN}/api/x`, { method: "POST" });

      if (sends === "nothing") {
        await expect(request).rejects.toThrow();
        expect(sent).toHaveLength(0);
        return;
      }
      await request;
      expect(sent.map((one) => one.has("dpop"))).toEqual([
        sends === "with a proof",
      ]);
    },
  );
});

describe("the proof", () => {
  it("proves the profile connection POST and leaves the binding read unchanged", async () => {
    const tab = await openTab("refuse");
    await tab.keys.ensureBrowserKey();
    seed(2);
    const { replaceEnvironmentApiKeyViaHttp } =
      await import("../../../host-client/sandbox-secrets");
    const profile = { profileId: "profile.one", harnessId: "claude" } as const;
    serve(() =>
      Response.json(
        sent.length === 1
          ? {
              connections: [
                { profileId: profile.profileId, bindingVersion: 7 },
              ],
            }
          : { ...profile, kind: "api_key", status: "connected" },
      ),
    );

    const result = await replaceEnvironmentApiKeyViaHttp(AUTHN, "token-1", {
      ...profile,
      environmentId: "env-team",
      expectedHostId: null,
      key: "example",
    });

    expect(result.kind).toBe("ok");
    expect(sent.map((headers) => headers.has("dpop"))).toEqual([false, true]);
    expect(await proofOf(sent[1])).toMatchObject({
      htm: "POST",
      htu: `${AUTHN}/api/v3/environments/env-team/secrets/harness-connections/profile.one/connect`,
    });
  });

  it("lets the dashboard explicitly sign only the sign-in server", async () => {
    vi.resetModules();
    const { installBrowserProof } = await import("../browser-proof");
    const send = installBrowserProof({
      authnBaseUrl: AUTHN,
      serverBaseUrl: null,
      unboundSignIn: "refuse",
    });
    await send(`${AUTHN}/api/user/connector-usage`, {});
    await send(`${SERVER}/api/connector-bindings/usage`, {});
    expect(sent.map((headers) => headers.has("dpop"))).toEqual([true, false]);
  });

  it.each([AUTHN, SERVER])(
    "signs the method, path and bearer for %s",
    async (origin) => {
      const tab = await openTab("refuse");

      await tab.send(`${origin}/api/connector-bindings/channels?code=1`, {
        // Signed as the wire has it, which the server compares.
        method: "post",
        headers: { Authorization: "Bearer abc" },
      });
      await tab.send(`${AUTHN}/api/y`, {});

      const [bound, bare] = await Promise.all(sent.map(proofOf));
      expect(bound).toMatchObject({
        htm: "POST",
        htu: `${origin}/api/connector-bindings/channels`,
        // SHA-256 of "abc", base64url.
        ath: "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
      });
      expect(bare).toMatchObject({ htm: "GET", htu: `${AUTHN}/api/y` });
      expect(bare).not.toHaveProperty("ath");
      expect(bare.jti).not.toBe(bound.jti);
    },
  );

  it("is left out in a local copy whose browser blocks site storage", async () => {
    const tab = await openTab("allow");
    onTestFinished(blockSiteStorage());

    await tab.send(`${AUTHN}/api/x`, { method: "POST" });

    expect(sent.map((one) => one.has("dpop"))).toEqual([false]);
  });

  it("stays within the two public bases, including the proxy prefix", async () => {
    const tab = await openTab("refuse");

    await tab.send("https://other.test/api/x", { method: "POST" });

    await tab.send(`${SERVER}-other/api/x`, { method: "POST" });
    expect(sent.map((headers) => headers.has("dpop"))).toEqual([false, false]);
  });

  it("is not sent by a page that installed none", async () => {
    vi.resetModules();
    const { refreshOnceAbortable } = await import("../../refresh-request");

    await refreshOnceAbortable({
      authnBaseUrl: AUTHN,
      token: "token-1",
      refreshToken: "refresh-1",
      rotationCode: null,
      clientKind: "desktop",
      signal: null,
    });

    expect(sent.map((one) => one.has("dpop"))).toEqual([false]);
  });
});

describe("a computer clock ten minutes off", () => {
  const serverNow = () => Date.now() + 600_000;

  it("sends twice and succeeds, then once", async () => {
    const tab = await openTab("refuse");
    serve(async (headers) => {
      const { iat } = await proofOf(headers);
      if (Math.abs(Number(iat) - serverNow() / 1000) <= 300) return ok();
      return new Response(JSON.stringify({ reason: "proof_clock" }), {
        status: 428,
        headers: { date: new Date(serverNow()).toUTCString() },
      });
    });

    expect((await tab.send(`${AUTHN}/api/x`, {})).status).toBe(200);
    expect(sent).toHaveLength(2);
    await tab.send(`${AUTHN}/api/x`, {});
    expect(sent).toHaveLength(3);
  });

  it("does not send a plain 428 again", async () => {
    serve(
      () =>
        new Response("{}", {
          status: 428,
          headers: { date: new Date(serverNow()).toUTCString() },
        }),
    );
    const tab = await openTab("refuse");

    expect((await tab.send(`${AUTHN}/api/x`, {})).status).toBe(428);
    expect(sent).toHaveLength(1);
  });
});

describe("the number a sign-in is stored with", () => {
  it("is 2 with a key, stays 2 through a renewal, and is 1 once signed out", async () => {
    const tab = await openTab("refuse");
    await tab.keys.ensureBrowserKey();
    const stored = () => JSON.parse(local.getItem(KEY) ?? "null");

    await tab.store.signIn(
      { token: "token-1", refreshToken: "refresh-1" },
      { id: "user-1", email: "", name: "" },
    );
    expect(stored().v).toBe(2);

    serve(
      () =>
        new Response(
          JSON.stringify({ token: "token-2", refreshToken: "refresh-2" }),
        ),
    );
    await tab.store.rotate({ userId: "user-1", token: "token-1" });
    expect(stored()).toMatchObject({ v: 2, session: { token: "token-2" } });
    expect(sent.map((one) => one.has("dpop"))).toEqual([true]);

    await tab.store.delete(undefined);
    expect(stored()).toMatchObject({ v: 1, session: null });
  });
});
