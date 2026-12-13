import { describe, expect, it } from "vitest";
import type {
  SandboxMember,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  awakeSandboxCount,
  groupComposerHostOptions,
  hostOptionCanActivate,
  hostOptionPickerGroup,
} from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const VIEWER = { userId: "user-me" };
const ME: SandboxMember = { userId: "user-me", displayName: "Me" };
const ADA: SandboxMember = { userId: "user-ada", displayName: "Ada" };

function sandboxRow(
  hostId: string,
  input: {
    readonly teamOwned: boolean;
    readonly summary: Partial<SandboxSummary>;
    readonly state?: "awake" | "suspended";
  },
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    kind: "sandbox",
    isLocalMachine: false,
    sandbox: {
      state: input.state ?? "awake",
      frozen: false,
      summary: sandboxSummaryFixture({
        id: `sbx-${hostId}`,
        hostId,
        ...input.summary,
      }),
      ownerKind: input.teamOwned ? "team" : "user",
      teamOwned: input.teamOwned,
    },
  });
}

const personalComputer = hostScopeOptionFixture({ hostId: "laptop" });

describe("hostOptionPickerGroup in the composer mode", () => {
  it("offers a confirmed teammate's team sandbox the viewer neither started nor kept", () => {
    const row = sandboxRow("team-a", {
      teamOwned: true,
      summary: { createdBy: ADA, keptBy: null },
    });
    expect(hostOptionPickerGroup(row, false, VIEWER)).toBe("sandbox");
    expect(hostOptionPickerGroup(row, false, null)).toBe("sandbox");
  });

  it("shows a team sandbox the viewer started", () => {
    const row = sandboxRow("team-a", {
      teamOwned: true,
      summary: { createdBy: ME },
    });
    expect(hostOptionPickerGroup(row, false, VIEWER)).toBe("sandbox");
  });

  it("shows a teammate's team sandbox the viewer kept", () => {
    const row = sandboxRow("team-a", {
      teamOwned: true,
      summary: { createdBy: ADA, keptBy: ME },
    });
    expect(hostOptionPickerGroup(row, false, VIEWER)).toBe("sandbox");
  });

  it("hides every team sandbox from a signed-out viewer", () => {
    const row = sandboxRow("team-a", {
      teamOwned: true,
      summary: { createdBy: ME },
    });
    expect(hostOptionPickerGroup(row, false, { userId: null })).toBe("hidden");
  });

  it("counts a personal non-burst sandbox as the viewer's although its createdBy is null", () => {
    const row = sandboxRow("mine", {
      teamOwned: false,
      summary: { createdBy: null },
    });
    expect(hostOptionPickerGroup(row, false, VIEWER)).toBe("sandbox");
  });

  it("offers a burst sandbox in a picker and files it as an agent sandbox only on the host list", () => {
    const row = sandboxRow("burst", {
      teamOwned: false,
      summary: { burst: true, createdBy: ME },
    });
    expect(hostOptionPickerGroup(row, false, VIEWER)).toBe("sandbox");
    expect(hostOptionPickerGroup(row, false, null)).toBe("sandbox");
    expect(hostOptionPickerGroup(row, true, null)).toBe("agent-sandbox");
  });

  it("never offers Activate for a team sandbox, whoever started it, though the picker lists it", () => {
    const strangers = sandboxRow("team-a", {
      teamOwned: true,
      summary: { createdBy: ADA },
    });
    expect(hostOptionPickerGroup(strangers, false, VIEWER)).toBe("sandbox");
    expect(hostOptionCanActivate(strangers)).toBe(false);
  });
});

describe("groupComposerHostOptions", () => {
  it("returns Yours, Sandboxes you started, and Other sandboxes for teammates' and burst ones, in list order", () => {
    const own = sandboxRow("own", { teamOwned: false, summary: {} });
    const startedTeam = sandboxRow("team-started", {
      teamOwned: true,
      summary: { createdBy: ME },
    });
    const keptTeam = sandboxRow("team-kept", {
      teamOwned: true,
      summary: { createdBy: ADA, keptBy: ME },
    });
    const strangers = sandboxRow("team-other", {
      teamOwned: true,
      summary: { createdBy: ADA },
    });
    const burst = sandboxRow("burst", {
      teamOwned: false,
      summary: { burst: true },
    });
    const startedBurst = sandboxRow("team-started-burst", {
      teamOwned: true,
      summary: { burst: true, createdBy: ME },
    });

    const groups = groupComposerHostOptions(
      [
        startedTeam,
        personalComputer,
        strangers,
        own,
        burst,
        keptTeam,
        startedBurst,
      ],
      VIEWER,
    );

    expect(groups.yours.map((host) => host.hostId)).toEqual(["laptop"]);
    expect([...groups.started.map((host) => host.hostId)].sort()).toEqual([
      "own",
      "team-kept",
      "team-started",
    ]);
    expect([...groups.other.map((host) => host.hostId)].sort()).toEqual([
      "burst",
      "team-other",
      "team-started-burst",
    ]);
  });

  it("offers a signed-out viewer no team sandbox, started or other", () => {
    const strangers = sandboxRow("team-other", {
      teamOwned: true,
      summary: { createdBy: ADA },
    });
    const groups = groupComposerHostOptions([strangers], { userId: null });
    expect(groups.started).toEqual([]);
    expect(groups.other).toEqual([]);
  });
});

describe("awakeSandboxCount", () => {
  it("counts the awake sandboxes that are not frozen", () => {
    const awake = sandboxRow("a", { teamOwned: false, summary: {} });
    const asleep = sandboxRow("b", {
      teamOwned: false,
      summary: {},
      state: "suspended",
    });
    expect(awakeSandboxCount([awake, asleep, personalComputer])).toBe(1);
  });
});
