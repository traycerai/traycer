import { describe, expect, it } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { FallbackTargetSkip } from "@traycer/protocol/host/chat-fallback";
import {
  chatRunSettings,
  fallbackModelTarget,
  fallbackProfileTarget,
  fallbackSkip,
  listTargetsResponse,
  providerProfile,
} from "@/components/chat/fallback/__tests__/fallback-fixtures";
import { providerCliState } from "@/components/chat/fallback/__tests__/routing-picker-kit";
import type { ModelOption } from "@/components/home/data/landing-options";
import {
  chosenRun,
  failedRun,
  leavesFailedRun,
  lostSpeed,
  sameRun,
  startingRun,
  type Picked,
  type Targets,
} from "../destination";

const failed: ChatRunSettings = {
  ...chatRunSettings({
    harnessId: "claude",
    model: "model-a",
    profileId: "work",
  }),
  serviceTier: "fast",
  reasoningEffort: "high",
  ultracode: true,
};

function model(slug: string, tiers: readonly string[]): ModelOption {
  return {
    harnessId: "claude",
    slug,
    label: `Label ${slug}`,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "high"].map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: null,
    supportedServiceTiers: tiers.map((id) => ({
      id,
      label: `Speed ${id}`,
      description: null,
    })),
    metadata: {},
  };
}

function picked(
  selection: Partial<Picked["selection"]>,
  reasoning: string,
  selectedModel: ModelOption | null,
): Picked {
  return {
    selection: {
      harnessId: "claude",
      modelSlug: "model-a",
      profileId: "work",
      ...selection,
    },
    reasoning,
    selectedModel,
  };
}

function targets(overrides: Partial<Targets>): Targets {
  return {
    ...listTargetsResponse({
      outcome: "listed",
      failedTuple: null,
      profileTargets: [],
      modelTargets: [],
      modelTargetsSkip: null,
    }),
    ...overrides,
  };
}

describe("sameRun", () => {
  it("matches an equal copy", () => {
    expect(sameRun(failed, { ...failed })).toBe(true);
  });

  it.each<Partial<ChatRunSettings>>([
    { profileId: null },
    { serviceTier: null },
    { reasoningEffort: "low" },
    { permissionMode: "full_access" },
    { ultracode: false },
  ])("tells runs apart by %o", (change) => {
    expect(sameRun(failed, { ...failed, ...change })).toBe(false);
  });
});

describe("failedRun", () => {
  it("keeps the known run until the list names one", () => {
    expect(failedRun(undefined, failed)).toBe(failed);
    expect(failedRun(targets({}), failed)).toBe(failed);
  });

  it("carries Ultracode onto a listed Claude run only", () => {
    const listed = { ...failed, ultracode: false, model: "listed" };
    expect(failedRun(targets({ failedTuple: listed }), failed)).toEqual({
      ...listed,
      ultracode: true,
    });
    expect(
      failedRun(
        targets({ failedTuple: { ...listed, harnessId: "codex" } }),
        failed,
      ).ultracode,
    ).toBe(false);
  });
});

describe("startingRun", () => {
  function account(selectable: boolean, skip: FallbackTargetSkip | null) {
    return fallbackProfileTarget({
      profileId: "spare",
      label: "Spare",
      severity: "normal",
      usedPercent: null,
      recommended: true,
      selectable,
      skip,
    });
  }

  it("opens on the recommended account with the failed run's model", () => {
    expect(
      startingRun(targets({ profileTargets: [account(true, null)] }), failed),
    ).toEqual({ ...failed, profileId: "spare" });
  });

  it.each([
    account(false, null),
    account(true, fallbackSkip({ reason: "rate-limited", label: "No usage" })),
  ])("stays on the failed run for an unusable account", (unusable) => {
    expect(startingRun(targets({ profileTargets: [unusable] }), failed)).toBe(
      failed,
    );
  });

  it("stays on the failed run when nothing was listed", () => {
    expect(
      startingRun(
        targets({
          outcome: "no_active_traversal",
          profileTargets: [account(true, null)],
        }),
        failed,
      ),
    ).toBe(failed);
  });
});

