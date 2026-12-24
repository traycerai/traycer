import { describe, expect, it } from "vitest";
import {
  draftHostHold,
  type NewBotTabHost,
} from "@/hooks/host/use-new-bot-tab-host";
import {
  computerRow,
  leasesOf,
  newBotFacts,
} from "@/lib/composer/__tests__/new-bot-host-fixture";
import { newBotHost } from "@/lib/composer/new-bot-host";

const machine = computerRow("pc-this", {
  owner: { kind: "own" },
  local: true,
  offline: false,
});

function ruleWith(ownerRead: boolean, taskPin: string | null): NewBotTabHost {
  const answer = newBotHost(
    newBotFacts({ hosts: [machine], leases: leasesOf("ready", "pc-this") }),
  );
  return {
    answer: { ...answer, ownerRead },
    taskPin,
    hostsKnown: true,
    hosts: [machine],
  };
}

describe("draftHostHold", () => {
  it("holds Send while the owner of the machine the rule shows is still being read", () => {
    expect(
      draftHostHold(
        ruleWith(false, null),
        { hostId: "pc-this", chosenBy: "rule" },
        false,
      ),
    ).toEqual({ held: true, hint: null });
  });

  it.each([
    ["the owner is read", ruleWith(true, null), "rule"],
    ["a person picked the host", ruleWith(false, null), "person"],
    ["the task's pin names the host", ruleWith(false, "pc-this"), "rule"],
  ] as const)("does not hold Send when %s", (_name, rule, chosenBy) => {
    expect(draftHostHold(rule, { hostId: "pc-this", chosenBy }, false)).toEqual(
      { held: false, hint: null },
    );
  });
});
