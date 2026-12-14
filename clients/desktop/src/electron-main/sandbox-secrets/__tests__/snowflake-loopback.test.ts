import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { SnowflakeLoopback } from "@traycer-clients/shared/host-client/snowflake-browser-session";
import { listenSnowflakeLoopback } from "../snowflake-loopback";

const STATE = "state-1";

const open: SnowflakeLoopback[] = [];

async function listen(): Promise<SnowflakeLoopback> {
  const loopback = await listenSnowflakeLoopback(STATE);
  open.push(loopback);
  return loopback;
}

interface Answer {
  readonly status: number;
  readonly cacheControl: string | undefined;
}

/** A plain HTTP request to the loopback: node's client never takes a proxy. */
function send(url: string, method: "GET" | "POST"): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, agent: false }, (response) => {
      response.resume();
      response.once("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          cacheControl: response.headers["cache-control"],
        }),
      );
    });
    req.once("error", reject);
    req.end();
  });
}

afterEach(() => {
  for (const loopback of open.splice(0)) loopback.close();
});

describe("listenSnowflakeLoopback", () => {
  it("listens on 127.0.0.1 and names that address as the redirect", async () => {
    const loopback = await listen();

    expect(loopback.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
  });

  it("resolves the wait with the callback's query and answers 200 no-store", async () => {
    const loopback = await listen();
    const waiting = loopback.waitForCallback(5_000);

    const response = await send(
      `${loopback.redirectUri}/?state=${STATE}&code=c1`,
      "GET",
    );

    expect(response.status).toBe(200);
    expect(response.cacheControl).toBe("no-store");
    const query = await waiting;
    expect(query?.get("state")).toBe(STATE);
    expect(query?.get("code")).toBe("c1");
  });

  it("returns a query that arrived before the wait began", async () => {
    const loopback = await listen();

    await send(`${loopback.redirectUri}/?state=${STATE}&code=c1`, "GET");

    const query = await loopback.waitForCallback(5_000);
    expect(query?.get("code")).toBe("c1");
  });

  it("refuses a POST, a GET without state and one with another state, and keeps waiting for the real callback", async () => {
    const loopback = await listen();
    const waiting = loopback.waitForCallback(5_000);

    const post = await send(
      `${loopback.redirectUri}/?state=${STATE}&code=bad`,
      "POST",
    );
    const noState = await send(`${loopback.redirectUri}/?code=bad`, "GET");
    const otherState = await send(
      `${loopback.redirectUri}/?state=forged&code=bad`,
      "GET",
    );
    await send(`${loopback.redirectUri}/?state=${STATE}&code=good`, "GET");

    expect(post.status).toBe(405);
    expect(noState.status).toBe(404);
    expect(otherState.status).toBe(404);
    const query = await waiting;
    expect(query?.get("code")).toBe("good");
  });

  it("keeps the first callback when a second arrives", async () => {
    const loopback = await listen();

    await send(`${loopback.redirectUri}/?state=${STATE}&code=c1`, "GET");
    await send(`${loopback.redirectUri}/?state=${STATE}&code=c2`, "GET");

    const query = await loopback.waitForCallback(5_000);
    expect(query?.get("code")).toBe("c1");
  });

  it("settles a pending wait with null when closed", async () => {
    const loopback = await listen();
    const waiting = loopback.waitForCallback(60_000);

    loopback.close();

    await expect(waiting).resolves.toBeNull();
  });

  it("resolves null when the time runs out", async () => {
    const loopback = await listen();

    await expect(loopback.waitForCallback(10)).resolves.toBeNull();
  });

  it("stops accepting connections once closed", async () => {
    const loopback = await listen();
    loopback.close();

    await expect(
      send(`${loopback.redirectUri}/?state=${STATE}&code=c`, "GET"),
    ).rejects.toThrow();
  });
});
