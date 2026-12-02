import { defineRpcContract, defineUpgradePath } from "../framework/index";
import { lazySchema } from "../framework/lazy-schema";
import { withSettingsSaveProposalId } from "./environment/settings-save-proposal-id";
import {
  withNoShownCopy,
  withSettingsShownCopy,
} from "./environment/settings-shown-copy";
import * as schemas from "./environment-schemas";
import {
  environmentProposalsUpgradeV10ToV11,
  environmentProposalsV10,
  environmentProposalsV11,
} from "./environment/settings-proposals";
import { RETIRED_PROVIDER_VARIABLES } from "./released-wire-rows";

/**
 * The environment methods: every one a NEW name, introduced at `@1.0`, off
 * `RELEASED_FLOOR_METHOD_NAMES` and registered with
 * `degrade: { kind: "unsupported" }`, as
 * `host.sandbox.repairGuestConfiguration` was. A new method name is
 * handshake-fatal against a released peer otherwise; with the degrade, a host
 * that predates a method (or composes no resolver for it) leaves it out of its
 * optional manifest and the GUI meets `E_HOST_UNSUPPORTED`. Shapes:
 * `environment-schemas.ts`.
 *
 * No method here carries an executable-write grant.
 *
 * `@1.1` MINORs, each with its upgrade from `@1.0`: every
 * `environment.secrets.*` request names the environment it addresses (null
 * for the host's own) and `versions` answers a secret's removal;
 * `environment.status` answers the move's consent and planes;
 * `environment.review` answers the retrospective sheet's record. Each is a
 * MINOR because every addition is additive and an
 * older peer is served directly: both lines HAVE shipped - `cli-v1.5.2` and
 * `cli-v1.5.3` carry them - so a removal here would need a MAJOR, which is
 * why the fields those releases require are filled from
 * `host/released-wire-rows.ts` rather than dropped.
 */
const environmentSetupAttemptsV10 = defineRpcContract({
  method: "environment.setup.attempts",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: schemas.environmentSetupAttemptsRequestSchema,
  responseSchema: schemas.environmentSetupAttemptsResponseSchemaV10,
});

const environmentSetupAttemptsV11 = defineRpcContract({
  method: "environment.setup.attempts",
  schemaVersion: { major: 1, minor: 1 },
  requestSchema: schemas.environmentSetupAttemptsRequestSchema,
  responseSchema: schemas.environmentSetupAttemptsResponseSchemaV11,
});

const environmentSetupAttemptsUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSetupAttemptsV10,
  typeof environmentSetupAttemptsV11
