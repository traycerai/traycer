import {
  HELD_PREVIOUS_ACCOUNT,
  previousAccountDialFailure,
  previousAccountRestartRefusal,
} from "@traycer-clients/shared/test-fixtures/previous-account";
import { unsupportedHostMethodError } from "@traycer/protocol/host-transport/remote/unavailable-method-degrade";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcDispatch } from "../../internal/host-rpc";
import { hostRemovePreviousCommand } from "../host-remove-previous";
import { makeCtx, restoreStdin, stubStdin } from "./hook-test-helpers";

type PreviousAccountRead = (
  method: "host.previousAccount.read",
  params: Record<string, never>,
  dispatch: HostRpcDispatch,
) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  // The read as the command line really makes it, over the faked sign-in and
  // endpoint, for the cases that need its own refusal.
  realRead: { current: null as PreviousAccountRead | null },
  remove: vi.fn(),
  question: vi.fn(),
  auth: vi.fn(),
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  mocks.realRead.current = (method, params, dispatch) =>
    actual.callHostRpcWithDispatch(method, params, dispatch);
  return {
    ...actual,
    callHostRpcWithDispatch: mocks.read,
    callHostRpc: mocks.remove,
  };
});

vi.mock("../../internal/host-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-auth")>();
  return { ...actual, resolveHostAuth: mocks.auth };
});

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  return { ...actual, readHostPidMetadata: async () => null };
});

vi.mock("node:readline/promises", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("node:readline/promises")>();
  return {
    ...actual,
    createInterface: () => ({
      question: mocks.question,
      close: () => undefined,
    }),
  };
});

// The wait's sleeps run on the global timers, which the fake clock drives.
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...actual,
    setTimeout: <Value>(
      delayMs: number,
      value: Value,
      options: { readonly signal: AbortSignal },
    ): Promise<Value> =>
      new Promise<Value>((resolve, reject) => {
        const timer = globalThis.setTimeout(() => resolve(value), delayMs);
        options.signal.addEventListener(
          "abort",
          () => {
            globalThis.clearTimeout(timer);
            reject(options.signal.reason);
          },
          { once: true },
        );
      }),
  };
});

const FAILED_LINE =
  "✗ Couldn't remove them. Try again: traycer host remove-previous";
const SIGNED_OUT_LINE =
  "traycer: not signed in - run `traycer login` to authenticate.";

const realRead: PreviousAccountRead = (method, params, dispatch) => {
  if (mocks.realRead.current === null) throw new Error("No real read loaded");
  return mocks.realRead.current(method, params, dispatch);
};

const SIGNED_IN = {
  token: "made-up-token",
  authnBaseUrl: "https://authn.test",
  userId: "test-person",
};

beforeEach(() => {
  stubStdin({ isTTY: true, chunks: [] });
  mocks.read.mockReset().mockResolvedValue(HELD_PREVIOUS_ACCOUNT);
  mocks.remove.mockReset().mockResolvedValue({ outcome: "removed" });
  mocks.question.mockReset();
  mocks.auth.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  restoreStdin();
  vi.useRealTimers();
});

