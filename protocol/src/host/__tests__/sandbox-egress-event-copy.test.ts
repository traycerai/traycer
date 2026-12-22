import { describe, expect, it } from "vitest";
import { SANDBOX_EGRESS_REFUSAL_CODES } from "@traycer/protocol/host/sandbox-egress";
import { sandboxEgressEventCopyFor } from "@traycer/protocol/host/sandbox-egress-event-copy";
import {
  sandboxEgressRefusalCopyFor,
  type SandboxEgressRefusalSubject,
} from "@traycer/protocol/host/sandbox-egress-refusal-copy";

const SUBJECT: SandboxEgressRefusalSubject = {
  secret: null,
  host: "example.com",
  protocol: null,
};

describe("sandboxEgressEventCopyFor", () => {
  it("does not call an allowed connection a refusal", () => {
    expect(sandboxEgressEventCopyFor("egress_unlisted", SUBJECT)).toEqual({
      headline: "Not on your allowed list",
      description: "A connection to example.com was allowed.",
      failed: false,
    });
  });

  it.each([
    [
      "egress_denied",
      "Blocked by your network policy",
      "A connection to example.com was refused.",
    ],
    [
      "ssh_key_not_granted",
      "Secret could not be used",
      "A connection to example.com could not use its secret.",
    ],
    [
      "destination_not_public",
      "Destination not allowed",
      "A connection to example.com was refused.",
    ],
    [
      "ssh_kex_unsupported",
      "Connection not supported",
      "A connection to example.com was refused because it used something sandboxes do not support.",
    ],
    [
      "upstream_unreachable",
      "Destination did not answer",
      "A connection to example.com could not be made.",
    ],
    [
      "broker_unavailable",
      "Temporary problem",
      "A connection to example.com did not go through. Retry shortly.",
    ],
    [
      "http_503",
      "Temporary problem",
      "A connection to example.com did not go through. Retry shortly.",
    ],
  ])("words %s by its kind", (code, headline, description) => {
    expect(sandboxEgressEventCopyFor(code, SUBJECT)).toEqual({
      headline,
      description,
      failed: true,
    });
  });

  it.each(SANDBOX_EGRESS_REFUSAL_CODES)("keeps %s's own sentence", (code) => {
    const own = sandboxEgressRefusalCopyFor(code, SUBJECT);
    expect(sandboxEgressEventCopyFor(code, SUBJECT)).toEqual({
      headline: own?.headline,
      description: own?.description,
      failed: true,
    });
  });

  it("names no destination when the event carries none", () => {
    expect(
      sandboxEgressEventCopyFor("egress_denied", { ...SUBJECT, host: null })
        ?.description,
    ).toBe("A connection to a destination was refused.");
  });

  it.each(["from_a_newer_host", "http_404", "http_501"])(
    "has no copy for %s",
    (code) => {
      expect(sandboxEgressEventCopyFor(code, SUBJECT)).toBeNull();
    },
  );
});
