import { afterEach, describe, expect, it } from "vitest";
import { captureException, flush } from "@sentry/browser";
import { MobileRunnerHost } from "../src/mobile-runner-host";
import {
  eventsFrom,
  fieldOf,
  resetSentry,
  startClient,
} from "./sentry-test-support";

afterEach(async () => {
  await resetSentry();
});

async function nextEvent(sent: unknown[]): Promise<unknown> {
  const before = sent.length;
  captureException(new Error("synthetic mobile crash"));
  const flushed = await flush(2_000);
  if (!flushed) throw new Error("Sentry client did not flush");
  const event = eventsFrom(sent.slice(before))[0];
  if (event === undefined) throw new Error("Sentry transport sent no event");
  return event;
}

describe("MobileRunnerHost.reportVisibleScreen", () => {
  it("reports the screen through the phone runner host", async () => {
    const sent = startClient("staging");
    // The method only calls approveVisibleScreen. Constructing the host
    // starts a credential read, and this call uses no instance state.
    const host = Object.create(MobileRunnerHost.prototype) as MobileRunnerHost;
    host.reportVisibleScreen({ kind: "settings" });
    const event = await nextEvent(sent);
    expect(fieldOf(fieldOf(event, "tags"), "screen")).toBe("settings");
  });
});
