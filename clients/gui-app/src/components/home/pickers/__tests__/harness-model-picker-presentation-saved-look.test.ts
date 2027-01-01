import { describe, expect, it, vi } from "vitest";
import { deriveHarnessModelPickerPresentation } from "@/components/home/pickers/harness-model-picker-presentation";
import { chatMaxModeContextForToolbar } from "@/components/home/data/model-max-mode";
import type { SavedModelLook } from "@/components/chat/chat-model-label";
import type { ModelOption } from "@/components/home/data/landing-options";

const MODEL: ModelOption = {
  harnessId: "cursor",
  slug: "m",
  label: "Model",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [
    { id: "low", label: "A little", description: null },
    { id: "medium", label: "Some", description: null },
  ],
  defaultServiceTier: null,
  supportedServiceTiers: [
    { id: "ultrafast", label: "Ultrafast", description: null },
  ],
  metadata: maxModeOf([null, "medium"]),
};

const CLAUDE_DEFAULT: ModelOption = {
  ...MODEL,
  harnessId: "claude",
  slug: "default",
  label: "Default (Sonnet 4.6)",
  metadata: { resolvedModel: "claude-opus-5-6" },
};

function maxModeOf(efforts: ReadonlyArray<string | null>) {
  return {
    maxMode: {
      chat: efforts.map((reasoningEffort) => ({
        reasoningEffort,
        fast: false,
      })),
      judge: [],
      fastServiceTierId: null,
    },
  };
}

const KEPT: SavedModelLook = {
  name: "Model",
  model: MODEL,
  waiting: true,
  account: { profileId: "p", accentColor: null, label: "Work" },
};

function chipOf(input: {
  readonly savedLook: SavedModelLook | null;
  readonly selectedModel: ModelOption | null;
  readonly effort: string;
  readonly tier: string;
}) {
  const { savedLook, selectedModel, effort, tier } = input;
  return deriveHarnessModelPickerPresentation({
    selection: { harnessId: "cursor", modelSlug: "m", profileId: "p" },
    models: [],
    selectedModel,
    listedModel: null,
    heldModelName: "Model",
    savedLook,
    reasoningFooter: {
      value: effort,
      options: selectedModel?.supportedReasoningEfforts ?? [],
      disabled: false,
      onChange: vi.fn(),
    },
    serviceTierFooter: { selectedModel, value: tier, onChange: vi.fn() },
    maxModeContext: chatMaxModeContextForToolbar(effort, tier),
    harnessesPending: true,
    modelsPending: true,
    selectedHarnessAvailable: false,
    selectedHarnessProfiles: [],
    selectedHarnessRemovedProfiles: [],
  });
}

