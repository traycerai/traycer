import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  getGuiAgentPlanRequestSchema,
  getGuiAgentPlanResponseSchema,
  listAgentSkillsRequestSchema,
  listAgentSkillsResponseSchema,
  listGuiAgentCommandsRequestSchema,
  listGuiAgentCommandsRequestSchemaV11,
  listGuiAgentCommandsRequestSchemaV12,
  listGuiAgentCommandsResponseSchema,
  listGuiAgentModelsRequestSchema,
  listGuiAgentModelsRequestSchemaV11,
  listGuiAgentModelsRequestSchemaV12,
  listGuiAgentModelsResponseSchema,
  listProviderModelsRequestSchema,
  listProviderModelsResponseSchema,
  listGuiHarnessesRequestSchema,
  listGuiHarnessesResponseSchema,
  listGuiHarnessesResponseSchemaV10,
  listGuiHarnessesResponseSchemaV20,
  listGuiHarnessesResponseSchemaV21,
  listGuiHarnessesResponseSchemaV30,
  listGuiHarnessesResponseSchemaV40,
  listGuiHarnessesResponseSchemaV50,
  listGuiHarnessesResponseSchemaV60,
  listGuiHarnessesResponseSchemaV71,
  listGuiHarnessesResponseSchemaV80,
  listGuiHarnessesResponseSchemaV90,
  listGuiHarnessesResponseSchemaV91,
  listGuiHarnessesResponseSchemaV92,
  listGuiHarnessesResponseSchemaV100,
  listGuiHarnessesResponseSchemaV101,
  listGuiHarnessesResponseSchemaV70,
  guiHarnessOptionSchemaV10,
  guiHarnessOptionSchemaV21,
  guiHarnessOptionSchemaV30,
  guiHarnessOptionSchemaV40,
  guiHarnessOptionSchemaV50,
  guiHarnessOptionSchemaV60,
  guiHarnessOptionSchemaV71,
  guiHarnessOptionSchemaV80,
  guiHarnessOptionSchemaV92,
  type GuiHarnessOption,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  chatSubscribeV10,
  chatSubscribeV11,
  chatSubscribeV12,
  chatSubscribeV13,
  chatSubscribeV14,
  chatSubscribeV15,
  chatSubscribeV16,
  chatSubscribeV17,
  chatSubscribeV18,
  chatSubscribeV19,
  chatSubscribeV110,
  chatSubscribeV111,
  chatSubscribeV112,
  chatSubscribeV113,
  chatSubscribeV114,
  chatSubscribeV115,
  chatSubscribeV116,
  chatSubscribeV117,
  chatSubscribeV118,
  chatSubscribeV119,
  chatSubscribeV120,
  chatSubscribeV121,
  chatSubscribeV122,
  chatSubscribeV123,
  chatSubscribeV124,
  chatSubscribeV125,
  chatSubscribeV126,
  chatSubscribeV127,
  chatSubscribeV128,
  chatSubscribeV129,
  chatSubscribeV130,
  chatSubscribeV131,
  chatSubscribeV132,
  chatSubscribeV133,
  chatSubscribeV134,
  chatSubscribeV135,
  chatSubscribeV136,
  chatSubscribeV137,
  chatSubscribeV138,
  chatSubscribeV139,
  chatSubscribeV140,
  chatSubscribeV141,
  chatSubscribeV142,
  chatSubscribeV143,
  chatSubscribeV144,
  chatSubscribeV145,
  chatSubscribeV146,
  chatSubscribeV147,
  chatSubscribeV148,
  chatSubscribeV149,
  chatSubscribeV150,
  chatSubscribeV151,
  chatSubscribeV152,
  chatSubscribeV153,
  chatSubscribeV154,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
  chatSubscribeV158,
  chatSubscribeV159,
  chatSubscribeV161,
  chatSubscribeV162,
  chatSubscribeV163,
} from "@traycer/protocol/host/agent/gui/subscribe";