describe("traycer host remove-previous", () => {
  it("asks once, sends one remove on yes, and says removed only after that remove is answered removed and a serving host holds nothing", async () => {
    vi.useFakeTimers();
    mocks.question.mockResolvedValue("yes");
    const finalRead = Promise.withResolvers<{ readonly held: false }>();
    const finalReadAsked = Promise.withResolvers<void>();
    mocks.read
      .mockResolvedValueOnce(HELD_PREVIOUS_ACCOUNT)
      .mockRejectedValueOnce(previousAccountRestartRefusal())
      .mockImplementationOnce(realRead)
      .mockRejectedValueOnce(previousAccountDialFailure())
      .mockImplementationOnce(() => {
        finalReadAsked.resolve();
        return finalRead.promise;
      });
    // The third read finds no published endpoint.
    mocks.auth.mockResolvedValue(SIGNED_IN);
    const ctx = makeCtx();
    const settled = vi.fn();

    const pending = hostRemovePreviousCommand(ctx);
    void pending.then(settled, settled);
    await vi.advanceTimersByTimeAsync(1_500);
    await finalReadAsked.promise;

    expect(settled).not.toHaveBeenCalled();
    finalRead.resolve({ held: false });
    await expect(pending).resolves.toMatchObject({
      data: { outcome: "removed" },
      human: "✓ Removed.",
      exitCode: 0,
    });
    expect(vi.mocked(ctx.output.humanRequired).mock.calls).toEqual([
      [
        "Removes: 4 settings in Claude Code; 1 sign-in; changes made only on this computer by the previous account.\nKeeps: your projects and their files; settings Traycer didn't add.",
      ],
    ]);
    expect(mocks.question.mock.calls).toEqual([["Remove? [y/N] "]]);
    expect(mocks.remove.mock.calls).toEqual([
      ["host.previousAccount.remove", {}],
    ]);
  });

  it("sends no remove on no", async () => {
    mocks.question.mockResolvedValue("n");

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.question).toHaveBeenCalledTimes(1);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      data: { outcome: "declined" },
      human: "Nothing was removed.",
      exitCode: 1,
    });
  });

  it.each([
    {
      name: "asked for JSON",
      json: true,
      isTTY: true,
      arrange: () => undefined,
    },
    {
      name: "no terminal to ask at",
      json: false,
      isTTY: false,
      arrange: () => undefined,
    },
    {
      name: "the question fails",
      json: false,
      isTTY: true,
      arrange: () => {
        mocks.question.mockRejectedValue(new Error("stdin closed"));
      },
    },
  ])(
    "fails, sending no remove, on a held computer when $name",
    async ({ json, isTTY, arrange }) => {
      stubStdin({ isTTY, chunks: [] });
      mocks.question.mockResolvedValue("yes");
      arrange();
      const ctx = makeCtx();

      const result = await hostRemovePreviousCommand({
        ...ctx,
        runtime: { ...ctx.runtime, json },
      });

      expect(mocks.remove).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        data: { outcome: "failed" },
        human: FAILED_LINE,
        exitCode: 1,
      });
    },
  );

  it("fails on a remove the host could not finish, without waiting for a restart", async () => {
    mocks.question.mockResolvedValue("yes");
    mocks.remove.mockResolvedValue({ outcome: "failed" });

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      data: { outcome: "failed" },
      human: FAILED_LINE,
      exitCode: 1,
    });
  });

  it("says there is nothing to remove when the remove it sent is answered not held and a serving host holds nothing", async () => {
    mocks.question.mockResolvedValue("yes");
    mocks.remove.mockResolvedValue({ outcome: "not_held" });
    mocks.read
      .mockResolvedValueOnce(HELD_PREVIOUS_ACCOUNT)
      .mockResolvedValueOnce({ held: false });

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      data: { outcome: "not_held" },
      human: "Nothing to remove.",
      exitCode: 0,
    });
  });

  it("fails when the host still holds the settings after acknowledging the remove", async () => {
    mocks.question.mockResolvedValue("yes");

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      data: { outcome: "failed" },
      human: FAILED_LINE,
      exitCode: 1,
    });
  });

  it("gives up after 90 seconds on a verification read that never answers", async () => {
    vi.useFakeTimers();
    mocks.question.mockResolvedValue("yes");
    const hungReadAsked = Promise.withResolvers<void>();
    mocks.read
      .mockResolvedValueOnce(HELD_PREVIOUS_ACCOUNT)
      .mockImplementationOnce(() => {
        hungReadAsked.resolve();
        return new Promise<never>(() => undefined);
      });
    const settled = vi.fn();

    const pending = hostRemovePreviousCommand(makeCtx());
    void pending.then(settled, settled);
    await hungReadAsked.promise;
    await vi.advanceTimersByTimeAsync(89_999);

    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({
      data: { outcome: "failed" },
      human: FAILED_LINE,
      exitCode: 1,
    });
    expect(mocks.read.mock.calls[1]?.[2]).toMatchObject({
      signal: { aborted: true },
    });
  });

  it("ends with the sign-in error when verification finds no credentials", async () => {
    mocks.question.mockResolvedValue("yes");
    mocks.read
      .mockResolvedValueOnce(HELD_PREVIOUS_ACCOUNT)
      .mockImplementation(realRead);

    await expect(hostRemovePreviousCommand(makeCtx())).rejects.toMatchObject({
      code: "E_AUTH_NO_CREDENTIALS",
      message: SIGNED_OUT_LINE,
      exitCode: 1,
    });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });

  it("says there is nothing to remove on a computer that holds nothing, without asking", async () => {
    mocks.read.mockResolvedValue({ held: false });

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.question).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      data: { outcome: "not_held" },
      human: "Nothing to remove.",
      exitCode: 0,
    });
  });

  it.each([
    {
      name: "the host predates the read",
      arrange: () => {
        mocks.read.mockRejectedValue(
          unsupportedHostMethodError(
            "host.previousAccount.read",
            "previous-account-legacy",
          ),
        );
      },
      code: "E_HOST_UNSUPPORTED",
      message:
        "traycer: This host does not support 'host.previousAccount.read'. Upgrade the host to use this feature.",
    },
    {
      name: "no host is published",
      arrange: () => {
        mocks.auth.mockResolvedValue(SIGNED_IN);
        mocks.read.mockImplementation(realRead);
      },
      code: "E_HOST_NOT_RUNNING",
      message: "The host is not running. Run `traycer host ensure`.",
    },
    {
      name: "the connection fails before the read is sent",
      arrange: () => {
        mocks.read.mockRejectedValue(previousAccountDialFailure());
      },
      code: "E_HOST_UNREACHABLE",
      message: "Connection failed",
    },
    {
      name: "nobody is signed in",
      arrange: () => {
        mocks.read.mockImplementation(realRead);
      },
      code: "E_AUTH_NO_CREDENTIALS",
      message: SIGNED_OUT_LINE,
    },
  ])(
    "ends with the command line's own error when $name",
    async ({ arrange, code, message }) => {
      arrange();

      await expect(hostRemovePreviousCommand(makeCtx())).rejects.toMatchObject({
        code,
        message,
        exitCode: 1,
      });
      expect(mocks.read).toHaveBeenCalledTimes(1);
      expect(mocks.question).not.toHaveBeenCalled();
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it("says there is nothing to remove, asking and writing nothing, once a restarting host comes back holding nothing", async () => {
    mocks.read
      .mockRejectedValueOnce(previousAccountRestartRefusal())
      .mockResolvedValueOnce({ held: false });

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.question).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      data: { outcome: "not_held" },
      human: "Nothing to remove.",
      exitCode: 0,
    });
  });

  it("asks again when a restarting host comes back still holding the settings", async () => {
    mocks.read
      .mockRejectedValueOnce(previousAccountRestartRefusal())
      .mockResolvedValueOnce(HELD_PREVIOUS_ACCOUNT);
    mocks.question.mockResolvedValue("n");

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.question.mock.calls).toEqual([["Remove? [y/N] "]]);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(result).toMatchObject({ human: "Nothing was removed." });
  });

  it("fails when a host that was restarting at the first read never comes back", async () => {
    vi.useFakeTimers();
    const firstReadAsked = Promise.withResolvers<void>();
    mocks.read.mockImplementation(() => {
      firstReadAsked.resolve();
      return Promise.reject(previousAccountRestartRefusal());
    });

    const pending = hostRemovePreviousCommand(makeCtx());
    await firstReadAsked.promise;
    await vi.advanceTimersByTimeAsync(90_000);

    await expect(pending).resolves.toMatchObject({
      data: { outcome: "failed" },
      human: FAILED_LINE,
      exitCode: 1,
    });
    expect(mocks.question).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
