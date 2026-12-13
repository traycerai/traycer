import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  providersListResponseSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  callHostRpcWithDispatch,
  callHostRpcWithDispatchAndAuth,
  createManagedHostRequest,
} from "../../internal/host-rpc";
import { resolveHostAuth } from "../../internal/host-auth";
import { makeCtx } from "./command-test-support";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import {
  buildProfileRemoveCommand,
  buildProfileRenameCommand,
  buildProfileSetEnabledCommand,
} from "../profile-mutations";

const promptMock = vi.hoisted(() => ({
  question: vi.fn<(query: string) => Promise<string>>(),
  close: vi.fn<() => void>(),
}));

vi.mock("node:readline/promises", () => ({
  createInterface: () => promptMock,
}));

vi.mock("../../internal/managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../internal/managed-host-auth")
  >()),
  isManagedSignIn: () => true,
}));

vi.mock("../../internal/host-rpc", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/host-rpc")
  >("../../internal/host-rpc");
  return {
    ...actual,
    callHostRpcWithDispatch: vi.fn(),
    callHostRpcWithDispatchAndAuth: vi.fn(),
    createManagedHostRequest: vi.fn(),
  };
});

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));

const dispatchMock = vi.fn<typeof callHostRpcWithDispatch>();
const fetchMock = vi.fn<typeof fetch>();

const BINDING = 7;
const MATERIAL = 11;
const LIST_FLOOR = {
  method: "providers.list",
  version: { major: 10, minor: 19 },
};
const SET_ENABLED_FLOOR = {
  method: "providers.setEnabled",
  version: { major: 2, minor: 3 },
};
const SET_PROFILE_ENABLED_FLOOR = {
  method: "providers.setProfileEnabled",
  version: { major: 1, minor: 1 },
};

/** The fake host: what it lists, what binding it holds now, what it applied. */
const host: {
  binding: number;
  material: number;
  /** The highest providers.list minor the host negotiates. */
  listMinor: number;
  /** The highest minor of each write the host negotiates. */
  setEnabledMinor: number;
  setProfileEnabledMinor: number;
  deleted: boolean;
  applied: string[];
  /** Runs after the list is served, as a rebind during a prompt would. */
  afterList: (() => void) | null;
  list: ProvidersListResponse;
} = {
  binding: BINDING,
  material: MATERIAL,
  listMinor: 19,
  setEnabledMinor: 3,
  setProfileEnabledMinor: 1,
  deleted: false,
  applied: [],
  afterList: null,
  list: providersListResponseSchema.parse({ providers: [], native: null }),
};

function nonInteractive(): CommandContext {
  const ctx = makeCtx();
  return { ...ctx, runtime: { ...ctx.runtime, nonInteractive: true } };
}

/** The credential home a host lists for a readable, self-sufficient local folder. */
function home(patch: Record<string, unknown>): Record<string, unknown> {
  return {
    homeAddress: "fixture-home",
    bindingVersion: BINDING,
    materialRevision: MATERIAL,
    custodyVersion: 1,
    custodyClass: "self-sufficient",
    environmentPresence: null,
    handoffEnvironmentId: null,
    materialFingerprint: "fixture-fingerprint",
    observation: null,
    materialMatchesBinding: "yes",
    ...patch,
  };
}

/** A row as the host lists an unlinked local profile: its own id as its record id. */
function row(profileId: string, alias: string | null): Record<string, unknown> {
  return {
    profileId,
    kind: "managed",
    authType: "oauth",
    label: "Work",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "ok",
    enabled: true,
    aliases: alias === null ? [] : [alias],
    environmentProfileId: profileId,
    presence: { kind: "admitted", bindingVersion: BINDING },
    readability: { kind: "readable", reason: null },
    credentialHome: home({}),
    personNotice: null,
    terminalOnThisComputer: false,
  };
}

