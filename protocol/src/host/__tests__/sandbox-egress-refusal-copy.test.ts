import { describe, expect, it } from "vitest";
import { SANDBOX_EGRESS_REFUSAL_CODES } from "@traycer/protocol/host/sandbox-egress";
import {
  NO_EGRESS_REFUSAL_SUBJECT,
  sandboxEgressRefusalCopyFor,
  type SandboxEgressRefusalSubject,
} from "@traycer/protocol/host/sandbox-egress-refusal-copy";

const FULL_SUBJECT: SandboxEgressRefusalSubject = {
  secret: "PROD_DB",
  host: "db.internal",
  protocol: "postgres",
};

describe("sandboxEgressRefusalCopyFor", () => {
  it.each(SANDBOX_EGRESS_REFUSAL_CODES)("has non-empty copy for %s", (code) => {
    const copy = sandboxEgressRefusalCopyFor(code, FULL_SUBJECT);
    expect(copy).not.toBeNull();
    expect(copy?.headline.trim().length).toBeGreaterThan(0);
    expect(copy?.description.trim().length).toBeGreaterThan(0);
  });

  it.each(SANDBOX_EGRESS_REFUSAL_CODES)(
    "never renders null or undefined for %s, with or without a subject",
    (code) => {
      for (const subject of [FULL_SUBJECT, NO_EGRESS_REFUSAL_SUBJECT]) {
        const copy = sandboxEgressRefusalCopyFor(code, subject);
        expect(copy).not.toBeNull();
        expect(copy?.headline).not.toMatch(/null|undefined/);
        expect(copy?.description).not.toMatch(/null|undefined/);
      }
    },
  );

  it("names the secret, the host and the protocol on grant_missing", () => {
    const description = sandboxEgressRefusalCopyFor(
      "grant_missing",
      FULL_SUBJECT,
    )?.description;
    expect(description).toContain("PROD_DB");
    expect(description).toContain("db.internal");
    expect(description).toContain("postgres");
    expect(description).toContain(
      "Check that it is saved in Secrets and, if it has domain limits, that they include this domain.",
    );
  });

  it("still reads as a sentence on grant_missing with no subject", () => {
    const description = sandboxEgressRefusalCopyFor(
      "grant_missing",
      NO_EGRESS_REFUSAL_SUBJECT,
    )?.description;
    expect(description).toContain("this destination");
    expect(description).not.toContain("null");
    expect(description).not.toContain("undefined");
  });

  it("names no destination on connector_offline when the refusal carries none, as from the SSH agent", () => {
    expect(
      sandboxEgressRefusalCopyFor("connector_offline", {
        secret: null,
        host: null,
        protocol: "ssh",
      }),
    ).toEqual({
      headline: "Connector is offline",
      description:
        "The private connector for this connection is not connected. Start the connector in that network, then retry.",
      asksForGrant: false,
    });
  });

  it("uses the approved SSH destination wording for another mapped refusal with no host", () => {
    expect(
      sandboxEgressRefusalCopyFor("sandbox_not_awake", {
        secret: null,
        host: null,
        protocol: "ssh",
      })?.description,
    ).toContain("the request to this ssh destination was refused");
  });

  it("names the host and protocol on connector_offline when the refusal carries a host", () => {
    expect(
      sandboxEgressRefusalCopyFor("connector_offline", {
        secret: null,
        host: "db.internal",
        protocol: "postgres",
      })?.description,
    ).toBe(
      "db.internal (postgres) is behind a private connector that is not connected. Start the connector in that network, then retry.",
    );
  });

  it("asks for a grant on exactly one code, grant_missing", () => {
    const asking = SANDBOX_EGRESS_REFUSAL_CODES.filter(
      (code) =>
        sandboxEgressRefusalCopyFor(code, FULL_SUBJECT)?.asksForGrant === true,
    );
    expect(asking).toEqual(["grant_missing"]);
  });

  it("tells the user to retry on authorization_stale, never to grant anything", () => {
    const copy = sandboxEgressRefusalCopyFor(
      "authorization_stale",
      FULL_SUBJECT,
    );
    expect(copy?.headline).toBe("Authorization is stale, retry shortly");
    expect(copy?.asksForGrant).toBe(false);
    expect(copy?.description).toContain("retry shortly");
    expect(copy?.description).toContain("No grant is missing");
  });

  it("tells the user to move a key out of the URL on placeholder_in_query", () => {
    expect(
      sandboxEgressRefusalCopyFor("placeholder_in_query", FULL_SUBJECT),
    ).toEqual({
      headline: "Key in a URL",
      description:
        "This request put a key in its URL. Keys work only in request headers.",
      asksForGrant: false,
    });
  });

  it("tells the user to move a placeholder to a header on placeholder_not_replaced", () => {
    expect(
      sandboxEgressRefusalCopyFor("placeholder_not_replaced", FULL_SUBJECT),
    ).toEqual({
      headline: "Request not sent",
      description:
        "This request had the placeholder for the secret PROD_DB in its body or in a message, where it is never replaced, so it was not sent. Put the placeholder in a request header, or in the body only if the secret allows it.",
      asksForGrant: false,
    });
  });

  it("reads as a sentence on placeholder_not_replaced with no secret", () => {
    expect(
      sandboxEgressRefusalCopyFor(
        "placeholder_not_replaced",
        NO_EGRESS_REFUSAL_SUBJECT,
      )?.description,
    ).toBe(
      "This request had the placeholder for the secret in its body or in a message, where it is never replaced, so it was not sent. Put the placeholder in a request header, or in the body only if the secret allows it.",
    );
  });

  it("names an encoded or altered header placeholder on placeholder_not_replaced_in_header", () => {
    expect(
      sandboxEgressRefusalCopyFor(
        "placeholder_not_replaced_in_header",
        FULL_SUBJECT,
      ),
    ).toEqual({
      headline: "Request not sent",
      description:
        "This request had the placeholder for the secret PROD_DB in a request header, but encoded or added to another value, where it is never replaced, so it was not sent. Put the placeholder in the header as it is.",
      asksForGrant: false,
    });
  });

  it("uses the secret fallback on placeholder_not_replaced_in_header with no subject", () => {
    expect(
      sandboxEgressRefusalCopyFor(
        "placeholder_not_replaced_in_header",
        NO_EGRESS_REFUSAL_SUBJECT,
      )?.description,
    ).toBe(
      "This request had the placeholder for the secret in a request header, but encoded or added to another value, where it is never replaced, so it was not sent. Put the placeholder in the header as it is.",
    );
  });

  it("returns null for a code this build has no copy for", () => {
    expect(
      sandboxEgressRefusalCopyFor("ssh_flow_unknown", FULL_SUBJECT),
    ).toBeNull();
  });
});