>({
  from: environmentSetupAttemptsV10.schemaVersion,
  to: environmentSetupAttemptsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `@1.2` - the response's `scriptRetired`. A MINOR with no
 * `responseGrowthProjectionGated`: it is a new KEY, which the within-major
 * re-parse strips for an older peer. The upgrade from `@1.1` leaves it
 * absent, so an older host reads as not retired.
 */
const environmentSetupAttemptsV12 = defineRpcContract({
  method: "environment.setup.attempts",
  schemaVersion: { major: 1, minor: 2 },
  requestSchema: schemas.environmentSetupAttemptsRequestSchema,
  responseSchema: schemas.environmentSetupAttemptsResponseSchema,
});

const environmentSetupAttemptsUpgradeV11ToV12 = defineUpgradePath<
  typeof environmentSetupAttemptsV11,
  typeof environmentSetupAttemptsV12
>({
  from: environmentSetupAttemptsV11.schemaVersion,
  to: environmentSetupAttemptsV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

const environmentAgentDefinitionsListV10 = defineRpcContract({
  method: "environment.agentDefinitions.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentAgentDefinitionsListRequestSchema,
  responseSchema: schemas.environmentAgentDefinitionsListResponseSchema,
});

/** Names the copy its rows came from (`settings-shown-copy.ts`). */
const environmentAgentDefinitionsListV11 = defineRpcContract({
  method: "environment.agentDefinitions.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentAgentDefinitionsListRequestSchema,
  responseSchema: lazySchema(() =>
    withSettingsShownCopy(
      schemas.environmentAgentDefinitionsListResponseSchema,
    ),
  ),
});

const environmentAgentDefinitionsListUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentAgentDefinitionsListV10,
  typeof environmentAgentDefinitionsListV11
>({
  from: environmentAgentDefinitionsListV10.schemaVersion,
  to: environmentAgentDefinitionsListV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: withNoShownCopy,
});

const environmentSetupGetV10 = defineRpcContract({
  method: "environment.setup.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSetupGetRequestSchema,
  responseSchema: schemas.environmentSetupGetResponseSchema,
});

/** Names the copy its rows came from (`settings-shown-copy.ts`). */
const environmentSetupGetV11 = defineRpcContract({
  method: "environment.setup.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSetupGetRequestSchema,
  responseSchema: lazySchema(() =>
    withSettingsShownCopy(schemas.environmentSetupGetResponseSchema),
  ),
});

const environmentSetupGetUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSetupGetV10,
  typeof environmentSetupGetV11
>({
  from: environmentSetupGetV10.schemaVersion,
  to: environmentSetupGetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: withNoShownCopy,
});

export const environmentSecretsListV10 = defineRpcContract({
  method: "environment.secrets.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsListRequestSchema,
  responseSchema: schemas.environmentSecretsListResponseSchema,
});

export const environmentSecretsListV11 = defineRpcContract({
  method: "environment.secrets.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsListRequestSchemaV11,
  responseSchema: schemas.environmentSecretsListResponseSchemaV11,
});

export const environmentSecretsListUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsListV10,
  typeof environmentSecretsListV11
>({
  from: environmentSecretsListV10.schemaVersion,
  to: environmentSecretsListV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => ({ ...response, removed: [] }),
});

export const environmentSecretsListV12 = defineRpcContract({
  method: "environment.secrets.list",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: schemas.environmentSecretsListRequestSchemaV12,
  responseSchema: schemas.environmentSecretsListResponseSchemaV12,
});

/**
 * A `@1.1` host names no variables: its rows set the secret under none. It
 * names no provider variable either, and no host does any more
 * (`RETIRED_PROVIDER_VARIABLES`), so the key is the empty list rather than a
 * guess about what that host held.
 */
export const environmentSecretsListUpgradeV11ToV12 = defineUpgradePath<
  typeof environmentSecretsListV11,
  typeof environmentSecretsListV12
>({
  from: environmentSecretsListV11.schemaVersion,
  to: environmentSecretsListV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    secrets: response.secrets.map((secret) => ({
      ...secret,
      variables: [],
      providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    })),
    removed: response.removed.map((removed) => ({
      ...removed,
      removal: {
        ...removed.removal,
        targets: removed.removal.targets.map((target) => ({
          ...target,
          failedAt: null,
        })),
      },
    })),
  }),
});

export const environmentSecretsCreateV10 = defineRpcContract({
  method: "environment.secrets.create",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsCreateRequestSchema,
  responseSchema: schemas.environmentSecretsCreateResponseSchema,
});

export const environmentSecretsCreateV11 = defineRpcContract({
  method: "environment.secrets.create",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsCreateRequestSchemaV11,
  responseSchema: schemas.environmentSecretsCreateResponseSchema,
});

export const environmentSecretsCreateUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsCreateV10,
  typeof environmentSecretsCreateV11
>({
  from: environmentSecretsCreateV10.schemaVersion,
  to: environmentSecretsCreateV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentSecretsVersionsV10 = defineRpcContract({
  method: "environment.secrets.versions",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsVersionsRequestSchema,
  responseSchema: schemas.environmentSecretsVersionsResponseSchema,
});

export const environmentSecretsVersionsV11 = defineRpcContract({
  method: "environment.secrets.versions",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsVersionsRequestSchemaV11,
  responseSchema: schemas.environmentSecretsVersionsResponseSchemaV11,
});

export const environmentSecretsVersionsUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsVersionsV10,
  typeof environmentSecretsVersionsV11
>({
  from: environmentSecretsVersionsV10.schemaVersion,
  to: environmentSecretsVersionsV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => ({ ...response, removal: null }),
});

export const environmentSecretsDestroyV10 = defineRpcContract({
  method: "environment.secrets.destroy",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsDestroyRequestSchema,
  responseSchema: schemas.environmentSecretsDestroyResponseSchema,
});

export const environmentSecretsDestroyV11 = defineRpcContract({
  method: "environment.secrets.destroy",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsDestroyRequestSchemaV11,
  responseSchema: schemas.environmentSecretsDestroyResponseSchemaV11,
});

export const environmentSecretsDestroyUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsDestroyV10,
  typeof environmentSecretsDestroyV11
>({
  from: environmentSecretsDestroyV10.schemaVersion,
  to: environmentSecretsDestroyV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentSecretsRotationV10 = defineRpcContract({
  method: "environment.secrets.rotation",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsRotationRequestSchema,
  responseSchema: schemas.environmentSecretsRotationResponseSchema,
});

export const environmentSecretsRotationV11 = defineRpcContract({
  method: "environment.secrets.rotation",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsRotationRequestSchemaV11,
  responseSchema: schemas.environmentSecretsRotationResponseSchema,
});

export const environmentSecretsRotationUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsRotationV10,
  typeof environmentSecretsRotationV11
>({
  from: environmentSecretsRotationV10.schemaVersion,
  to: environmentSecretsRotationV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentStatusV10 = defineRpcContract({
  method: "environment.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentStatusRequestSchema,
  responseSchema: schemas.environmentStatusResponseSchema,
});

export const environmentStatusV11 = defineRpcContract({
  method: "environment.status",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentStatusRequestSchema,
  responseSchema: schemas.environmentStatusResponseSchemaV11,
});

export const environmentStatusUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentStatusV10,
  typeof environmentStatusV11
>({
  from: environmentStatusV10.schemaVersion,
  to: environmentStatusV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    consent: null,
    planes: { records: "moved", broker: "moved", room: "moved" },
    returnedFromTeam: null,
    stoppedAt: null,
  }),
});

export const environmentStatusV12 = defineRpcContract({
  method: "environment.status",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: schemas.environmentStatusRequestSchema,
  responseSchema: schemas.environmentStatusResponseSchemaV12,
});

export const environmentStatusUpgradeV11ToV12 = defineUpgradePath<
  typeof environmentStatusV11,
  typeof environmentStatusV12
>({
  from: environmentStatusV11.schemaVersion,
  to: environmentStatusV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, acceptedUploads: [] }),
});

/** `@1.2`'s answer with the move attempt's outcome, `move`. */
export const environmentStatusV13 = defineRpcContract({
  method: "environment.status",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: schemas.environmentStatusRequestSchema,
  responseSchema: schemas.environmentStatusResponseSchemaV13,
});

export const environmentStatusUpgradeV12ToV13 = defineUpgradePath<
  typeof environmentStatusV12,
  typeof environmentStatusV13
>({
  from: environmentStatusV12.schemaVersion,
  to: environmentStatusV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, move: null }),
});

/** `host.remoteAccess.set@1.0`: On and Off, through the host. */
export const hostRemoteAccessSetV10 = defineRpcContract({
  method: "host.remoteAccess.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.hostRemoteAccessSetRequestSchema,
  responseSchema: schemas.hostRemoteAccessSetResponseSchema,
});

/**
 * `host.remoteAccess.set@2.0`, Off only; `@1.0` stays registered beside it.
 * Not an agent capability.
 */
export const hostRemoteAccessSetV20 = defineRpcContract({
  method: "host.remoteAccess.set",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: schemas.hostRemoteAccessSetRequestSchemaV20,
  responseSchema: schemas.hostRemoteAccessSetResponseSchemaV20,
});

/**
 * Never run: `@2.0` has no downgrade, so a host refuses a `@1.0` caller and an app
 * meets a `@1.0`-only host as unsupported.
 */
export const hostRemoteAccessSetUpgradeV10ToV20 = defineUpgradePath<
  typeof hostRemoteAccessSetV10,
  typeof hostRemoteAccessSetV20
>({
  from: hostRemoteAccessSetV10.schemaVersion,
  to: hostRemoteAccessSetV20.schemaVersion,
  upgradeRequest: () => {
    throw new Error(
      "host.remoteAccess.set v1.0 requests cannot be upgraded to v2.0: v2.0 only turns remote access off",
    );
  },
  upgradeResponse: () => {
    throw new Error(
      "host.remoteAccess.set v1.0 responses cannot be upgraded to v2.0: v1.0's state is not v2.0's off",
    );
  },
});

/**
 * Reads this computer's own row now and answers once that read ends, with no result
 * and no refusals. Any admitted person may call it. Off the released floor with
 * `unsupported`, so an older host keeps its two-minute interval.
 */
export const hostStatusRefreshV10 = defineRpcContract({
  method: "host.status.refresh",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.hostStatusRefreshRequestSchema,
  responseSchema: schemas.hostStatusRefreshResponseSchema,
});

export const environmentReviewV10 = defineRpcContract({
  method: "environment.review",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentReviewRequestSchema,
  responseSchema: schemas.environmentReviewResponseSchema,
});

export const environmentReviewV11 = defineRpcContract({
  method: "environment.review",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentReviewRequestSchema,
  responseSchema: schemas.environmentReviewResponseSchemaV11,
});

export const environmentReviewUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentReviewV10,
  typeof environmentReviewV11
>({
  from: environmentReviewV10.schemaVersion,
  to: environmentReviewV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    shownAt: null,
    acknowledgedAt: null,
    evidence: { version: null, at: null },
  }),
});

