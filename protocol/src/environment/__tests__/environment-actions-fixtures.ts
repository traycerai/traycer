import { directory } from "./multi-environment-fixtures";

const {
  owner,
  environmentId,
  generation,
  directoryRevision,
  rosterRevision,
  audienceRevision,
  accessRevision,
} = directory.authorized[0];
const target = {
  owner,
  environmentId,
  generation,
  directoryRevision,
  rosterRevision,
  audienceRevision,
  accessRevision,
};
const actor = { personId: "person", seatId: "seat", actingAs: null };
const identity = { operationId: "create", actor, fingerprint: "draft" };
const ownerAction = {
  ...identity,
  owner,
  expectedDirectoryRevision: directoryRevision,
};
const previewRef = "source-snapshot";
const leave = {
  ...identity,
  operationId: "leave",
  fingerprint: "membership",
  target,
  kind: "leave",
};
const installation = {
  installationId: "installation",
  installationGeneration: "2",
  scopeGeneration: "6",
};
const provider = "chat";
const other = "env_00000000000000000000000002";

export const actionBytes = {
  replacement: JSON.stringify({
    request: {
      operation: { ...identity, target },
      scope: { kind: "here", environmentId },
      key: "plan",
      kind: "managed_profile",
      os: "",
      itemRevision: "3",
      action: "onlyHere",
    },
    previewRef,
  }),
  create: JSON.stringify({
    ...ownerAction,
    name: "Analytics",
    audience: "chosen",
    chosen: [],
    copyFrom: target,
    initialLimit: "0",
    previewRef,
  }),
  createPreview: JSON.stringify({
    operationId: identity.operationId,
    previewRef,
    everywhere: [{ kind: "connector", name: "Chat" }],
    shared: [{ kind: "secret", name: "Build" }],
    copied: ["models", "sandbox", "shell"],
    peopleCount: 1,
    roleCounts: { editor: 1 },
    capabilities: ["setSpendLimit"],
  }),
  invite: JSON.stringify({
    ...identity,
    operationId: "invite",
    fingerprint: "choices",
    teamId: owner.teamId,
    expectedDirectoryRevision: directoryRevision,
    choices: [
      {
        destination: target,
        role: "viewer",
        intent: "automatic",
        lockedDefault: true,
      },
      {
        destination: { ...target, environmentId: other },
        role: "editor",
        intent: "explicit",
        lockedDefault: false,
      },
    ],
  }),
  leave: JSON.stringify(leave),
  confirm: JSON.stringify({
    change: leave,
    previewRef: "roster-snapshot",
    lastEditorConfirmed: true,
  }),
  inventory: JSON.stringify({
    owner,
    directoryRevision,
    environmentId,
    capabilities: ["shareWithFuture"],
    destinations: [
      { environmentId, name: "Default", capabilities: ["shareInto"] },
      { environmentId: other, name: "Production", capabilities: [] },
    ],
    installations: [
      {
        ...installation,
        provider,
        accountLabel: null,
        originEnvironmentId: other,
        name: "Chat",
        capabilities: ["shareWithFuture"],
        scope: "includingFuture",
        usedIn: [
          { environmentId: other, name: "Production", capabilities: [] },
        ],
        excluded: [
          { environmentId, name: "Default", capabilities: ["shareInto"] },
        ],
        available: false,
      },
    ],
  }),
  setup: JSON.stringify({
    ...ownerAction,
    operationId: "setup",
    fingerprint: "chosen",
    provider,
    originEnvironmentId: other,
    scope: { kind: "fixed", environmentIds: [other] },
  }),
  exclude: JSON.stringify({
    ...ownerAction,
    operationId: "exclude",
    fingerprint: "one",
    ...installation,
    kind: "exclude",
    target,
  }),
};