describe("chosenRun", () => {
  it("waits for the model to be known", () => {
    expect(
      chosenRun(picked({ modelSlug: "" }, "high", null), undefined, failed),
    ).toBeNull();
  });

  it("keeps the speed tier the picked model offers", () => {
    expect(
      chosenRun(
        picked({ modelSlug: "model-b" }, "low", model("model-b", ["fast"])),
        undefined,
        failed,
      ),
    ).toEqual({ ...failed, model: "model-b", reasoningEffort: "low" });
  });

  it("drops the speed tier the picked model does not offer", () => {
    expect(
      chosenRun(
        picked({ modelSlug: "model-b" }, "", model("model-b", [])),
        undefined,
        failed,
      ),
    ).toMatchObject({ serviceTier: null, reasoningEffort: null });
  });

  it("does not carry Ultracode to another harness", () => {
    expect(
      chosenRun(
        picked({ harnessId: "codex", modelSlug: "model-c" }, "high", null),
        undefined,
        failed,
      ),
    ).toMatchObject({ harnessId: "codex", ultracode: false });
  });

  it("sends the computer's listed target at its default effort, with its own speed rule", () => {
    const listed: ChatRunSettings = {
      ...failed,
      model: "model-b",
      reasoningEffort: null,
      permissionMode: "full_access",
      serviceTier: "other",
      ultracode: false,
    };
    const list = targets({
      modelTargets: [
        fallbackModelTarget({
          groupId: "group",
          harnessId: "claude",
          modelFamily: "family",
          model: "model-b",
          reasoningEffort: null,
          profileId: "work",
          severity: "normal",
          usedPercent: null,
          target: listed,
          warnings: [],
          selectable: true,
          skip: null,
        }),
      ],
    });
    expect(
      chosenRun(
        picked({ modelSlug: "model-b" }, "high", model("model-b", ["fast"])),
        list,
        failed,
      ),
    ).toEqual({ ...listed, serviceTier: "fast", ultracode: true });
  });
});

describe("leavesFailedRun", () => {
  const providers = {
    providers: [
      providerCliState({
        providerId: "claude-code",
        profiles: [
          {
            ...providerProfile({
              profileId: "work",
              kind: "managed",
              label: "Work",
              authenticated: true,
            }),
            aliases: ["folded"],
          },
          providerProfile({
            profileId: "spare",
            kind: "managed",
            label: "Spare",
            authenticated: true,
          }),
        ],
      }),
    ],
    native: null,
  };

  it("goes nowhere when the pick is the failed run", () => {
    expect(
      leavesFailedRun(picked({}, "high", null), "high", failed, providers),
    ).toBe(false);
    expect(
      leavesFailedRun(
        picked({}, "", null),
        "",
        { ...failed, reasoningEffort: null },
        providers,
      ),
    ).toBe(false);
  });

  it("treats two ids of one folded account as the same", () => {
    expect(
      leavesFailedRun(
        picked({ profileId: "folded" }, "high", null),
        "high",
        failed,
        providers,
      ),
    ).toBe(false);
  });

  it("leaves for another account, or an id it cannot resolve", () => {
    const spare = picked({ profileId: "spare" }, "high", null);
    expect(leavesFailedRun(spare, "high", failed, providers)).toBe(true);
    expect(
      leavesFailedRun(
        picked({ profileId: "folded" }, "high", null),
        "high",
        failed,
        undefined,
      ),
    ).toBe(true);
  });

  it("leaves on a different effort alone", () => {
    expect(
      leavesFailedRun(picked({}, "low", null), "low", failed, providers),
    ).toBe(true);
  });
});

describe("lostSpeed", () => {
  const before = model("model-a", ["fast"]);
  const without = model("model-b", []);
  const slowed = { ...failed, model: "model-b", serviceTier: null };

  it("is silent when the speed comes along or there was none", () => {
    expect(
      lostSpeed(failed, before, picked({}, "high", before), failed),
    ).toBeNull();
    expect(
      lostSpeed(
        { ...failed, serviceTier: null },
        before,
        picked({}, "high", without),
        slowed,
      ),
    ).toBeNull();
  });

  it("names the lost speed as the failed model did", () => {
    expect(lostSpeed(failed, before, picked({}, "high", without), slowed)).toBe(
      "Speed fast isn't available on Label model-b. No Speed tier is selected.",
    );
  });

  it("says it could not confirm the speed on an unread model", () => {
    expect(lostSpeed(failed, null, picked({}, "high", null), slowed)).toBe(
      "Couldn't confirm fast on model-b. No Speed tier is selected.",
    );
  });
});