export const environmentReviewV12 = defineRpcContract({
  method: "environment.review",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: schemas.environmentReviewRequestSchema,
  responseSchema: schemas.environmentReviewResponseSchemaV12,
});

export const environmentReviewUpgradeV11ToV12 = defineUpgradePath<
  typeof environmentReviewV11,
  typeof environmentReviewV12
>({
  from: environmentReviewV11.schemaVersion,
  to: environmentReviewV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    entries: response.entries.map((entry) => ({
      ...entry,
      command: null,
      event: null,
      description: null,
      harness: null,
      value: null,
    })),
  }),
});

export const environmentSecretsVerifyV10 = defineRpcContract({
  method: "environment.secrets.verify",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsVerifyRequestSchema,
  responseSchema: schemas.environmentSecretsVerifyResponseSchema,
});

export const environmentSecretsVerifyV11 = defineRpcContract({
  method: "environment.secrets.verify",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsVerifyRequestSchemaV11,
  responseSchema: schemas.environmentSecretsVerifyResponseSchema,
});

export const environmentSecretsVerifyUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsVerifyV10,
  typeof environmentSecretsVerifyV11
>({
  from: environmentSecretsVerifyV10.schemaVersion,
  to: environmentSecretsVerifyV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentSecretsReplaceValueV10 = defineRpcContract({
  method: "environment.secrets.replaceValue",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsReplaceValueRequestSchema,
  responseSchema: schemas.environmentSecretsReplaceValueResponseSchema,
});

export const environmentSecretsReplaceValueV11 = defineRpcContract({
  method: "environment.secrets.replaceValue",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsReplaceValueRequestSchemaV11,
  responseSchema: schemas.environmentSecretsReplaceValueResponseSchema,
});

export const environmentSecretsReplaceValueUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsReplaceValueV10,
  typeof environmentSecretsReplaceValueV11
>({
  from: environmentSecretsReplaceValueV10.schemaVersion,
  to: environmentSecretsReplaceValueV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentSecretsUndoV10 = defineRpcContract({
  method: "environment.secrets.undo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsUndoRequestSchema,
  responseSchema: schemas.environmentSecretsUndoResponseSchema,
});

export const environmentSecretsUndoV11 = defineRpcContract({
  method: "environment.secrets.undo",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsUndoRequestSchemaV11,
  responseSchema: schemas.environmentSecretsUndoResponseSchema,
});

export const environmentSecretsUndoUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsUndoV10,
  typeof environmentSecretsUndoV11
>({
  from: environmentSecretsUndoV10.schemaVersion,
  to: environmentSecretsUndoV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentSecretsConsentV10 = defineRpcContract({
  method: "environment.secrets.consent",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: schemas.environmentSecretsConsentRequestSchema,
  responseSchema: schemas.environmentSecretsConsentResponseSchema,
});

export const environmentSecretsConsentV11 = defineRpcContract({
  method: "environment.secrets.consent",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: schemas.environmentSecretsConsentRequestSchemaV11,
  responseSchema: schemas.environmentSecretsConsentResponseSchema,
});

export const environmentSecretsConsentUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSecretsConsentV10,
  typeof environmentSecretsConsentV11
>({
  from: environmentSecretsConsentV10.schemaVersion,
  to: environmentSecretsConsentV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, environmentId: null }),
  upgradeResponse: (response) => response,
});

export const environmentAgentDefinitionsPutV10 = defineRpcContract({
  method: "environment.agentDefinitions.put",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: schemas.environmentAgentDefinitionsPutRequestSchema,
  responseSchema: schemas.environmentWriteOutcomeSchema,
});
export const environmentAgentDefinitionsPutV11 = defineRpcContract({
  method: "environment.agentDefinitions.put",
  schemaVersion: { major: 1, minor: 1 },
  requestSchema: schemas.environmentAgentDefinitionsPutRequestSchema,
  responseSchema: schemas.environmentLocalWriteOutcomeSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const environmentAgentDefinitionsPutV12 = defineRpcContract({
  method: "environment.agentDefinitions.put",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(environmentAgentDefinitionsPutV11.requestSchema),
  ),
  responseSchema: environmentAgentDefinitionsPutV11.responseSchema,
});

export const environmentAgentDefinitionsPutUpgradeV11ToV12 = defineUpgradePath<
  typeof environmentAgentDefinitionsPutV11,
  typeof environmentAgentDefinitionsPutV12
>({
  from: environmentAgentDefinitionsPutV11.schemaVersion,
  to: environmentAgentDefinitionsPutV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const environmentAgentDefinitionsPutUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentAgentDefinitionsPutV10,
  typeof environmentAgentDefinitionsPutV11
>({
  from: environmentAgentDefinitionsPutV10.schemaVersion,
  to: environmentAgentDefinitionsPutV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const environmentAgentDefinitionsDeleteV10 = defineRpcContract({
  method: "environment.agentDefinitions.delete",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: schemas.environmentAgentDefinitionsDeleteRequestSchema,
  responseSchema: schemas.environmentWriteOutcomeSchema,
});
export const environmentAgentDefinitionsDeleteV11 = defineRpcContract({
  method: "environment.agentDefinitions.delete",
  schemaVersion: { major: 1, minor: 1 },
  requestSchema: schemas.environmentAgentDefinitionsDeleteRequestSchema,
  responseSchema: schemas.environmentLocalWriteOutcomeSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const environmentAgentDefinitionsDeleteV12 = defineRpcContract({
  method: "environment.agentDefinitions.delete",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(
      environmentAgentDefinitionsDeleteV11.requestSchema,
    ),
  ),
  responseSchema: environmentAgentDefinitionsDeleteV11.responseSchema,
});

export const environmentAgentDefinitionsDeleteUpgradeV11ToV12 =
  defineUpgradePath<
    typeof environmentAgentDefinitionsDeleteV11,
    typeof environmentAgentDefinitionsDeleteV12
  >({
    from: environmentAgentDefinitionsDeleteV11.schemaVersion,
    to: environmentAgentDefinitionsDeleteV12.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: (response) => response,
  });
export const environmentAgentDefinitionsDeleteUpgradeV10ToV11 =
  defineUpgradePath<
    typeof environmentAgentDefinitionsDeleteV10,
    typeof environmentAgentDefinitionsDeleteV11
  >({
    from: environmentAgentDefinitionsDeleteV10.schemaVersion,
    to: environmentAgentDefinitionsDeleteV11.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: (response) => response,
  });

export const environmentSetupPutV10 = defineRpcContract({
  method: "environment.setup.put",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: schemas.environmentSetupPutRequestSchema,
  responseSchema: schemas.environmentWriteOutcomeSchema,
});
export const environmentSetupPutV11 = defineRpcContract({
  method: "environment.setup.put",
  schemaVersion: { major: 1, minor: 1 },
  requestSchema: schemas.environmentSetupPutRequestSchema,
  responseSchema: schemas.environmentLocalWriteOutcomeSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const environmentSetupPutV12 = defineRpcContract({
  method: "environment.setup.put",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(environmentSetupPutV11.requestSchema),
  ),
  responseSchema: environmentSetupPutV11.responseSchema,
});

export const environmentSetupPutUpgradeV11ToV12 = defineUpgradePath<
  typeof environmentSetupPutV11,
  typeof environmentSetupPutV12
>({
  from: environmentSetupPutV11.schemaVersion,
  to: environmentSetupPutV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const environmentSetupPutUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentSetupPutV10,
  typeof environmentSetupPutV11
>({
  from: environmentSetupPutV10.schemaVersion,
  to: environmentSetupPutV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const ENVIRONMENT_RPC_METHODS = {
  "config.env.localOverride.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "config.env.localOverride.set",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.configEnvLocalOverrideSetRequestSchema,
            responseSchema: schemas.configEnvLocalOverrideResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.env.localOverride.clear": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "config.env.localOverride.clear",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.configEnvLocalOverrideClearRequestSchema,
            responseSchema: schemas.configEnvLocalOverrideResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.localOverrides": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "environment.localOverrides",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.environmentLocalOverridesRequestSchema,
            responseSchema: schemas.environmentLocalOverridesResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.proposals": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentProposalsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentProposalsV11,
          upgradeFromPreviousVersion: environmentProposalsUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: environmentSecretsListV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsListV11,
          upgradeFromPreviousVersion: environmentSecretsListUpgradeV10ToV11,
        },
        2: {
          contract: environmentSecretsListV12,
          upgradeFromPreviousVersion: environmentSecretsListUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsCreateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsCreateV11,
          upgradeFromPreviousVersion: environmentSecretsCreateUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.verify": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsVerifyV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsVerifyV11,
          upgradeFromPreviousVersion: environmentSecretsVerifyUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.replaceValue": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsReplaceValueV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsReplaceValueV11,
          upgradeFromPreviousVersion:
            environmentSecretsReplaceValueUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.versions": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsVersionsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsVersionsV11,
          upgradeFromPreviousVersion: environmentSecretsVersionsUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.undo": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsUndoV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsUndoV11,
          upgradeFromPreviousVersion: environmentSecretsUndoUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.destroy": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsDestroyV10,
          upgradeFromPreviousVersion: null,
        },
        // `revoked` is an outcome `@1.0` cannot carry: the host never
        // answers it to a `@1.0` caller.
        1: {
          contract: environmentSecretsDestroyV11,
          upgradeFromPreviousVersion: environmentSecretsDestroyUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.rotation": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsRotationV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsRotationV11,
          upgradeFromPreviousVersion: environmentSecretsRotationUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.secrets.consent": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSecretsConsentV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSecretsConsentV11,
          upgradeFromPreviousVersion: environmentSecretsConsentUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.agentDefinitions.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentAgentDefinitionsListV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentAgentDefinitionsListV11,
          upgradeFromPreviousVersion:
            environmentAgentDefinitionsListUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.agentDefinitions.put": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: environmentAgentDefinitionsPutV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentAgentDefinitionsPutV11,
          upgradeFromPreviousVersion:
            environmentAgentDefinitionsPutUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: environmentAgentDefinitionsPutV12,
          upgradeFromPreviousVersion:
            environmentAgentDefinitionsPutUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.agentDefinitions.delete": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: environmentAgentDefinitionsDeleteV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentAgentDefinitionsDeleteV11,
          upgradeFromPreviousVersion:
            environmentAgentDefinitionsDeleteUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: environmentAgentDefinitionsDeleteV12,
          upgradeFromPreviousVersion:
            environmentAgentDefinitionsDeleteUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.setup.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentSetupGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSetupGetV11,
          upgradeFromPreviousVersion: environmentSetupGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.setup.put": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: environmentSetupPutV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSetupPutV11,
          upgradeFromPreviousVersion: environmentSetupPutUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: environmentSetupPutV12,
          upgradeFromPreviousVersion: environmentSetupPutUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.setup.attempts": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          // The caller's response schema strips the added field for 1.0.
          contract: environmentSetupAttemptsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentSetupAttemptsV11,
          upgradeFromPreviousVersion: environmentSetupAttemptsUpgradeV10ToV11,
        },
        2: {
          contract: environmentSetupAttemptsV12,
          upgradeFromPreviousVersion: environmentSetupAttemptsUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.reachDiagnostics": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "environment.reachDiagnostics",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.environmentReachDiagnosticsRequestSchema,
            responseSchema: schemas.environmentReachDiagnosticsResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.setup.retry": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "environment.setup.retry",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.environmentSetupRetryRequestSchema,
            responseSchema: schemas.environmentSetupRetryResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: environmentStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentStatusV11,
          upgradeFromPreviousVersion: environmentStatusUpgradeV10ToV11,
        },
        2: {
          contract: environmentStatusV12,
          upgradeFromPreviousVersion: environmentStatusUpgradeV11ToV12,
        },
        3: {
          contract: environmentStatusV13,
          upgradeFromPreviousVersion: environmentStatusUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.notices": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "environment.notices",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.environmentNoticesRequestSchema,
            responseSchema: schemas.environmentNoticesResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.undo": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineRpcContract({
            method: "environment.undo",
            schemaVersion: { major: 1, minor: 0 },
            requestSchema: schemas.environmentUndoRequestSchema,
            responseSchema: schemas.environmentUndoResponseSchema,
          }),
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "environment.review": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: environmentReviewV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentReviewV11,
          upgradeFromPreviousVersion: environmentReviewUpgradeV10ToV11,
        },
        2: {
          contract: environmentReviewV12,
          upgradeFromPreviousVersion: environmentReviewUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.remoteAccess.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostRemoteAccessSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostRemoteAccessSetV20,
          upgradeFromPreviousVersion: hostRemoteAccessSetUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.status.refresh": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostStatusRefreshV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;