const ROWS = [
  row("local-work", "local-alias"),
  row("prompt\nwork", "prompt-alias"),
  row("synced-work", "synced-alias"),
  row("item-work", "item-alias"),
  { ...row("folded-work", "folded-alias"), otherNames: [] },
  {
    ...row("unknown-work", "unknown-alias"),
    presence: { kind: "admitted", bindingVersion: "unknown" },
  },
  { ...row("bare-work", "bare-alias"), presence: undefined },
  row("dup-a", "dup"),
  row("dup-b", "dup"),
  row("conflicting", "unique-alias"),
  row("another", "conflicting"),
  row("removed", "removed-alias"),
  {
    ...row("pending", "pending-alias"),
    presence: { kind: "placeholder-only" },
  },
  { ...row("ambient", "ambient-alias"), kind: "ambient" },
  row("plain-work", null),
  { ...row("nohome-work", "nohome-alias"), credentialHome: undefined },
  {
    ...row("homeunknown-work", "homeunknown-alias"),
    credentialHome: home({ bindingVersion: "unknown" }),
  },
  {
    ...row("revunknown-work", "revunknown-alias"),
    credentialHome: home({ materialRevision: "unknown" }),
  },
  {
    ...row("mismatch-work", "mismatch-alias"),
    credentialHome: home({ bindingVersion: BINDING + 1 }),
  },
  {
    ...row("envpresence-work", "envpresence-alias"),
    credentialHome: home({
      environmentPresence: {
        scope: "environment",
        environmentId: "fixture-environment",
        state: "admitted",
        retainedReason: null,
        cause: null,
      },
    }),
  },
  {
    ...row("handoff-work", "handoff-alias"),
    credentialHome: home({ handoffEnvironmentId: "fixture-environment" }),
  },
  {
    ...row("brokered-work", "brokered-alias"),
    credentialHome: home({ custodyClass: "brokered" }),
  },
  {
    ...row("unreadable-work", "unreadable-alias"),
    readability: { kind: "unreadable", reason: "unreadable" },
  },
];

