import http from "node:http";
import * as Sentry from "@sentry/node";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The SDK reads `SENTRY_SPOTLIGHT` when the client is not told otherwise, and
// posts every envelope to that address ahead of the transport. Inside a
// sandbox the client must not dial it.

const originalListeners = [
  ...process.listeners("uncaughtException"),
  ...process.listeners("unhandledRejection"),
];

let listener: http.Server;
let listenerPort = 0;
const served: string[] = [];

beforeEach(async () => {
  served.length = 0;
  listener = http.createServer((request, response) => {
    served.push(request.url ?? "");
    request.resume();
    response.writeHead(200).end();
  });
  await new Promise<void>((resolve) => {
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  if (address === null || typeof address === "string") {
    throw new Error("the listener has no TCP address");
  }
  listenerPort = address.port;
});

afterEach(async () => {
  await Sentry.close(2_000);
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    for (const registered of process.listeners(event)) {
      if (!originalListeners.includes(registered)) {
        process.removeListener(event, registered);
      }
    }
  }
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
});

it("a sandbox client does not post its reports to the address SENTRY_SPOTLIGHT names", async () => {
  vi.stubEnv("TRAYCER_SANDBOX", "1");
  vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
  vi.stubEnv("SENTRY_SPOTLIGHT", `http://127.0.0.1:${listenerPort}/stream`);
  await import("../sentry");
  Sentry.captureMessage("sandbox spotlight probe");
  await Sentry.flush(2_000);
  // A request made now queues behind any the client made before it, so its
  // answer says the listener has had its chance to see them.
  await new Promise<void>((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${listenerPort}/barrier`, (response) => {
        response.resume();
        response.on("end", resolve);
      })
      .on("error", reject);
  });

  expect(served).toEqual(["/barrier"]);
});