// ─── GUI-surface catalog (`agent.gui.*`) ──────────────────────────────────

// Freeze response ids per major. Since requests carry no id filter, downgrade
// bridges must omit rows older clients cannot decode. V1 excludes ACP GUI, v2
// adds ACP, v3 Amp, v4 Devin/Pi, v5 Hermes, v6 omp, v7 Hugging Face, v8
// Reasonix, v9 Antigravity and v10 Command Code.
//
// Cross-major downgrades connect the latest installed minors (including
// 2.1, 7.1, 9.2 and 10.2). Older minor parsers strip new keys such as
// enabled and authStatus. Equal-version upgrades return the input as is,
// so widening in place could promise missing fields. Additive keys use a
// minor because the registry rejects nonbreaking major bumps.
export const agentGuiListHarnessesV10 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV10,
});

export const agentGuiListHarnessesV20 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV20,
});

export const agentGuiListHarnessesUpgradeV1ToV2 = defineUpgradePath<
  typeof agentGuiListHarnessesV10,
  typeof agentGuiListHarnessesV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  // A 1.0 host has no background availability probe, so all rows are settled.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    harnesses: response.harnesses.map((harness) => ({
      ...harness,
      availabilityPending: false,
    })),
  }),
});

export const agentGuiListHarnessesV21 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV21,
});

export const agentGuiListHarnessesUpgradeV20ToV21 = defineUpgradePath<
  typeof agentGuiListHarnessesV20,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  // 2.0 has no enablement flag. Treat listed harnesses as enabled regardless of
  // availability.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    harnesses: response.harnesses.map((harness) => ({
      ...harness,
      enabled: true,
    })),
  }),
});

export const agentGuiListHarnessesDowngradeV2ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV21,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 2, minor: 1 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  // Drop post-v1.0 GUI harnesses so a v1.0 client's strict decode never sees
  // them. The re-parse also yields the precise v1.0 type without an assertion
  // (and strips the post-1.0 row fields the frozen 1.0 shape never had).
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesV30 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 3, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV30,
});

export const agentGuiListHarnessesUpgradeV2ToV3 = defineUpgradePath<
  typeof agentGuiListHarnessesV21,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 2, minor: 1 },
  to: { major: 3, minor: 0 },
  // Upgrade through 2.1 so the enabled default reaches 3.0.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV3ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV30,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 3, minor: 0 },
  // Lands on 2.1, major 2's latest installed minor; a frozen-2.0 caller's
  // contract parse then strips the 2.1-only `enabled` field.
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV3ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV30,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 3, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesV40 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 4, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV40,
});

export const agentGuiListHarnessesUpgradeV3ToV4 = defineUpgradePath<
  typeof agentGuiListHarnessesV30,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 3, minor: 0 },
  to: { major: 4, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV4ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV40,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 4, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV4ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV40,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 4, minor: 0 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV4ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV40,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 4, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesV50 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 5, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV50,
});

export const agentGuiListHarnessesUpgradeV4ToV5 = defineUpgradePath<
  typeof agentGuiListHarnessesV40,
  typeof agentGuiListHarnessesV50