function listOf(overrides: {
  readonly scope?: "personal" | null;
  readonly onHostOnly?: readonly string[] | null;
  readonly placement?: object | null;
  readonly missingRevision?: string;
  /** The revision `onHostOnly` lists for a profile, when it differs from its row. */
  readonly revisions?: Readonly<Record<string, number>>;
  readonly duplicate?: string;
}): ProvidersListResponse {
  const onHostOnly =
    overrides.onHostOnly === undefined
      ? [
          "local-work",
          "prompt\nwork",
          "item-work",
          "folded-work",
          "unknown-work",
          "bare-work",
          "dup-a",
          "dup-b",
          "conflicting",
          "another",
          "removed",
          "pending",
          "ambient",
          "plain-work",
          "nohome-work",
          "homeunknown-work",
          "revunknown-work",
          "mismatch-work",
          "envpresence-work",
          "handoff-work",
          "brokered-work",
          "unreadable-work",
        ]
      : overrides.onHostOnly;
  const placement =
    overrides.placement === undefined
      ? { kind: "environment", environmentId: "fixture-environment" }
      : overrides.placement;
  return providersListResponseSchema.parse({
    providers: [
      {
        providerId: "claude-code",
        enabled: true,
        disabledBy: null,
        selected: { kind: "bundled" },
        candidates: [],
        authPending: false,
        checkedAt: null,
        apiKey: { supported: false, configured: false, source: null },
        auth: {
          status: "authenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
        profiles: ROWS,
      },
    ],
    native: null,
    scope: overrides.scope === undefined ? "personal" : overrides.scope,
    ...(onHostOnly === null
      ? {}
      : {
          onHostOnly: [
            ...onHostOnly.map((profileId) => ({
              providerId: "claude-code",
              profileId,
              ...(overrides.missingRevision === profileId
                ? {}
                : {
                    materialRevision:
                      overrides.revisions?.[profileId] ?? MATERIAL,
                  }),
            })),
            ...(overrides.duplicate !== undefined
              ? [
                  {
                    providerId: "claude-code",
                    profileId: overrides.duplicate,
                    materialRevision: MATERIAL + 1,
                  },
                ]
              : []),
          ],
        }),
    ...(placement === null
      ? {}
      : {
          environmentItems: {
            placement,
            profiles: [
              {
                providerId: "claude-code",
                profileId: "item-work",
                itemKey: "item-key",
                renames: true,
              },
            ],
            mcpServers: [],
          },
        }),
    removedProfiles: [
      { providerId: "claude-code", profileId: "removed", aliases: ["retired"] },
    ],
    profileRecordsEnvironmentId: "fixture-environment",
  });
}

function writeCalls(): readonly string[] {
  return dispatchMock.mock.calls
    .map(([method]) => method)
    .filter((method) => method !== "providers.list");
}

function installHost(): void {
  dispatchMock.mockImplementation(async (method, params, dispatch) => {
    if (method === "providers.list") {
      const listFloor = dispatch.requiredHostMethodVersion;
      if (listFloor === null || listFloor.version.minor > host.listMinor)
        throw new Error("host lists no material revision");
      const answer = host.list;
      host.afterList?.();
      return answer;
    }
    const floor = dispatch.requiredHostMethodVersion;
    const supported =
      method === "providers.setEnabled"
        ? host.setEnabledMinor
        : host.setProfileEnabledMinor;
    if (floor === null || floor.version.minor > supported)
      throw new Error("host does not take the guarded write");
    if (
      !("expectedLocalBindingVersion" in params) ||
      params.expectedLocalBindingVersion !== host.binding ||
      !("expectedLocalMaterialRevision" in params) ||
      params.expectedLocalMaterialRevision !== host.material
    )
      throw new Error("binding changed");
    host.applied.push(method);
    if ("profileAction" in params && params.profileAction?.type === "remove")
      host.deleted = true;
    return { profileId: "local-work", enabled: true };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  host.binding = BINDING;
  host.material = MATERIAL;
  host.listMinor = 19;
  host.setEnabledMinor = 3;
  host.setProfileEnabledMinor = 1;
  host.deleted = false;
  host.applied = [];
  host.afterList = null;
  host.list = listOf({});
  vi.mocked(createManagedHostRequest).mockReturnValue(dispatchMock);
  installHost();
  vi.stubGlobal("fetch", fetchMock);
  promptMock.question.mockResolvedValue("y");
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(createManagedHostRequest).toHaveBeenCalledTimes(1);
  expect(dispatchMock).toHaveBeenNthCalledWith(
    1,
    "providers.list",
    { native: null },
    expect.objectContaining({ requiredHostMethodVersion: LIST_FLOOR }),
  );
  expect(callHostRpcWithDispatchAndAuth).not.toHaveBeenCalled();
  expect(callHostRpcWithDispatch).not.toHaveBeenCalled();
  expect(resolveHostAuth).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

const rename = (profile: string) =>
  buildProfileRenameCommand({ provider: "claude", profile, label: "Renamed" })(
    makeCtx(),
  );
const toggle = (profile: string) =>
  buildProfileSetEnabledCommand({
    provider: "claude",
    profile,
    enabled: false,
  })(makeCtx());
const remove = (profile: string) =>
  buildProfileRemoveCommand({ provider: "claude", profile, yes: true })(
    nonInteractive(),
  );

describe("managed local profile writes carry the listed binding", () => {
  it("renames by alias under setEnabled 2.3 with the listed binding", async () => {
    const result = await rename("local-alias");

    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: {
          type: "rename",
          profileId: "local-work",
          label: "Renamed",
          environmentProfileId: null,
        },
        expectedLocalBindingVersion: BINDING,
        expectedLocalMaterialRevision: MATERIAL,
      },
      expect.objectContaining({ requiredHostMethodVersion: SET_ENABLED_FLOOR }),
    );
    expect(result.exitCode).toBe(0);
  });

  it.each([true, false])(
    "sets enabled=%s under setProfileEnabled 1.1 with the listed binding",
    async (enabled) => {
      await buildProfileSetEnabledCommand({
        provider: "claude",
        profile: "local-work",
        enabled,
      })(makeCtx());

      expect(dispatchMock).toHaveBeenCalledWith(
        "providers.setProfileEnabled",
        {
          providerId: "claude-code",
          profileId: "local-work",
          enabled,
          expectedLocalBindingVersion: BINDING,
          expectedLocalMaterialRevision: MATERIAL,
        },
        expect.objectContaining({
          requiredHostMethodVersion: SET_PROFILE_ENABLED_FLOOR,
        }),
      );
    },
  );

  it("removes on --yes under setEnabled 2.3 with the listed binding", async () => {
    await remove("local-work");

    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: { type: "remove", profileId: "local-work" },
        expectedLocalBindingVersion: BINDING,
        expectedLocalMaterialRevision: MATERIAL,
      },
      expect.objectContaining({ requiredHostMethodVersion: SET_ENABLED_FLOOR }),
    );
    expect(promptMock.question).not.toHaveBeenCalled();
    expect(host.deleted).toBe(true);
  });

  describe("removal confirmation", () => {
    const stdinTtyBefore = Object.getOwnPropertyDescriptor(
      process.stdin,
      "isTTY",
    );

    beforeEach(() => {
      Object.defineProperty(process.stdin, "isTTY", {
        value: true,
        configurable: true,
        writable: true,
      });
    });

    afterEach(() => {
      if (stdinTtyBefore === undefined) {
        Reflect.deleteProperty(process.stdin, "isTTY");
      } else {
        Object.defineProperty(process.stdin, "isTTY", stdinTtyBefore);
      }
    });

    const removeAtPrompt = () =>
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "prompt-alias",
        yes: false,
      })(makeCtx());

    it("confirms and removes a readable alias-free row whose home matches", async () => {
      await buildProfileRemoveCommand({
        provider: "claude",
        profile: "plain-work",
        yes: false,
      })(makeCtx());

      expect(promptMock.question).toHaveBeenCalledExactlyOnceWith(
        "Remove claude (Claude Code) profile plain-work and its stored sign-in? [y/N] ",
      );
      expect(dispatchMock).toHaveBeenLastCalledWith(
        "providers.setEnabled",
        {
          providerId: "claude-code",
          enabled: true,
          profileAction: { type: "remove", profileId: "plain-work" },
          expectedLocalBindingVersion: BINDING,
          expectedLocalMaterialRevision: MATERIAL,
        },
        expect.anything(),
      );
      expect(host.deleted).toBe(true);
    });

    it("asks nothing when the row's revision is 11 but onHostOnly lists 12", async () => {
      host.material = MATERIAL + 1;
      host.list = listOf({ revisions: { "plain-work": host.material } });

      await expect(
        buildProfileRemoveCommand({
          provider: "claude",
          profile: "plain-work",
          yes: false,
        })(makeCtx()),
      ).rejects.toMatchObject({ exitCode: 1 });

      expect(promptMock.question).not.toHaveBeenCalled();
      expect(writeCalls()).toEqual([]);
    });

    it("confirms the printable canonical id and removes that same binding by alias", async () => {
      await removeAtPrompt();

      expect(promptMock.question).toHaveBeenCalledExactlyOnceWith(
        "Remove claude (Claude Code) profile prompt\\x0awork and its stored sign-in? [y/N] ",
      );
      expect(dispatchMock).toHaveBeenLastCalledWith(
        "providers.setEnabled",
        expect.objectContaining({
          profileAction: { type: "remove", profileId: "prompt\nwork" },
          expectedLocalBindingVersion: BINDING,
          expectedLocalMaterialRevision: MATERIAL,
        }),
        expect.anything(),
      );
      expect(host.deleted).toBe(true);
    });

    it.each([
      ["no material revision listed", { missingRevision: "prompt\nwork" }],
      ["two canonical entries listed", { duplicate: "prompt\nwork" }],
    ] as const)(
      "asks nothing and sends nothing with %s",
      async (_name, overrides) => {
        host.list = listOf(overrides);

        await expect(removeAtPrompt()).rejects.toMatchObject({ exitCode: 1 });

        expect(promptMock.question).not.toHaveBeenCalled();
        expect(writeCalls()).toEqual([]);
      },
    );

    it("refuses a 10.18 list before asking about removal", async () => {
      host.listMinor = 18;
      await expect(removeAtPrompt()).rejects.toThrow("no material revision");
      expect(promptMock.question).not.toHaveBeenCalled();
      expect(writeCalls()).toEqual([]);
    });

    it("sends nothing when the prompt is declined", async () => {
      promptMock.question.mockResolvedValue("n");

      await expect(removeAtPrompt()).rejects.toMatchObject({
        message: "traycer: profile not removed.",
      });
      expect(writeCalls()).toEqual([]);
    });

    it("asks nothing and sends nothing for a folded record carrying otherNames []", async () => {
      await expect(
        buildProfileRemoveCommand({
          provider: "claude",
          profile: "folded-alias",
          yes: false,
        })(makeCtx()),
      ).rejects.toMatchObject({ exitCode: 1 });

      expect(promptMock.question).not.toHaveBeenCalled();
      expect(writeCalls()).toEqual([]);
    });

    it.each(["binding", "material"] as const)(
      "deletes nothing when only the %s version changes while confirming",
      async (version) => {
        promptMock.question.mockImplementationOnce(async () => {
          host[version] += 1;
          return "y";
        });

        await expect(removeAtPrompt()).rejects.toThrow("binding changed");

        expect(writeCalls()).toEqual(["providers.setEnabled"]);
        expect(dispatchMock).toHaveBeenLastCalledWith(
          "providers.setEnabled",
          expect.objectContaining({
            profileAction: { type: "remove", profileId: "prompt\nwork" },
            expectedLocalBindingVersion: BINDING,
            expectedLocalMaterialRevision: MATERIAL,
          }),
          expect.anything(),
        );
        expect(host.deleted).toBe(false);
      },
    );
  });

  it("requires --yes for non-interactive removal", async () => {
    await expect(
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "local-work",
        yes: false,
      })(nonInteractive()),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.INVALID_ARGUMENT });
    expect(writeCalls()).toEqual([]);
  });

  const actions = [
    ["rename", () => rename("local-work")],
    ["toggle", () => toggle("local-work")],
    ["remove", () => remove("local-work")],
  ] as const;

  describe.each(["binding", "material"] as const)(
    "only the %s version changed after the list",
    (version) => {
      it.each(actions)("%s applies nothing", async (_name, run) => {
        host.afterList = () => {
          host[version] += 1;
        };
        await expect(run()).rejects.toThrow("binding changed");
        expect(writeCalls()).toHaveLength(1);
        expect(host.applied).toEqual([]);
      });
    },
  );

  it.each(actions)(
    "refuses %s before any write on a list below 10.19",
    async (_name, run) => {
      host.listMinor = 18;
      await expect(run()).rejects.toThrow("no material revision");
      expect(writeCalls()).toEqual([]);
    },
  );

  describe("an older host", () => {
    it.each([
      ["rename", () => rename("local-work"), "setEnabled"],
      ["remove", () => remove("local-work"), "setEnabled"],
      ["toggle", () => toggle("local-work"), "setProfileEnabled"],
    ] as const)(
      "refuses %s below its floor with one attempt and no fallback",
      async (_n, run, line) => {
        if (line === "setEnabled") host.setEnabledMinor = 2;
        else host.setProfileEnabledMinor = 0;

        await expect(run()).rejects.toThrow("guarded write");

        expect(writeCalls()).toHaveLength(1);
        expect(host.applied).toEqual([]);
        expect(host.deleted).toBe(false);
      },
    );
  });
});

