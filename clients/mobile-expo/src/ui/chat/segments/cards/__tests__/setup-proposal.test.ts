import { describe, expect, it } from "vitest";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  sandboxSetupVersionStatusSchema,
  type SandboxSetupSettings,
  type SandboxSetupVersionStatus,
} from "@/components/sandbox-setup/sandbox-setup-account";
import type { SandboxSetupCheck } from "@/components/sandbox-setup/sandbox-setup-card-model";
import type { Press } from "../../../../settings/machine/sandboxes/setup/store";
import {
  previousSetupBuild,
  pressFailure,
  sendingPart,
  setupActions,
  type SetupActions,
} from "../setup-proposal";

function settings(
  canEdit: boolean,
  savers: SandboxSetupSettings["savers"],
): SandboxSetupSettings {
  return {
    setup: { enabled: true, turnOnCount: 1 },
    canEdit,
    savers,
    waiting: [],
    approved: null,
    running: null,
    history: [],
  };
}

function version(
  state: SandboxSetupVersionStatus["state"],
  sentAt: string | undefined,
): SandboxSetupVersionStatus {
  return sandboxSetupVersionStatusSchema.parse({
    versionId: "00000000-0000-4000-8000-000000000001",
    os: "linux",
    state,
    current: true,
    replaced: false,
    sender: null,
    approver: null,
    discarder: null,
    sentAt,
  });
}

describe("sendingPart", () => {
  const sentAt = "2026-01-02T03:04:05Z";
  const savers = [{ displayName: "Sample Editor" }];

  it("splits a sent version between who can save it and who waits", () => {
    expect(
      sendingPart(settings(true, undefined), version("sent", sentAt)),
    ).toBe("receives");
    expect(sendingPart(settings(false, savers), version("sent", sentAt))).toBe(
      "waits",
    );
  });

  it("offers sending only where somebody else saves", () => {
    expect(
      sendingPart(settings(false, savers), version("ready", undefined)),
    ).toBe("sends");
    expect(
      sendingPart(settings(true, undefined), version("ready", undefined)),
    ).toBeNull();
  });

  it("has no part where the service does not say when it was sent", () => {
    expect(
      sendingPart(settings(true, savers), version("sent", undefined)),
    ).toBeNull();
  });
});

const failing: readonly SandboxSetupCheck[] = [
  { name: "tests", outcome: "failed", detail: null },
];

const base: Parameters<typeof setupActions>[0] = {
  editable: true,
  ready: true,
  part: null,
  mayDiscard: true,
  decidable: true,
  changed: false,
  failing: [],
  canAsk: true,
  savedByViewer: false,
};

function labels(actions: SetupActions): readonly (string | null)[] {
  return [
    actions.primary?.label ?? null,
    actions.secondary?.label ?? null,
    actions.discard?.label ?? null,
  ];
}