>({
  from: { major: 4, minor: 0 },
  to: { major: 5, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV5ToV4 = defineDowngradePath<
  typeof agentGuiListHarnessesV50,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 5, minor: 0 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV40.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV40.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV5ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV50,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 5, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV5ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV50,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 5, minor: 0 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV5ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV50,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 5, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesV60 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 6, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV60,
});

export const agentGuiListHarnessesUpgradeV5ToV6 = defineUpgradePath<
  typeof agentGuiListHarnessesV50,
  typeof agentGuiListHarnessesV60
>({
  from: { major: 5, minor: 0 },
  to: { major: 6, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV6ToV5 = defineDowngradePath<
  typeof agentGuiListHarnessesV60,
  typeof agentGuiListHarnessesV50
>({
  from: { major: 6, minor: 0 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV50.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV50.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV6ToV4 = defineDowngradePath<
  typeof agentGuiListHarnessesV60,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 6, minor: 0 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV40.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV40.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV6ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV60,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 6, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV6ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV60,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 6, minor: 0 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV6ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV60,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 6, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesV70 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 7, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  // Use the frozen 7.0 row without authStatus.
  responseSchema: listGuiHarnessesResponseSchemaV70,
});

export const agentGuiListHarnessesUpgradeV6ToV7 = defineUpgradePath<
  typeof agentGuiListHarnessesV60,
  typeof agentGuiListHarnessesV70
>({
  from: { major: 6, minor: 0 },
  to: { major: 7, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesV71 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 7, minor: 1 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  // 7.1 adds optional authStatus but keeps the 7.0 ids because older
  // clients reject unknown response enum members.
  responseSchema: listGuiHarnessesResponseSchemaV71,
});

export const agentGuiListHarnessesV80 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 8, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  // The frozen 8.0 catalog has twenty ids and excludes Antigravity.
  responseSchema: listGuiHarnessesResponseSchemaV80,
});

export const agentGuiListHarnessesUpgradeV71ToV80 = defineUpgradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV80
>({
  from: { major: 7, minor: 1 },
  to: { major: 8, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * 9.1 adds nativeAutoJudge, unavailableReason and the auto permission mode.
 * Unlike extra keys, unknown enum members fail a within-major parse.
 * responseGrowthProjectionGated requires the host to filter auto for
 * peers below 9.1. The validator rejects the flag when there is neither
 * response value growth nor a union arm replacement.
 */
export const agentGuiListHarnessesV91 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 9, minor: 1 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV91,
});

export const agentGuiListHarnessesUpgradeV90ToV91 = defineUpgradePath<
  typeof agentGuiListHarnessesV90,
  typeof agentGuiListHarnessesV91
>({
  from: { major: 9, minor: 0 },
  to: { major: 9, minor: 1 },
  upgradeRequest: (request) => request,
  // The output type requires a value even for a defaulted key. Older
  // hosts have no native judge and their mode arrays are already valid.
  upgradeResponse: (response) => ({
    harnesses: response.harnesses.map((harness) => ({
      ...harness,
      nativeAutoJudge: false,
      // Neither requiresApiKey nor error text establishes a typed reason.
      unavailableReason: null,
    })),
  }),
});

/**
 * In 9.2, optional judgeDefaultModel names the model used when
 * Automatic falls back to this harness.
 * Older minor parsers strip the new key without an enum projection gate.
 */
export const agentGuiListHarnessesV92 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 9, minor: 2 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV92,
});

export const agentGuiListHarnessesUpgradeV91ToV92 = defineUpgradePath<
  typeof agentGuiListHarnessesV91,
  typeof agentGuiListHarnessesV92
>({
  from: { major: 9, minor: 1 },
  to: { major: 9, minor: 2 },
  upgradeRequest: (request) => request,
  // 9.1 names no judge model. Leave the choice to the reader's fallback.
  upgradeResponse: (response) => response,
});

/**
 * Strip nativeAutoJudge, judgeDefaultModel and unavailableReason here.
 * The target schema strips later fields such as canJudge.
 * Remove auto before safeParse or the unknown enum member drops the
 * whole row, potentially emptying the picker. Mapping to auto_accept_edits
 * would advertise a different mode that a whole-tuple settings write
 * could send back, silently ending auto.
 */
function projectHarnessRowPreAuto(
  harness: GuiHarnessOption,
): Record<string, unknown> {
  const {
    nativeAutoJudge: _nativeAutoJudge,
    unavailableReason: _unavailableReason,
    judgeDefaultModel: _judgeDefaultModel,
    ...rest
  } = harness;
  return {
    ...rest,
    supportedPermissionModes: harness.supportedPermissionModes.filter(
      (mode) => mode !== "auto",
    ),
  };
}

export const agentGuiListHarnessesDowngradeV8ToV7 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV71
>({
  from: { major: 8, minor: 0 },
  to: { major: 7, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  // Filter out Reasonix before parsing the 7.1 response. A 7.0 client
  // can strip authStatus but cannot decode a new harness id.
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV71.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV71.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV8ToV6 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV60
>({
  from: { major: 8, minor: 0 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV60.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV60.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV8ToV5 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV50
>({
  from: { major: 8, minor: 0 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV50.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV50.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV8ToV4 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 8, minor: 0 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV40.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV40.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV8ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 8, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV8ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 8, minor: 0 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV8ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 8, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

// ── Major 9: the head line, where Antigravity actually rides ───────────────
export const agentGuiListHarnessesV90 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 9, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  // Freeze 9.0 before the auto permission mode.
  responseSchema: listGuiHarnessesResponseSchemaV90,
});

export const agentGuiListHarnessesUpgradeV80ToV90 = defineUpgradePath<
  typeof agentGuiListHarnessesV80,
  typeof agentGuiListHarnessesV90
>({
  from: { major: 8, minor: 0 },
  to: { major: 9, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV9ToV8 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV80
>({
  from: { major: 9, minor: 2 },
  to: { major: 8, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV80.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV80.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV7 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV71
>({
  from: { major: 9, minor: 2 },
  to: { major: 7, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV71.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV71.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV6 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV60
>({
  from: { major: 9, minor: 2 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV60.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV60.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV5 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV50
>({
  from: { major: 9, minor: 2 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV50.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV50.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV4 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 9, minor: 2 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV40.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV40.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 9, minor: 2 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 9, minor: 2 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV9ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 9, minor: 2 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
        ),
    }),
  }),
});

// ── Major 10: the head line, where Command Code rides ──────────────────────
export const agentGuiListHarnessesV100 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 10, minor: 0 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV100,
});

export const agentGuiListHarnessesUpgradeV92ToV100 = defineUpgradePath<
  typeof agentGuiListHarnessesV92,
  typeof agentGuiListHarnessesV100
>({
  from: { major: 9, minor: 2 },
  to: { major: 10, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * Current hosts omit 10.1's legacy sandboxCredentialMode and
 * sandboxCredentialNote. A 10.0 parse strips the new keys, including
 * the entire mode enum, so no projection gate is needed.
 */
export const agentGuiListHarnessesV101 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 10, minor: 1 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchemaV101,
});

export const agentGuiListHarnessesUpgradeV100ToV101 = defineUpgradePath<
  typeof agentGuiListHarnessesV100,
  typeof agentGuiListHarnessesV101
>({
  from: { major: 10, minor: 0 },
  to: { major: 10, minor: 1 },
  upgradeRequest: (request) => request,
  // Both legacy keys are optional on 10.1, so a 10.0 response upgrades as-is.
  upgradeResponse: (response) => response,
});

/**
 * 10.2 adds optional canJudge. False rules out this host's Auto judge
 * for the harness. A 10.1 parser strips the key, so a minor suffices.
 */
export const agentGuiListHarnessesV102 = defineRpcContract({
  method: "agent.gui.listHarnesses",
  schemaVersion: { major: 10, minor: 2 } as const,
  requestSchema: listGuiHarnessesRequestSchema,
  responseSchema: listGuiHarnessesResponseSchema,
});

export const agentGuiListHarnessesUpgradeV101ToV102 = defineUpgradePath<
  typeof agentGuiListHarnessesV101,
  typeof agentGuiListHarnessesV102
>({
  from: { major: 10, minor: 1 },
  to: { major: 10, minor: 2 },
  upgradeRequest: (request) => request,
  // Nothing to fill: absent reads as "can judge", which is all a 10.1 host
  // knows.
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV10ToV9 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV92
>({
  from: { major: 10, minor: 2 },
  to: { major: 9, minor: 2 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV92.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV92.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV8 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV80
>({
  from: { major: 10, minor: 2 },
  to: { major: 8, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV80.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV80.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV7 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV71
>({
  from: { major: 10, minor: 2 },
  to: { major: 7, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV71.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV71.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV6 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV60
>({
  from: { major: 10, minor: 2 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV60.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV60.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV5 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV50
>({
  from: { major: 10, minor: 2 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV50.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV50.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV4 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 10, minor: 2 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV40.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV40.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 10, minor: 2 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 10, minor: 2 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV10ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV102,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 10, minor: 2 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses
        .map(projectHarnessRowPreAuto)
        .filter(
          (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
        ),
    }),
  }),
});

export const agentGuiListHarnessesUpgradeV70ToV71 = defineUpgradePath<
  typeof agentGuiListHarnessesV70,
  typeof agentGuiListHarnessesV71
>({
  from: { major: 7, minor: 0 },
  to: { major: 7, minor: 1 },
  // Preserve absence. Inventing an authStatus for a 7.0 host would
  // override the client's providers.list fallback.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListHarnessesDowngradeV7ToV6 = defineDowngradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV60
>({
  from: { major: 7, minor: 1 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV60.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV60.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV7ToV5 = defineDowngradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV50
>({
  from: { major: 7, minor: 1 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV50.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV50.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV7ToV4 = defineDowngradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV40
>({
  from: { major: 7, minor: 1 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV40.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV40.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV7ToV3 = defineDowngradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV30
>({
  from: { major: 7, minor: 1 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV30.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV30.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV7ToV2 = defineDowngradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV21
>({
  from: { major: 7, minor: 1 },
  to: { major: 2, minor: 1 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV21.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV21.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListHarnessesDowngradeV7ToV1 = defineDowngradePath<
  typeof agentGuiListHarnessesV71,
  typeof agentGuiListHarnessesV10
>({
  from: { major: 7, minor: 1 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: listGuiHarnessesResponseSchemaV10.parse({
      harnesses: response.harnesses.filter(
        (harness) => guiHarnessOptionSchemaV10.safeParse(harness).success,
      ),
    }),
  }),
});

export const agentGuiListModelsV10 = defineRpcContract({
  method: "agent.gui.listModels",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listGuiAgentModelsRequestSchema,
  responseSchema: listGuiAgentModelsResponseSchema,
});

/**
 * `agent.gui.listModels@1.1`: the chat's OpenCode line, a new optional request
 * key stripped for a host below it like `agent.gui.listCommands@1.2`'s.
 */
export const agentGuiListModelsV11 = defineRpcContract({
  method: "agent.gui.listModels",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: listGuiAgentModelsRequestSchemaV11,
  responseSchema: listGuiAgentModelsResponseSchema,
});

export const agentGuiListModelsUpgradeV10ToV11 = defineUpgradePath<
  typeof agentGuiListModelsV10,
  typeof agentGuiListModelsV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `agent.gui.listModels@1.2`: the account whose models are listed, like
 * `agent.gui.listCommands@1.1`'s. A 1.1 request is the ambient account's; a
 * host below 1.2 lists the ambient account's whatever the client asked.
 */
export const agentGuiListModelsV12 = defineRpcContract({
  method: "agent.gui.listModels",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: listGuiAgentModelsRequestSchemaV12,
  responseSchema: listGuiAgentModelsResponseSchema,
});

export const agentGuiListModelsUpgradeV11ToV12 = defineUpgradePath<
  typeof agentGuiListModelsV11,
  typeof agentGuiListModelsV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const agentGuiListProviderModelsV10 = defineRpcContract({
  method: "agent.gui.listProviderModels",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listProviderModelsRequestSchema,
  responseSchema: listProviderModelsResponseSchema,
});

export const agentGuiListCommandsV10 = defineRpcContract({
  method: "agent.gui.listCommands",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listGuiAgentCommandsRequestSchema,
  responseSchema: listGuiAgentCommandsResponseSchema,
});

export const agentGuiListCommandsV11 = defineRpcContract({
  method: "agent.gui.listCommands",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: listGuiAgentCommandsRequestSchemaV11,
  responseSchema: listGuiAgentCommandsResponseSchema,
});

export const agentGuiListCommandsUpgradeV10ToV11 = defineUpgradePath<
  typeof agentGuiListCommandsV10,
  typeof agentGuiListCommandsV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => ({ ...request, profileId: null }),
  upgradeResponse: (response) => response,
});

/**
 * `agent.gui.listCommands@1.2`: the chat's OpenCode line. A new optional
 * request key, so a 1.2 call to a host below it is re-parsed onto that line's
 * non-strict request, which strips it; such a host runs one OpenCode line.
 */
export const agentGuiListCommandsV12 = defineRpcContract({
  method: "agent.gui.listCommands",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: listGuiAgentCommandsRequestSchemaV12,
  responseSchema: listGuiAgentCommandsResponseSchema,
});

export const agentGuiListCommandsUpgradeV11ToV12 = defineUpgradePath<
  typeof agentGuiListCommandsV11,
  typeof agentGuiListCommandsV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * Apart from `agent.gui.listCommands`, whose answer every chat of a folder
 * shares because a cold one can start the provider's CLI: a bot in that request
 * would cost one start per bot. This read starts nothing.
 */
export const agentGuiListAgentSkillsV10 = defineRpcContract({
  method: "agent.gui.listAgentSkills",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listAgentSkillsRequestSchema,
  responseSchema: listAgentSkillsResponseSchema,
});

export const agentGuiGetPlanV10 = defineRpcContract({
  method: "agent.gui.getPlan",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: getGuiAgentPlanRequestSchema,
  responseSchema: getGuiAgentPlanResponseSchema,
});

export {
  chatSubscribeV10,
  chatSubscribeV11,
  chatSubscribeV12,
  chatSubscribeV13,
  chatSubscribeV14,
  chatSubscribeV15,
  chatSubscribeV16,
  chatSubscribeV17,
  chatSubscribeV18,
  chatSubscribeV19,
  chatSubscribeV110,
  chatSubscribeV111,
  chatSubscribeV112,
  chatSubscribeV113,
  chatSubscribeV114,
  chatSubscribeV115,
  chatSubscribeV116,
  chatSubscribeV117,
  chatSubscribeV118,
  chatSubscribeV119,
  chatSubscribeV120,
  chatSubscribeV121,
  chatSubscribeV122,
  chatSubscribeV123,
  chatSubscribeV124,
  chatSubscribeV125,
  chatSubscribeV126,
  chatSubscribeV127,
  chatSubscribeV128,
  chatSubscribeV129,
  chatSubscribeV130,
  chatSubscribeV131,
  chatSubscribeV132,
  chatSubscribeV133,
  chatSubscribeV134,
  chatSubscribeV135,
  chatSubscribeV136,
  chatSubscribeV137,
  chatSubscribeV138,
  chatSubscribeV139,
  chatSubscribeV140,
  chatSubscribeV141,
  chatSubscribeV142,
  chatSubscribeV143,
  chatSubscribeV144,
  chatSubscribeV145,
  chatSubscribeV146,
  chatSubscribeV147,
  chatSubscribeV148,
  chatSubscribeV149,
  chatSubscribeV150,
  chatSubscribeV151,
  chatSubscribeV152,
  chatSubscribeV153,
  chatSubscribeV154,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
  chatSubscribeV158,
  chatSubscribeV159,
  chatSubscribeV161,
  chatSubscribeV162,
  chatSubscribeV163,
};
