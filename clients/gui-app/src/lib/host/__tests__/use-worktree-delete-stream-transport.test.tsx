import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

interface DialOptions {
  readonly bearer: () => string | null;
}

const mocks = vi.hoisted(() => ({
  openOneShotStreamTransport: vi.fn<(options: DialOptions) => string>(),
  credentials: "token-a" as string | null,
}));

vi.mock("@/lib/host/one-shot-stream-transport", () => ({
  openOneShotStreamTransport: mocks.openOneShotStreamTransport,
}));

const TARGET = { hostId: "host-1" };

vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({
    findById: (hostId: string) => (hostId === TARGET.hostId ? TARGET : null),
  }),
  useHostClient: () => ({
    getRequestContextUserId: (): string => "user-a",
    getRequestContext: () =>
      mocks.credentials === null ? null : { credentials: mocks.credentials },
  }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    authnBaseUrl: "https://authn.invalid",
    hostTokens: {},
  }),
}));

vi.mock("@/lib/host/transport-key", () => ({
  dialableHostEndpoint: () => null,
}));

import { useWorktreeDeleteStreamTransportFactory } from "@/lib/host/use-worktree-delete-stream-transport";

const OPENED = "the opened transport";

function pressWith(state: { current: boolean }): WritePress {
  return {
    signIn: { isCurrent: () => state.current },
    notice: { shows: () => true, hold: () => undefined },
    legs: new PressLegs(),
  };
}

beforeEach(() => {
  mocks.openOneShotStreamTransport.mockReset();
  mocks.openOneShotStreamTransport.mockReturnValue(OPENED);
  mocks.credentials = "token-a";
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the worktree delete stream opener", () => {
  it("refuses to open once its press's sign-in ended: nothing is dialled, it reads not-sent and counts no leg", () => {
    const current = { current: true };
    const press = pressWith(current);
    const { result } = renderHook(() =>
      useWorktreeDeleteStreamTransportFactory(),
    );
    const open = result.current(press);
    current.current = false;

    let thrown: unknown = null;
    try {
      open(TARGET.hostId);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SettingsSaveSignInEndedError);
    if (!(thrown instanceof SettingsSaveSignInEndedError)) return;
    expect(mocks.openOneShotStreamTransport).not.toHaveBeenCalled();
    expect(wasRequestNotSent(thrown)).toBe(true);
    expect(press.legs.mayHaveSent()).toBe(false);
  });

  it("hands the transport a bearer that answers the credential while the press is current and null after it ended", () => {
    const current = { current: true };
    const { result } = renderHook(() =>
      useWorktreeDeleteStreamTransportFactory(),
    );
    result.current(pressWith(current))(TARGET.hostId);
    const call = mocks.openOneShotStreamTransport.mock.lastCall;
    if (call === undefined) throw new Error("no dial");
    const [options] = call;

    expect(options.bearer()).toBe("token-a");
    current.current = false;
    expect(options.bearer()).toBeNull();
  });

  it("counts a successful open as a leg of the press, and a failed open as none", () => {
    const press = pressWith({ current: true });
    const { result } = renderHook(() =>
      useWorktreeDeleteStreamTransportFactory(),
    );

    mocks.openOneShotStreamTransport.mockImplementationOnce(() => {
      throw new Error("dial refused");
    });
    expect(() => result.current(press)(TARGET.hostId)).toThrow("dial refused");
    expect(press.legs.mayHaveSent()).toBe(false);

    result.current(press)(TARGET.hostId);
    expect(press.legs.mayHaveSent()).toBe(true);
  });
});
