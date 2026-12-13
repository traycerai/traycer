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

function nonInteractive(): CommandContext {
  const ctx = makeCtx();
  return { ...ctx, runtime: { ...ctx.runtime, nonInteractive: true } };
}

function localRow(profileId: string, alias: string): object {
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
    aliases: [alias],
    personNotice: null,
    terminalOnThisComputer: false,
  };
}

function listOf(rows: readonly object[]): ProvidersListResponse {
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
        profiles: rows,
      },
    ],
    native: null,
    removedProfiles: [
      { providerId: "claude-code", profileId: "removed", aliases: ["retired"] },
    ],
    profileRecordsEnvironmentId: "fixture-environment",
  });
}

const listed = listOf([
  localRow("local-work", "local-alias"),
  {
    ...localRow("synced-work", "synced-alias"),
    environmentProfileId: "synced-work",
  },
  localRow("conflicting", "unique-alias"),
  localRow("other", "conflicting"),
  localRow("removed", "removed-alias"),
  localRow("dup-a", "dup"),
  localRow("dup-b", "dup"),
  {
    ...localRow("pending", "pending-alias"),
    presence: { kind: "placeholder-only" },
  },
  {
    ...localRow("detached", "detached-alias"),
    environmentProfileId: "another-id",
  },
  { ...localRow("ambient", "ambient-alias"), kind: "ambient" },
]);

function mutationCalls(): readonly string[] {
  return dispatchMock.mock.calls
    .map(([method]) => method)
    .filter((method) => method !== "providers.list");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createManagedHostRequest).mockReturnValue(dispatchMock);
  dispatchMock.mockImplementation(async (method) => {
    if (method === "providers.list") return listed;
    return { enabled: true };
  });
  vi.stubGlobal("fetch", fetchMock);
  promptMock.question.mockResolvedValue("y");
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(createManagedHostRequest).toHaveBeenCalledTimes(1);
  expect(callHostRpcWithDispatchAndAuth).not.toHaveBeenCalled();
  expect(callHostRpcWithDispatch).not.toHaveBeenCalled();
  expect(resolveHostAuth).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

describe("managed local profile mutations", () => {
  it("renames a local row by its alias through providers.setEnabled", async () => {
    const result = await buildProfileRenameCommand({
      provider: "claude",
      profile: "local-alias",
      label: "Renamed",
    })(makeCtx());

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
      },
      expect.objectContaining({
        requiredHostMethodVersion: {
          method: "providers.setEnabled",
          version: { major: 2, minor: 1 },
        },
      }),
    );
    expect(mutationCalls()).toEqual(["providers.setEnabled"]);
    expect(result.exitCode).toBe(0);
  });

  it.each([true, false])(
    "sets a local row enabled=%s through providers.setProfileEnabled",
    async (enabled) => {
      const result = await buildProfileSetEnabledCommand({
        provider: "claude",
        profile: "local-work",
        enabled,
      })(makeCtx());

      expect(dispatchMock).toHaveBeenCalledWith(
        "providers.setProfileEnabled",
        { providerId: "claude-code", profileId: "local-work", enabled },
        expect.anything(),
      );
      expect(mutationCalls()).toEqual(["providers.setProfileEnabled"]);
      expect(result.exitCode).toBe(0);
    },
  );

  it("removes a local row on --yes without a prompt", async () => {
    const result = await buildProfileRemoveCommand({
      provider: "claude",
      profile: "local-work",
      yes: true,
    })(nonInteractive());

    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: { type: "remove", profileId: "local-work" },
      },
      expect.anything(),
    );
    expect(promptMock.question).not.toHaveBeenCalled();
    expect(result.exitCode).toBe(0);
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

    it("removes after a confirmed prompt", async () => {
      await buildProfileRemoveCommand({
        provider: "claude",
        profile: "local-work",
        yes: false,
      })(makeCtx());

      expect(promptMock.question).toHaveBeenCalledTimes(1);
      expect(mutationCalls()).toEqual(["providers.setEnabled"]);
    });

    it("sends nothing when the prompt is declined", async () => {
      promptMock.question.mockResolvedValue("n");

      await expect(
        buildProfileRemoveCommand({
          provider: "claude",
          profile: "local-work",
          yes: false,
        })(makeCtx()),
      ).rejects.toMatchObject({ message: "traycer: profile not removed." });
      expect(mutationCalls()).toEqual([]);
    });
  });

  it("requires --yes for non-interactive removal", async () => {
    await expect(
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "local-work",
        yes: false,
      })(nonInteractive()),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.INVALID_ARGUMENT });
    expect(promptMock.question).not.toHaveBeenCalled();
    expect(mutationCalls()).toEqual([]);
  });

  it.each([
    "no-such-profile",
    "dup",
    "unique-alias",
    "removed-alias",
    "synced-alias",
    "pending-alias",
    "detached-alias",
    "ambient-alias",
  ])(
    "requires one removable local row even with --yes (%s)",
    async (profile) => {
      await expect(
        buildProfileRemoveCommand({ provider: "claude", profile, yes: true })(
          nonInteractive(),
        ),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
    },
  );

  it("keeps a synced alias off the local rename path", async () => {
    await expect(
      buildProfileRenameCommand({
        provider: "claude",
        profile: "synced-alias",
        label: "Name",
      })(makeCtx()),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
    expect(mutationCalls()).toEqual([]);
  });

  it("surfaces a revoked write without falling back or retrying", async () => {
    const refusal = new Error("write refused");
    dispatchMock.mockResolvedValueOnce(listed).mockRejectedValueOnce(refusal);
    await expect(
      buildProfileSetEnabledCommand({
        provider: "claude",
        profile: "local-work",
        enabled: false,
      })(makeCtx()),
    ).rejects.toBe(refusal);
    expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
      "providers.list",
      "providers.setProfileEnabled",
    ]);
  });

  it("never switches a synced row locally", async () => {
    await expect(
      buildProfileSetEnabledCommand({
        provider: "claude",
        profile: "synced-work",
        enabled: false,
      })(makeCtx()),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
    expect(mutationCalls()).toEqual([]);
  });
});