describe("managed writes refuse targets the host does not list as local", () => {
  const commands = [
    ["rename", rename],
    ["toggle", toggle],
    ["remove", remove],
  ] as const;

  describe.each([
    ["an unknown id", "no-such-profile", {}],
    ["a synced lookalike with no local listing", "synced-alias", {}],
    ["an environment item even when listed on this host", "item-alias", {}],
    ["an ambiguous alias", "dup", {}],
    ["an ambiguous canonical id", "unique-alias", {}],
    ["a removed profile", "removed-alias", {}],
    ["a placeholder-only row", "pending-alias", {}],
    ["the ambient row", "ambient-alias", {}],
    ["a row whose binding is unknown", "unknown-alias", {}],
    ["a folded record carrying otherNames []", "folded-alias", {}],
    [
      "a row listed with no material revision",
      "local-alias",
      { missingRevision: "local-work" },
    ],
    [
      "a duplicate canonical onHostOnly entry",
      "local-alias",
      { duplicate: "local-work" },
    ],
    ["a row with no presence", "bare-alias", {}],
    [
      "a row revision 11 against onHostOnly 12, binding 7",
      "plain-work",
      { revisions: { "plain-work": MATERIAL + 1 } },
    ],
    ["a row with no credential home", "nohome-alias", {}],
    ["a home with an unknown binding version", "homeunknown-alias", {}],
    ["a home with an unknown material revision", "revunknown-alias", {}],
    [
      "a home binding that differs from the presence binding",
      "mismatch-alias",
      {},
    ],
    ["a home with environment presence", "envpresence-alias", {}],
    ["a home with a handoff environment", "handoff-alias", {}],
    ["a home that is not self-sufficient", "brokered-alias", {}],
    ["an unreadable row", "unreadable-alias", {}],
    ["no local list", "local-alias", { onHostOnly: null }],
    ["no item evidence", "local-alias", { placement: null }],
    ["no personal listing", "local-alias", { scope: null }],
    [
      "inconsistent placement",
      "local-alias",
      { placement: { kind: "environment", environmentId: "other" } },
    ],
    [
      "an unsettled placement",
      "local-alias",
      { placement: { kind: "unsettled" } },
    ],
    ["no placement", "local-alias", { placement: { kind: "none" } }],
  ] as const)("%s", (_name, profile, overrides) => {
    it.each(commands)("%s sends nothing", async (_verb, run) => {
      host.list = listOf(overrides);

      await expect(run(profile)).rejects.toMatchObject({ exitCode: 1 });

      expect(writeCalls()).toEqual([]);
      expect(host.applied).toEqual([]);
    });
  });
});
