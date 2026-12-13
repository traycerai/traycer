import { expect, it } from "vitest";
import { appWideHostOptions } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

it("offers the app-wide menu the personal computer first, then only the authorized personal burst sandbox", () => {
  const teamBurst = hostScopeOptionFixture({
    hostId: "team-burst",
    kind: "sandbox",
    isLocalMachine: false,
    isActive: false,
    sandbox: {
      state: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "team-burst", burst: true }),
      ownerKind: "unknown",
      teamOwned: true,
    },
  });
  const ownBurst = hostScopeOptionFixture({
    hostId: "own-burst",
    kind: "sandbox",
    isLocalMachine: false,
    isActive: false,
    sandbox: {
      state: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "own-burst", burst: true }),
      ownerKind: "unknown",
      teamOwned: false,
    },
  });
  const mine = hostScopeOptionFixture({
    hostId: "mine",
    isLocalMachine: false,
  });

  expect(
    appWideHostOptions([teamBurst, ownBurst, mine], null).map(
      (host) => host.hostId,
    ),
  ).toEqual(["mine", "own-burst"]);
});
