import { describe, expect, it } from "vitest";
import { sandboxRefusalCopyFor } from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { unknownPayerFrozenRefusalCopy } from "@/components/chat/segments/sandbox-refusal-copy";

const FROZEN_HEADLINE = "Paused: account out of credits";

describe("sandboxRefusalCopyFor", () => {
  it("renders SANDBOX_FROZEN as the paused-for-credits copy by its code", () => {
    const copy = sandboxRefusalCopyFor("SANDBOX_FROZEN", "anything at all");
    expect(copy).not.toBeNull();
    expect(copy?.headline).toBe(FROZEN_HEADLINE);
    expect(copy?.description).toBe(
      "This sandbox ran out of credits, which ended the turn. Add credits, then send a message to pick up where it stopped.",
    );
  });

  it("matches the message prefix `CODE:` when the block carries no code", () => {
    expect(
      sandboxRefusalCopyFor(
        null,
        "SANDBOX_FROZEN: sandbox host 'abc': out of credits",
      )?.headline,
    ).toBe(FROZEN_HEADLINE);
    // An empty code is no code.
    expect(
      sandboxRefusalCopyFor("", "SANDBOX_FROZEN: sandbox host 'abc'")?.headline,
    ).toBe(FROZEN_HEADLINE);
  });

  it("lets the code win over the prefix: a block with another code is not rewritten by its message", () => {
    expect(
      sandboxRefusalCopyFor(
        "RUNTIME_THROWN",
        "SANDBOX_FROZEN: sandbox host 'abc'",
      ),
    ).toBeNull();
    // And the code alone is enough when the message says something else.
    expect(
      sandboxRefusalCopyFor("SANDBOX_FROZEN", "RUNTIME_THROWN: boom")?.headline,
    ).toBe(FROZEN_HEADLINE);
  });

  it("does not match a message that merely contains the code", () => {
    expect(
      sandboxRefusalCopyFor(null, "The host said SANDBOX_FROZEN: later"),
    ).toBeNull();
    expect(
      sandboxRefusalCopyFor(null, "not SANDBOX_FROZEN: at the start"),
    ).toBeNull();
  });

  it("needs the colon: a longer word starting with the code is not the code", () => {
    expect(
      sandboxRefusalCopyFor(null, "SANDBOX_FROZEN_FOREVER: no"),
    ).toBeNull();
    expect(sandboxRefusalCopyFor(null, "SANDBOX_FROZEN")).toBeNull();
  });

  it("is not fooled by inherited Object keys used as a code", () => {
    for (const code of [
      "constructor",
      "toString",
      "hasOwnProperty",
      "__proto__",
      "valueOf",
    ]) {
      expect(sandboxRefusalCopyFor(code, "")).toBeNull();
    }
  });

  it("returns null for an unrelated code and for a plain message", () => {
    expect(sandboxRefusalCopyFor("RUNTIME_THROWN", "boom")).toBeNull();
    expect(sandboxRefusalCopyFor(null, "boom")).toBeNull();
  });

  it("renders PROFILE_REFUSES_AGENTS as the Automations copy, by code and by prefix, with no host detail", () => {
    const byCode = sandboxRefusalCopyFor(
      "PROFILE_REFUSES_AGENTS",
      "PROFILE_REFUSES_AGENTS: this host's profile runs no agents",
    );
    expect(byCode?.headline).toBe("Automations doesn't run agents");
    expect(byCode?.description).toContain("one of your own hosts");
    expect(byCode?.hostDetail).toBeNull();
    expect(
      sandboxRefusalCopyFor(
        null,
        "PROFILE_REFUSES_AGENTS: this host's profile runs no agents",
      )?.headline,
    ).toBe("Automations doesn't run agents");
  });

  it("gives SANDBOX_FROZEN no host detail, whatever the host's message says", () => {
    expect(
      sandboxRefusalCopyFor(
        "SANDBOX_FROZEN",
        "SANDBOX_FROZEN: sandbox host 'abc': out of credits",
      )?.hostDetail,
    ).toBeNull();
  });

  describe("SANDBOX_GUEST_NOT_CONFIGURED", () => {
    const HEADLINE = "Waiting for this sandbox's setup to finish";
    const MESSAGE =
      "SANDBOX_GUEST_NOT_CONFIGURED: sandbox host 'abc': guest setup stopped at step 3 of 5";
    const DETAIL = "sandbox host 'abc': guest setup stopped at step 3 of 5";

    it("renders the setup-in-progress copy by its code, carrying the host's last status as detail", () => {
      const copy = sandboxRefusalCopyFor(
        "SANDBOX_GUEST_NOT_CONFIGURED",
        MESSAGE,
      );
      expect(copy?.headline).toBe(HEADLINE);
      expect(copy?.description).toContain("still being set up");
      expect(copy?.hostDetail).toBe(DETAIL);
    });

    it("tells the user to retry in a minute, not to wait for a configured marker the card never shows", () => {
      const description = sandboxRefusalCopyFor(
        "SANDBOX_GUEST_NOT_CONFIGURED",
        MESSAGE,
      )?.description;
      expect(description).toContain(
        "Retry in a minute, or once the setup notice on its card clears",
      );
      expect(description).not.toContain("shows the sandbox is configured");
    });

    it("matches the message prefix when the block carries no code, with the same detail", () => {
      const copy = sandboxRefusalCopyFor(null, MESSAGE);
      expect(copy?.headline).toBe(HEADLINE);
      expect(copy?.hostDetail).toBe(DETAIL);
    });

    it("takes the whole message as the detail when the code arrived without its prefix", () => {
      expect(
        sandboxRefusalCopyFor(
          "SANDBOX_GUEST_NOT_CONFIGURED",
          "guest setup stopped at step 3",
        )?.hostDetail,
      ).toBe("guest setup stopped at step 3");
    });

    it("names a full disk in place of the setup when the host does", () => {
      const message =
        "SANDBOX_GUEST_NOT_CONFIGURED: the sandbox's network and credentials are not configured yet (disk-full); retry shortly, or run Repair on the sandbox card";
      for (const code of ["SANDBOX_GUEST_NOT_CONFIGURED", null]) {
        expect(sandboxRefusalCopyFor(code, message)).toEqual({
          code: "SANDBOX_GUEST_NOT_CONFIGURED",
          headline: "This sandbox's disk is full",
          description: "Free up some space, then send again in a minute.",
          hostDetail: null,
        });
      }
    });

    it("names a host outside its service in place of the setup when the host does", () => {
      const message =
        "SANDBOX_GUEST_NOT_CONFIGURED: the sandbox's network and credentials are not configured yet (outside-service); retry shortly, or run Repair on the sandbox card";
      for (const code of ["SANDBOX_GUEST_NOT_CONFIGURED", null]) {
        expect(sandboxRefusalCopyFor(code, message)).toEqual({
          code: "SANDBOX_GUEST_NOT_CONFIGURED",
          headline: "The host runs outside its service",
          description:
            "Save your work, then stop the sandbox and start it again.",
          hostDetail: null,
        });
      }
    });

    it("has no detail when the host sent nothing past the code", () => {
      for (const message of [
        "SANDBOX_GUEST_NOT_CONFIGURED:",
        "SANDBOX_GUEST_NOT_CONFIGURED:   \n ",
        "",
        "   ",
      ]) {
        expect(
          sandboxRefusalCopyFor("SANDBOX_GUEST_NOT_CONFIGURED", message)
            ?.hostDetail,
        ).toBeNull();
      }
    });
  });
});

