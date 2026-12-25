import "../../../task/__tests__/storage";
import type { ModelOption } from "@/components/home/data/landing-options";
import { RESOLVED_MODEL_METADATA_KEY } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import {
  buildUnreadableProviderProfile,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { describe, expect, it } from "vitest";
import { routedModels, routeRequest, type ModelRoute } from "../model-routes";

const LISTED = "claude-opus-4-8";
const ALIAS: ModelOption = {
  harnessId: "claude",
  slug: "default",
  label: "Default",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: { [RESOLVED_MODEL_METADATA_KEY]: LISTED },
};

/** An account with one limited window: of `family`, or shared when null. */
function account(
  profileId: string,
  kind: ProviderProfile["kind"],
  family: string | null,
): ProviderProfile {
  return {
    ...buildUnreadableProviderProfile({
      profileId,
      label: profileId,
      kind,
      reason: "test",
    }),
    rateLimitLimitedScopes: [{ family, severity: "hard_limit" }],
  };
}

const PICKED = account("picked", "managed", "opus");
const OTHER = account("other", "managed", "opus");

describe("routeRequest", () => {
  const limited = [PICKED];

  it.each([
    ["another provider", "codex", limited, ALIAS, "/repo"],
    [
      "a model that is not an alias",
      "claude-code",
      limited,
      { ...ALIAS, slug: LISTED, label: "Opus" },
      "/repo",
    ],
    ["no folder", "claude-code", limited, ALIAS, null],
    [
      "no account with a family limit",
      "claude-code",
      [account("shared", "managed", null)],
      ALIAS,
      "/repo",
    ],
  ] as const)(
    "asks nothing for %s",
    (_what, provider, profiles, model, folder) => {
      expect(routeRequest(provider, profiles, model, folder)).toBeNull();
    },
  );

  it("asks only about accounts with a family limit, in a stable order", () => {
    const profiles = [
      account("zed", "managed", "opus"),
      account("shared", "managed", null),
      account("amy", "managed", "sonnet"),
      account("ambient", "ambient", "opus"),
    ];
    expect(routeRequest("claude-code", profiles, ALIAS, "/repo")).toEqual({
      providerId: "claude-code",
      workingDirectory: "/repo",
      modelSlug: "default",
      profileIds: [null, "amy", "zed"],
    });
  });
});

function route(
  profileId: string,
  resolvedModel: string | null,
  expiresAt: number,
): ModelRoute {
  return {
    profileId,
    resolvedModel,
    reportedModel: resolvedModel,
    expiresAt,
  };
}

function slugs(routes: readonly ModelRoute[]) {
  const modelFor = routedModels({
    providerId: "claude-code",
    profileId: "picked",
    model: ALIAS,
    routes,
    expiredThrough: 100,
  });
  return [modelFor(PICKED)?.slug, modelFor(OTHER)?.slug];
}

describe("routedModels", () => {
  it("runs the picked account on its listed model, any other on the alias", () => {
    expect(slugs([])).toEqual([LISTED, "default"]);
  });

  it("takes what each account's CLI answered", () => {
    expect(
      slugs([
        route("picked", "claude-sonnet-5", 200),
        route("other", "claude-fable-5", 200),
      ]),
    ).toEqual(["claude-sonnet-5", "claude-fable-5"]);
  });

  it("drops an ended answer", () => {
    expect(slugs([route("other", "claude-fable-5", 100)])).toEqual([
      LISTED,
      "default",
    ]);
  });

  it.each([
    ["another model", "claude-sonnet-5"],
    ["no model of the provider's", null],
  ])(
    "keeps the alias for the picked account when the folder last reported %s",
    (_what, reported) => {
      expect(slugs([route("picked", reported, 100)])).toEqual([
        "default",
        "default",
      ]);
    },
  );
});
