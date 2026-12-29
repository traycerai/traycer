import { createServer, request as httpRequest } from "node:http";
import type { McpLoginReturn } from "@traycer/protocol/host/mcp-remote-login";
import { describe, expect, it, vi } from "vitest";
import { listenForMcpReturn } from "../mcp-login-listener";

const RESPONSE_BODY = "Return to Traycer to check sign-in.";
const STATE = "mcp-state-test";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("loopback server did not expose a TCP port");
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

function approvalUrl(redirectUri: string): string {
  const url = new URL("https://login.example.test/oauth/authorize");
  url.searchParams.set("state", STATE);
  url.searchParams.set("redirect_uri", redirectUri);
  return url.toString();
}

function returnUrl(redirectUri: string, params: URLSearchParams): string {
  const url = new URL(redirectUri);
  url.search = params.toString();
  return url.toString();
}

function get(
  url: string,
  hostHeader: string | undefined,
): Promise<{
  readonly statusCode: number | undefined;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = httpRequest(
      {
        hostname: target.hostname.replace(/^\[|\]$/g, ""),
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        headers: hostHeader === undefined ? {} : { host: hostHeader },
        family: target.hostname.includes(":") ? 6 : 4,
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    req.once("error", reject);
    req.end();
  });
}

async function listen(
  redirectUri: string,
  signal: AbortSignal,
  receive: (result: McpLoginReturn) => void,
): Promise<"ready" | "busy" | "unsupported" | "failed"> {
  return listenForMcpReturn(approvalUrl(redirectUri), signal, receive);
}

describe("listenForMcpReturn", () => {
  it("accepts only an HTTPS approval URL with one state and an exact HTTP loopback redirect", async () => {
    const port = await freePort();
    const controller = new AbortController();
    const receive = vi.fn<(result: McpLoginReturn) => void>();

    await expect(
      listenForMcpReturn(
        `http://login.example.test/oauth/authorize?state=${STATE}&redirect_uri=http%3A%2F%2F127.0.0.1%3A${port}%2Freturn`,
        controller.signal,
        receive,
      ),
    ).resolves.toBe("unsupported");
    await expect(
      listenForMcpReturn(
        approvalUrl(`https://127.0.0.1:${port}/return`),
        controller.signal,
        receive,
      ),
    ).resolves.toBe("unsupported");
    await expect(
      listenForMcpReturn(
        `https://login.example.test/oauth/authorize?state=${STATE}&state=other&redirect_uri=${encodeURIComponent(`http://127.0.0.1:${port}/return`)}`,
        controller.signal,
        receive,
      ),
    ).resolves.toBe("unsupported");

    controller.abort();
    expect(receive).not.toHaveBeenCalled();
  });

  it("reports a busy exact loopback address without accepting another return", async () => {
    const port = await freePort();
    const occupied = createServer();
    await new Promise<void>((resolve, reject) => {
      occupied.once("error", reject);
      occupied.listen(port, "127.0.0.1", () => resolve());
    });
    const receive = vi.fn<(result: McpLoginReturn) => void>();
    const controller = new AbortController();

    try {
      await expect(
        listenForMcpReturn(
          approvalUrl(`http://127.0.0.1:${port}/return`),
          controller.signal,
          receive,
        ),
      ).resolves.toBe("busy");
      expect(receive).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => {
        occupied.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it("rejects a wrong Host, path, or state and then accepts one valid return", async () => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${port}/return`;
    const controller = new AbortController();
    const received: McpLoginReturn[] = [];
    const ready = await listen(redirectUri, controller.signal, (result) =>
      received.push(result),
    );
    expect(ready).toBe("ready");

    const valid = new URLSearchParams({ state: STATE, code: "fake-code" });
    const invalidRequests = [
      {
        url: returnUrl(redirectUri, valid),
        host: "attacker.example",
      },
      {
        url: `http://127.0.0.1:${port}/wrong?${valid.toString()}`,
        host: undefined,
      },
      {
        url: returnUrl(
          redirectUri,
          new URLSearchParams({ state: "wrong-state", code: "fake-code" }),
        ),
        host: undefined,
      },
    ];
    for (const item of invalidRequests) {
      const response = await get(item.url, item.host);
      expect(response.statusCode).not.toBe(200);
    }
    expect(received).toEqual([]);

    const response = await get(returnUrl(redirectUri, valid), undefined);
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(RESPONSE_BODY);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(received).toEqual([{ state: STATE, code: "fake-code" }]);
    controller.abort();
  });

  it.each([
    {
      label: "duplicate state",
      invalid: new URLSearchParams([
        ["state", STATE],
        ["state", STATE],
        ["code", "fake-code"],
      ]),
    },
    {
      label: "duplicate code",
      invalid: new URLSearchParams([
        ["state", STATE],
        ["code", "one"],
        ["code", "two"],
      ]),
    },
    {
      label: "code and error",
      invalid: new URLSearchParams({
        state: STATE,
        code: "fake-code",
        error: "denied",
      }),
    },
    {
      label: "neither code nor error",
      invalid: new URLSearchParams({ state: STATE }),
    },
  ])("does not consume the listener for $label", async ({ invalid }) => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${port}/return`;
    const controller = new AbortController();
    const received: McpLoginReturn[] = [];
    const ready = await listen(redirectUri, controller.signal, (result) =>
      received.push(result),
    );
    expect(ready).toBe("ready");

    const rejected = await get(returnUrl(redirectUri, invalid), undefined);
    expect(rejected.statusCode).not.toBe(200);
    expect(received).toEqual([]);

    await get(
      returnUrl(
        redirectUri,
        new URLSearchParams({
          state: STATE,
          code: "accepted-code",
          iss: "https://issuer.example.test",
        }),
      ),
      undefined,
    );
    expect(received).toEqual([
      {
        state: STATE,
        code: "accepted-code",
        iss: "https://issuer.example.test",
      },
    ]);
    controller.abort();
  });

  it("uses the listener once across IPv4 and IPv6 loopback sockets", async () => {
    const port = await freePort();
    const redirectUri = `http://localhost:${port}/return`;
    const controller = new AbortController();
    const received: McpLoginReturn[] = [];
    const ready = await listen(redirectUri, controller.signal, (result) =>
      received.push(result),
    );
    expect(ready).toBe("ready");

    const callback = returnUrl(
      redirectUri,
      new URLSearchParams({ state: STATE, code: "first" }),
    );
    const ipv4Callback = new URL(callback);
    ipv4Callback.hostname = "127.0.0.1";
    await get(ipv4Callback.toString(), `localhost:${port}`);
    const ipv6Callback = new URL(callback);
    ipv6Callback.hostname = "[::1]";
    await expect(
      get(ipv6Callback.toString(), `localhost:${port}`),
    ).rejects.toThrow();
    expect(received).toEqual([{ state: STATE, code: "first" }]);
    controller.abort();
  });

  it("closes the loopback socket when cancelled", async () => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${port}/return`;
    const controller = new AbortController();
    const receive = vi.fn<(result: McpLoginReturn) => void>();
    const ready = await listen(redirectUri, controller.signal, receive);
    expect(ready).toBe("ready");

    controller.abort();
    await expect(
      get(
        returnUrl(
          redirectUri,
          new URLSearchParams({ state: STATE, code: "late" }),
        ),
        undefined,
      ),
    ).rejects.toThrow();
    expect(receive).not.toHaveBeenCalled();
  });
});