describe("setupActions", () => {
  it("lets an editor save or discard a clean proposal", () => {
    const actions = setupActions(base);
    expect(labels(actions)).toEqual(["Save", null, "Discard"]);
    expect(actions.primary).toMatchObject({ decision: "approve" });
  });

  it("declines, rather than discards, a version somebody sent", () => {
    expect(setupActions({ ...base, part: "receives" }).discard).toMatchObject({
      kind: "write",
      message: "decline-version",
    });
  });

  it("sends through the service's part where one member saves for another", () => {
    expect(
      setupActions({ ...base, editable: false, part: "sends" }).primary,
    ).toMatchObject({ kind: "write", message: "send" });
    expect(setupActions({ ...base, editable: false }).primary).toMatchObject({
      kind: "decide",
      decision: "send",
    });
  });

  it("asks for a fix first and keeps the way past failing checks", () => {
    const editor = setupActions({ ...base, failing });
    expect(labels(editor)).toEqual([
      "Ask the bot to fix",
      "Save anyway",
      "Discard",
    ]);
    const member = setupActions({ ...base, failing, editable: false });
    expect(member.secondary).toMatchObject({ decision: "send" });
  });

  it("keeps saving anyway when there is no bot to ask", () => {
    expect(labels(setupActions({ ...base, failing, canAsk: false }))).toEqual([
      null,
      "Save anyway",
      "Discard",
    ]);
  });

  it("offers only discarding before the proposal can be saved or sent", () => {
    expect(
      labels(setupActions({ ...base, editable: false, ready: false })),
    ).toEqual([null, null, "Discard"]);
  });

  it("offers nothing while the two reads are from different turn-ons", () => {
    expect(labels(setupActions({ ...base, decidable: false }))).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("hides discarding from someone who may not", () => {
    expect(setupActions({ ...base, mayDiscard: false }).discard).toBeNull();
  });

  it.each([
    [true, "See what you saved"],
    [false, "See what they saved"],
  ])(
    "asks for an update once another setup was saved (by viewer: %s)",
    (savedByViewer, see) => {
      expect(
        labels(
          setupActions({ ...base, changed: true, failing, savedByViewer }),
        ),
      ).toEqual(["Ask the bot to update", see, "Discard"]);
    },
  );
});

function press(overrides: Partial<Press>): Press {
  return {
    action: "approve",
    sentAt: undefined,
    running: false,
    answered: true,
    refusal: null,
    failed: false,
    ...overrides,
  };
}

describe("pressFailure", () => {
  it("says why a refused press changed nothing", () => {
    expect(pressFailure(press({ refusal: "setup_out_of_date" }), "save")).toBe(
      "Not saved. Another setup was saved first. Nothing changed.",
    );
  });

  it("omits a reason it does not know", () => {
    expect(
      pressFailure(
        press({ action: "send", refusal: "setup_new_code", failed: true }),
        "send",
      ),
    ).toBe("Not sent. Nothing changed.");
  });

  it("names the operation that failed without a refusal", () => {
    expect(pressFailure(press({ failed: true }), "save")).toBe(
      "Could not save setup.",
    );
  });

  it("stays quiet while a press is still running", () => {
    expect(
      pressFailure(press({ running: true, failed: true }), "save"),
    ).toBeNull();
  });
});

type UnfailedBuild = Extract<SandboxSetupBuild, { readonly failedStep: null }>;

function build(
  buildId: string,
  overrides: Partial<
    Pick<UnfailedBuild, "os" | "versionId" | "approvalNumber" | "buildNumber">
  >,
): UnfailedBuild {
  return {
    buildId,
    os: "linux",
    versionId: "earlier",
    turnOnCount: 1,
    approvalNumber: 2,
    buildNumber: 1,
    state: "built",
    failedStep: null,
    failureKind: null,
    reason: "approval",
    startedAt: 1,
    endedAt: 2,
    imageCreatedAt: 2,
    costMillicredits: 0,
    payer: null,
    stage: "ready",
    ...overrides,
  };
}

describe("previousSetupBuild", () => {
  const approved = {
    versionId: "current",
    approvalNumber: 3,
    approvedAt: "2026-01-02T03:04:05Z",
    approver: null,
    repositories: [],
    script: null,
  };

  it("returns the newest built image of an earlier setup", () => {
    const builds: readonly SandboxSetupBuild[] = [
      build("current", { versionId: "current", approvalNumber: 3 }),
      build("rebuilt-current", { versionId: "current" }),
      build("newer-approval", { approvalNumber: 4 }),
      build("windows", { os: "windows" }),
      build("no-image", { buildNumber: null }),
      { ...build("nothing-new", {}), state: "nothing-new" },
      build("wanted", {}),
      build("older", { approvalNumber: 1 }),
    ];
    expect(previousSetupBuild(builds, "linux", approved)?.buildId).toBe(
      "wanted",
    );
  });

  it("returns nothing when only the current setup was built", () => {
    expect(
      previousSetupBuild(
        [build("current", { versionId: "current", approvalNumber: 3 })],
        "linux",
        approved,
      ),
    ).toBeNull();
  });
});
