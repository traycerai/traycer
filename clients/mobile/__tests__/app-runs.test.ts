import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureException, flush, init } from "@sentry/browser";
import type { TransportFactory } from "@traycer-clients/shared/crash-reports/report-egress";
import { sentryInitOptions } from "../src/sentry";
import {
  arrayOf,
  eventsFrom,
  fieldOf,
  resetSentry,
} from "./sentry-test-support";

/**
 * The memory transport `sentry-test-support` keeps private. Passed as
 * `network`, so the recorded envelopes are what the closed projection lets out.
 */
function memoryTransport(sent: unknown[]): TransportFactory {
  return () => ({
    send: (envelope) => {
      sent.push(envelope);
      return Promise.resolve({ statusCode: 200 });
    },
    flush: () => Promise.resolve(true),
  });
}

function itemTypes(envelopes: readonly unknown[]): string[] {
  const types: string[] = [];
  for (const envelope of envelopes) {
    for (const item of arrayOf(arrayOf(envelope)[1])) {
      const type = fieldOf(arrayOf(item)[0], "type");
      if (typeof type === "string") types.push(type);
    }
  }
  return types;
}

/** A release is what makes the SDK willing to send a session at all. */
async function capture(
  pageCountsAppRuns: boolean,
): Promise<readonly unknown[]> {
  const sent: unknown[] = [];
  const options = sentryInitOptions(
    {
      sentryDsn: "https://public@sentry.invalid/1",
      sentryRelease: "traycer-mobile@test",
      environment: "production",
    },
    memoryTransport(sent),
    pageCountsAppRuns,
  );
  expect(options).not.toBeNull();
  if (options === null) return sent;
  init(options);
  captureException(new Error("counted"));
  expect(await flush(2_000)).toBe(true);
  return sent;
}

describe("who counts app runs", () => {
  beforeEach(async () => {
    await resetSentry();
  });

  afterEach(async () => {
    await resetSentry();
  });

  it("sends the error and no session when the page does not count runs", async () => {
    const sent = await capture(false);
    expect(JSON.stringify(eventsFrom(sent))).toContain("counted");
    expect(itemTypes(sent)).not.toContain("session");
  });

  it("sends a session when the page counts runs", async () => {
    const sent = await capture(true);
    expect(JSON.stringify(eventsFrom(sent))).toContain("counted");
    expect(itemTypes(sent)).toContain("session");
  });
});
