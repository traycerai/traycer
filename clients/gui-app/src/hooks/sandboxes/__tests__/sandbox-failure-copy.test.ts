import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  sandboxCreateFailureMessage,
  sandboxFailureMessage,
  sandboxFailureMessageFor,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import { installRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { refusal } from "./sandbox-binding-fixture";

type RefusedFailure = Extract<
  SandboxControlFailure,
  { readonly kind: "refused" }
>;

function refused(
  code: string,
  detail: {
    readonly reason: string | null;
    readonly shortfallMc: number | null;
  },
): RefusedFailure {
  return {
    kind: "refused",
    status: 400,
    code,
    reason: detail.reason,
    shortfallMc: detail.shortfallMc,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

const NO_DETAIL = { reason: null, shortfallMc: null };

describe("sandboxFailureMessage", () => {
  it("tells an unauthorized failure to sign in and a network error to retry, never echoing detail", () => {
    expect(sandboxFailureMessage({ kind: "unauthorized" })).toBe(
      "Sign in again to try that.",
    );
    const message = sandboxFailureMessage({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
    expect(message).toBe("Couldn't reach Traycer. Try again in a moment.");
  });

  it("words a rename authn cannot take as a retry, not the generic refusal", () => {
    expect(
      sandboxFailureMessage(refused("rename_unavailable", NO_DETAIL)),
    ).toBe("Couldn't rename the sandbox. Try again in a moment.");
  });

  it("reports a failed sandbox action without promising recovery", () => {
    expect(sandboxFailureMessage(refused("provider_failed", NO_DETAIL))).toBe(
      "Couldn't complete the sandbox action.",
    );
  });

  it("tells the person a suspend that went unanswered stays awake", () => {
    const failure = {
      ...refused("provider_failed", NO_DETAIL),
      status: 502,
      failureCode: "suspend-unanswered",
    };
    expect(sandboxFailureMessage(failure)).toBe(
      "The sandbox didn't answer, so it stays awake. Try again, or stop it.",
    );
  });

  it.each([
    "start:firecracker-node-slot-unavailable",
    "resume:firecracker-node-slot-unavailable",
  ] as const)(
    "words files still saving ahead of plain no-room for %s",
    (failureCode) => {
      const base = {
        ...refused("provider_failed", NO_DETAIL),
        status: 502,
        failureCode,
      };
      expect(sandboxFailureMessage(base)).toBe(
        "No room to start this sandbox right now. Its files are safe.",
      );
      expect(sandboxFailureMessage({ ...base, filesStillSaving: true })).toBe(
        "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
      );
    },
  );

  it.each([
    "start:firecracker-node-unanswered",
    "resume:firecracker-node-unanswered",
  ] as const)("words an unanswered wake refusal for %s", (failureCode) => {
    const failure = {
      ...refused("provider_failed", NO_DETAIL),
      status: 502,
      failureCode,
    };
    expect(sandboxFailureMessage(failure)).toBe(
      "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
    );
  });

  it.each(["firecracker-no-capacity", "no_capacity"])(
    "names unavailable room for a failed create with %s",
    (failureCode) => {
      const failure = {
        ...refused("provider_failed", NO_DETAIL),
        status: 502,
        failureCode,
      };
      expect(sandboxCreateFailureMessage(failure, null)).toBe(
        "No room for this sandbox right now.",
      );
    },
  );

  it("says the image failed verification for a refused create, start and resume", () => {
    const failure = (failureCode: string) => ({
      ...refused("provider_failed", NO_DETAIL),
      failureCode,
    });
    expect(
      sandboxCreateFailureMessage(
        failure("firecracker-node-template-mismatch"),
        null,
      ),
    ).toBe("The sandbox image failed verification. It couldn't start.");
    expect(
      sandboxFailureMessage(
        failure("start:firecracker-node-template-mismatch"),
      ),
    ).toBe("The sandbox image failed verification. The sandbox was stopped.");
    // A refused Resume leaves the sandbox suspended, not stopped.
    expect(
      sandboxFailureMessage(
        failure("resume:firecracker-node-template-mismatch"),
      ),
    ).toBe("The sandbox image failed verification. It couldn't start.");
  });

  it("does not treat an unknown failure code as a full provider", () => {
    const failure = {
      ...refused("provider_failed", NO_DETAIL),
      failureCode: "unexpected-no-capacity",
    };
    expect(sandboxCreateFailureMessage(failure, null)).toBe(
      "Couldn't complete the sandbox action.",
    );
  });

  it("words the frozen and busy refusals the card and the tile surface", () => {
    expect(sandboxFailureMessage(refused("sandbox_frozen", NO_DETAIL))).toBe(
      "This sandbox is out of credits. Add credits to wake it.",
    );
    expect(sandboxFailureMessage(refused("sandbox_busy", NO_DETAIL))).toContain(
      "stays awake",
    );
    expect(
      sandboxFailureMessage(refused("sandbox_transition_conflict", NO_DETAIL)),
    ).toContain("changing state");
    expect(sandboxFailureMessage(refused("sandbox_not_found", NO_DETAIL))).toBe(
      "This sandbox no longer exists.",
    );
    expect(
      sandboxFailureMessage(refused("verb_not_available", NO_DETAIL)),
    ).toBe("This action isn't available yet.");
  });

  it("names the credits to add when the gate knows the shortfall and not when it does not", () => {
    expect(
      sandboxFailureMessage(
        refused("insufficient_credit", {
          reason: "denied",
          shortfallMc: 7_000,
        }),
      ),
    ).toBe(
      "Your credits don't cover an hour of this sandbox. Add $7.00 and try again.",
    );
    expect(
      sandboxFailureMessage(
        refused("insufficient_credit", { reason: "denied", shortfallMc: null }),
      ),
    ).toBe("Your credits don't cover an hour of this sandbox.");
  });

  it("rounds the credits to add UP, so the retry is not refused again by a rounded-down top-up", () => {
    expect(
      sandboxFailureMessage(
        refused("insufficient_credit", {
          reason: "denied",
          shortfallMc: 10_100,
        }),
      ),
    ).toBe(
      "Your credits don't cover an hour of this sandbox. Add $11 and try again.",
    );
  });

  it("says the server's sentence for a credit refusal that carries one, and the team allowance copy without it", () => {
    const seatWaiting =
      "Your seat on this team is waiting on payment. You can use team credits once the payment goes through.";
    const teamAllowance: RefusedFailure = {
      ...refused("insufficient_credit", {
        reason: "denied",
        shortfallMc: null,
      }),
      creditSource: "team-allowance",
    };
    expect(
      sandboxFailureMessage({ ...teamAllowance, message: seatWaiting }),
    ).toBe(seatWaiting);
    expect(sandboxFailureMessage(teamAllowance)).toBe(
      "Your team allowance doesn't cover an hour of this sandbox.",
    );
  });

  it("reads the gate's other verdicts as what they are", () => {
    expect(
      sandboxFailureMessage(
        refused("insufficient_credit", {
          reason: "unverified",
          shortfallMc: 50,
        }),
      ),
    ).toContain("couldn't confirm your credit balance");
    expect(
      sandboxFailureMessage(
        refused("insufficient_credit", {
          reason: "unsupported-subscription",
          shortfallMc: null,
        }),
      ),
    ).toBe("Your plan doesn't include sandboxes.");
  });

  it("words each shape bound and falls back for an unknown one", () => {
    expect(
      sandboxFailureMessage(
        refused("shape_not_offered", {
          reason: "disk-out-of-range",
          shortfallMc: null,
        }),
      ),
    ).toBe("That disk size is outside what's offered.");
    expect(
      sandboxFailureMessage(
        refused("shape_not_offered", {
          reason: "new-bound",
          shortfallMc: null,
        }),
      ),
    ).toBe("That size is outside what's offered.");
  });

  it("gives a shape reason named like an inherited member the fallback sentence", () => {
    expect(
      sandboxFailureMessage(
        refused("shape_not_offered", {
          reason: "constructor",
          shortfallMc: null,
        }),
      ),
    ).toBe("That size is outside what's offered.");
  });

  it("gives the two recognized 403 refusals their permission and owner remedies", () => {
    expect(
      sandboxFailureMessage(refused("pod_add_admin_only", NO_DETAIL)),
    ).toBe("Only a team admin can add an Automations sandbox for this team.");
    expect(
      sandboxCreateFailureMessage(
        refused("create_principal_mismatch", NO_DETAIL),
        null,
      ),
    ).toBe(
      "This sandbox can't be created for the selected owner. Choose another owner and try again.",
    );
  });

  it("words a plan too small to run a sandbox", () => {
    expect(
      sandboxFailureMessage(
        refused("shape_not_offered", {
          reason: "provider-plan-too-small",
          shortfallMc: null,
        }),
      ),
    ).toBe("This account's sandbox plan can't run a sandbox yet.");
  });

  it("words a withdrawn operating system's own sentence, never the generic fallback", () => {
    const message = sandboxFailureMessage(
      refused("shape_not_offered", {
        reason: "provider-withdrawn",
        shortfallMc: null,
      }),
    );
    expect(message).toBe(
      "That operating system isn't offered for new sandboxes any more.",
    );
  });

  it("shows a full team's server sentence verbatim, and a fallback when it sends none", () => {
    const sentence = "Every pod of Alpha is full. Ask an admin to add one.";
    expect(
      sandboxFailureMessage({
        kind: "refused",
        status: 409,
        code: "team_pods_full",
        reason: null,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: sentence,
      }),
    ).toBe(sentence);
    expect(sandboxFailureMessage(refused("team_pods_full", NO_DETAIL))).toBe(
      "Every team sandbox is full; ask an admin to add one.",
    );
  });

  it("falls back to the fixed team-pods-full sentence when the server's message is empty", () => {
    expect(
      sandboxFailureMessage({
        kind: "refused",
        status: 409,
        code: "team_pods_full",
        reason: null,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: "",
      }),
    ).toBe("Every team sandbox is full; ask an admin to add one.");
  });

  it("treats a code that is an Object.prototype name as unknown, not as a lookup hit", () => {
    for (const code of [
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
    ]) {
      expect(sandboxFailureMessage(refused(code, NO_DETAIL))).toBe(
        "Traycer refused that request.",
      );
    }
  });

  it("never shows a message the server sends with any other code", () => {
    expect(
      sandboxFailureMessage({
        kind: "refused",
        status: 409,
        code: "sandbox_busy",
        reason: null,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: "raw server text",
      }),
    ).toContain("stays awake");
  });

  it("says the server refused for a code this build does not know, never the raw code", () => {
    const message = sandboxFailureMessage(
      refused("something_from_the_future", NO_DETAIL),
    );
    expect(message).toBe("Traycer refused that request.");
  });
});

describe("sandboxCreateFailureMessage", () => {
  it.each(["no_capacity", "firecracker-no-capacity"] as const)(
    "gives the retry guidance for provider capacity failure %s",
    (failureCode) => {
      const failure = {
        ...refusal(502, "provider_failed"),
        failureCode,
      };

      expect(sandboxCreateFailureMessage(failure, null)).toBe(
        "No room for this sandbox right now.",
      );
    },
  );

  it("names the picked team when the environment is not the caller's", () => {
    expect(
      sandboxCreateFailureMessage(
        refusal(404, "environment_not_found"),
        "acme",
      ),
    ).toBe("You are not a member of acme.");
  });

  it("falls back to the plain refusal copy for that code when no team was picked", () => {
    const failure = refusal(404, "environment_not_found");
    const message = sandboxCreateFailureMessage(failure, null);
    expect(message).toBe(sandboxFailureMessage(failure));
    expect(message).not.toContain("acme");
  });

  it("says Traycer could not check where the sandbox belongs when the environment check was unavailable", () => {
    expect(
      sandboxCreateFailureMessage(
        refusal(503, "environment_unavailable"),
        "acme",
      ),
    ).toBe(
      "Traycer couldn't check where this sandbox belongs. Try again in a moment.",
    );
    expect(
      sandboxCreateFailureMessage(
        refusal(503, "environment_unavailable"),
        null,
      ),
    ).toBe(
      "Traycer couldn't check where this sandbox belongs. Try again in a moment.",
    );
  });

  it("passes any other code through to the shared copy, team or not", () => {
    for (const code of [
      "insufficient_credit",
      "provider_unavailable",
      "something_from_the_future",
    ]) {
      const failure = refusal(402, code);
      expect(sandboxCreateFailureMessage(failure, "acme")).toBe(
        sandboxFailureMessage(failure),
      );
      expect(sandboxCreateFailureMessage(failure, null)).toBe(
        sandboxFailureMessage(failure),
      );
    }
  });

  it("passes a failure that is not a refusal through to the shared copy", () => {
    const failure: SandboxControlFailure = {
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    };
    expect(sandboxCreateFailureMessage(failure, "acme")).toBe(
      "Couldn't reach Traycer. Try again in a moment.",
    );
  });
});

describe.each(BUYING_CASES)(
  "a credit refusal's words on $name",
  (buyingCase) => {
    beforeEach(() => {
      const appStorefront = enterBuyingCase(buyingCase);
      installRunnerHostSnapshot(createFakeRunnerHost({ appStorefront }));
    });

    afterEach(leaveBuyingCase);

    function personalShortfall(): RefusedFailure {
      return {
        ...refused("insufficient_credit", {
          reason: "denied",
          shortfallMc: 1_250,
        }),
        creditSource: "personal",
      };
    }

    it("says a frozen sandbox is out of credits", () => {
      expect(sandboxFailureMessage(refused("sandbox_frozen", NO_DETAIL))).toBe(
        {
          link: "This sandbox is out of credits. Add credits to wake it.",
          words:
            "This sandbox is out of credits. You can add credit on our website.",
          nothing: "This sandbox is out of credits.",
        }[buyingCase.offer],
      );
    });

    it("says the credits are too few, with the amount only where it is said", () => {
      expect(sandboxFailureMessage(personalShortfall())).toBe(
        {
          link: "Your credits don't cover an hour of this sandbox. Add $1.25 and try again.",
          words:
            "Your credits don't cover an hour of this sandbox. You can add credit on our website.",
          nothing: "Your credits don't cover an hour of this sandbox.",
        }[buyingCase.offer],
      );
    });

    it("never sends someone to add credit to an allowance", () => {
      const message = sandboxFailureMessage({
        ...personalShortfall(),
        creditSource: "team-allowance",
      });

      expect(message).toBe(
        {
          link: "Your team allowance doesn't cover an hour of this sandbox. Add $1.25 and try again.",
          words: "Your team allowance doesn't cover an hour of this sandbox.",
          nothing: "Your team allowance doesn't cover an hour of this sandbox.",
        }[buyingCase.offer],
      );
    });

    it.each([
      {
        code: "sandbox_frozen",
        said: "This sandbox is out of credits. Acme's bundle is out.",
      },
      {
        code: "insufficient_credit",
        said: "The team's credits don't cover an hour of this sandbox.",
      },
    ])(
      "tells a member who may not buy the same thing for $code",
      ({ code, said }) => {
        const failure: RefusedFailure = {
          ...refused(code, { reason: "denied", shortfallMc: 1_250 }),
          creditSource: "team",
        };

        expect(
          sandboxFailureMessageFor(failure, sandboxFailureMessage(failure), {
            buysTeamCredits: false,
            teamName: "Acme",
            paysForOwn: false,
            offer: buyingCase.offer,
          }),
        ).toBe(said);
      },
    );
  },
);