describe("the model chip before the computer's lists are there", () => {
  it.each([
    { held: "", listedModel: null, label: "Default" },
    { held: "Default (Opus 5.6)", listedModel: null, label: "Default" },
    {
      held: "Default",
      listedModel: CLAUDE_DEFAULT,
      label: "Default (Opus 5.6)",
    },
  ])(
    "names Claude's default from its listed row alone ($held, $label)",
    ({ held, listedModel, label }) => {
      expect(
        deriveHarnessModelPickerPresentation({
          selection: {
            harnessId: "claude",
            modelSlug: "default",
            profileId: null,
          },
          models: [],
          selectedModel: null,
          listedModel,
          heldModelName: held,
          savedLook: null,
          reasoningFooter: null,
          serviceTierFooter: null,
          harnessesPending: false,
          modelsPending: true,
          selectedHarnessAvailable: true,
          selectedHarnessProfiles: [],
          selectedHarnessRemovedProfiles: [],
        }).label,
      ).toBe(label);
    },
  );

  it("draws the chat's own effort and speed on the row its tab kept", () => {
    expect(
      chipOf({
        savedLook: KEPT,
        selectedModel: null,
        effort: "low",
        tier: "ultrafast",
      }),
    ).toMatchObject({
      reasoningLabel: "A little",
      reasoningStep: { index: 0, count: 2 },
      activeServiceTierLabel: "Ultrafast",
      serviceTierActive: true,
      maxModeRequired: false,
      profileLabel: "Work",
      profileAccentDot: KEPT.account,
      isLoading: false,
    });
  });

  it("names an effort and a speed that the kept row does not list yet", () => {
    const own = { selectedModel: null, effort: "xhigh", tier: "priority" };
    expect(chipOf({ ...own, savedLook: KEPT })).toMatchObject({
      reasoningLabel: "Extra high",
      reasoningStep: { index: null, count: 2 },
      activeServiceTierLabel: "Fast",
      maxModeRequired: false,
    });
    const plain = { ...MODEL, supportedReasoningEfforts: [] };
    expect(
      chipOf({ ...own, savedLook: { ...KEPT, model: plain } }),
    ).toMatchObject({ reasoningLabel: "Extra high", reasoningStep: null });
  });

  it.each([
    { tier: "", label: null, maxModeRequired: true },
    { tier: "priority", label: "Fast", maxModeRequired: false },
  ])(
    "claims Max Mode only for a speed that the kept row knows ($tier)",
    ({ tier, label, maxModeRequired }) => {
      expect(
        chipOf({
          savedLook: KEPT,
          selectedModel: null,
          effort: "medium",
          tier,
        }),
      ).toMatchObject({ activeServiceTierLabel: label, maxModeRequired });
    },
  );

  it("draws the default for an effort that the answer does not list", () => {
    expect(
      chipOf({
        savedLook: { ...KEPT, waiting: false },
        selectedModel: null,
        effort: "xhigh",
        tier: "priority",
      }),
    ).toMatchObject({
      reasoningLabel: "Some",
      serviceTierActive: false,
      maxModeRequired: true,
    });
  });

  it("draws the model's default for a chat with no effort of its own", () => {
    const model = { ...MODEL, metadata: maxModeOf(["medium"]) };
    expect(
      chipOf({
        savedLook: { ...KEPT, model },
        selectedModel: null,
        effort: "",
        tier: "",
      }),
    ).toMatchObject({
      reasoningLabel: "Some",
      reasoningStep: { index: 1, count: 2 },
      serviceTierActive: false,
      maxModeRequired: true,
      maxModeListed: false,
    });
  });

  it("names the effort and the speed itself where the tab kept no row", () => {
    expect(
      chipOf({
        savedLook: { ...KEPT, model: null },
        selectedModel: null,
        effort: "xhigh",
        tier: "ultrafast",
      }),
    ).toMatchObject({
      reasoningLabel: "Extra high",
      reasoningStep: null,
      activeServiceTierLabel: "Fast",
      serviceTierActive: true,
    });
  });

  it("names neither for a chat that has none of its own and no kept row", () => {
    expect(
      chipOf({
        savedLook: { ...KEPT, model: null },
        selectedModel: null,
        effort: "",
        tier: "",
      }),
    ).toMatchObject({ reasoningLabel: null, serviceTierActive: false });
  });

  it("draws the listed row, whatever the tab kept", () => {
    const listed = {
      ...MODEL,
      supportedReasoningEfforts: [
        { id: "low", label: "Low", description: null },
      ],
      supportedServiceTiers: [],
    };
    expect(
      chipOf({
        savedLook: KEPT,
        selectedModel: listed,
        effort: "low",
        tier: "ultrafast",
      }),
    ).toMatchObject({
      reasoningLabel: "Low",
      reasoningStep: { index: 0, count: 1 },
      serviceTierActive: false,
    });
  });

  it("draws no effort for a model the list has left out", () => {
    expect(
      chipOf({
        savedLook: { ...KEPT, model: null, waiting: false },
        selectedModel: null,
        effort: "low",
        tier: "ultrafast",
      }),
    ).toMatchObject({
      reasoningLabel: null,
      reasoningStep: null,
      serviceTierActive: false,
    });
  });
});