describe("sandboxRefusalCopyFor brokered-egress codes", () => {
  it("renders the encoded-header refusal by its exact typed code", () => {
    const copy = sandboxRefusalCopyFor(
      "placeholder_not_replaced_in_header",
      "gateway detail",
    );
    expect(copy).toEqual({
      code: "placeholder_not_replaced_in_header",
      headline: "Request not sent",
      description:
        "This request had the placeholder for the secret in a request header, but encoded or added to another value, where it is never replaced, so it was not sent. Put the placeholder in the header as it is.",
      hostDetail: "gateway detail",
    });
  });

  it("matches the encoded-header refusal prefix only when no typed code is present", () => {
    expect(
      sandboxRefusalCopyFor(
        null,
        "placeholder_not_replaced_in_header: header was encoded",
      ),
    ).toEqual({
      code: "placeholder_not_replaced_in_header",
      headline: "Request not sent",
      description:
        "This request had the placeholder for the secret in a request header, but encoded or added to another value, where it is never replaced, so it was not sent. Put the placeholder in the header as it is.",
      hostDetail: "header was encoded",
    });
  });

  it("renders connector_offline with the approved transcript sentence by code", () => {
    const copy = sandboxRefusalCopyFor(
      "connector_offline",
      "connector_offline: no relay for the signing route",
    );
    expect(copy?.headline).toBe("Connector is offline");
    expect(copy?.description).toBe(
      "The private connector for this connection is not connected. Start the connector in that network, then retry.",
    );
    expect(copy?.hostDetail).toBe("no relay for the signing route");
  });

  it("renders connector_offline from a null-code message prefix with the same sentence", () => {
    const copy = sandboxRefusalCopyFor(
      null,
      "connector_offline: no relay for the signing route",
    );
    expect(copy?.headline).toBe("Connector is offline");
    expect(copy?.description).toBe(
      "The private connector for this connection is not connected. Start the connector in that network, then retry.",
    );
    expect(copy?.hostDetail).toBe("no relay for the signing route");
  });

  it("renders authorization_stale from the egress table, with the host's message as detail", () => {
    const copy = sandboxRefusalCopyFor(
      "authorization_stale",
      "authorization_stale: lease expired for db.internal",
    );
    expect(copy?.headline).toBe("Authorization is stale, retry shortly");
    expect(copy?.description).toContain("No grant is missing");
    expect(copy?.hostDetail).toBe("lease expired for db.internal");
  });

  it("matches an egress code by its message prefix when the block carries no code", () => {
    const copy = sandboxRefusalCopyFor(
      null,
      "grant_missing: no grant for db.internal",
    );
    expect(copy?.headline).toBe("No grant for this destination");
    expect(copy?.hostDetail).toBe("no grant for db.internal");
  });

  it("keeps the transcript table's own row for SANDBOX_GUEST_NOT_CONFIGURED, not the egress row", () => {
    const copy = sandboxRefusalCopyFor(
      "SANDBOX_GUEST_NOT_CONFIGURED",
      "SANDBOX_GUEST_NOT_CONFIGURED: setup stopped",
    );
    expect(copy?.headline).toBe("Waiting for this sandbox's setup to finish");
    expect(copy?.headline).not.toBe("Sandbox setup is not finished");
  });

  it("returns null for an unknown code", () => {
    expect(sandboxRefusalCopyFor("ssh_flow_unknown", "boom")).toBeNull();
  });
});

describe("unknownPayerFrozenRefusalCopy", () => {
  it("names no account in the headline and tells no remedy in the description", () => {
    const base = sandboxRefusalCopyFor("SANDBOX_FROZEN", "anything at all");
    if (base === null) throw new Error("SANDBOX_FROZEN has copy");

    const copy = unknownPayerFrozenRefusalCopy(base);

    expect(copy.headline).toBe("This sandbox is out of credits.");
    expect(copy.description).toBe(
      "This sandbox ran out of credits, which ended the turn.",
    );
  });
});
