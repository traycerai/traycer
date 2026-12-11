import { act, cleanup, renderHook } from "@testing-library/react";
import type {
  OrganizationAction,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAppearanceEdits } from "@/hooks/organization/use-appearance-edits";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { pressSignIn } from "@/lib/auth/press-sign-in";
import { useAuthStore } from "@/stores/auth/auth-store";
import { toast } from "sonner";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

const TASK = "task-1";

const VIEW: OrganizationView = {
  catalog: [],
  groups: { version: "0", groups: [], memberships: [] },
  appearances: [{ taskId: TASK, version: "0", color: null, icon: null }],
  taskLabels: {},
  ready: true,
  authenticationRequired: false,
  pending: [],
  failures: [],
};

let signIn: RealSignInBinding | null = null;

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

/**
 * One edit out and held, then a color and an icon queued behind it, all made
 * under user-a. The scope stays fixed, so only the queue's own owner check
 * decides what happens to the queued command.
 */
async function queueBehindAHeldEdit() {
  const real = await createRealSignInBinding();
  signIn = real;
  const first = Promise.withResolvers<string>();
  const send = vi.fn<(action: OrganizationAction) => Promise<string>>(() =>
    Promise.resolve("command-2"),
  );
  send.mockReturnValueOnce(first.promise);
  // A host client's request goes out as the signed-in account.
  const sender = {
    getRequestContextUserId: () =>
      useAuthStore.getState().contextMetadata?.userId ?? null,
  };
  const { result } = renderHook(() =>
    useAppearanceEdits({ scope: "scope-a", view: VIEW, send, sender }),
  );
  const press = (): WritePress => ({
    signIn: pressSignIn(real.auth),
    notice: { shows: () => true, hold: () => undefined },
    legs: new PressLegs(),
  });
  const edit = (patch: {
    readonly color?: string;
    readonly icon?: string;
  }): Promise<void> =>
    result.current.edit(
      { kind: "appearance", taskId: TASK, ...patch },
      press(),
    );
  let queued: Promise<void> = Promise.resolve();
  act(() => {
    void edit({ icon: "A" });
    void edit({ color: "#112233" });
    queued = edit({ icon: "B" });
  });
  const release = (): void => first.resolve("command-1");
  return { real, send, result, queued, release };
}

describe("an appearance edit queued behind one that is out", () => {
  it("does not report an ended command already handled by its provider", async () => {
    const error = new SettingsSaveSignInEndedError(
      "organization.command",
      { shows: () => true, hold: () => undefined },
      null,
      null,
    );
    const send = vi
      .fn<(action: OrganizationAction) => Promise<string>>()
      .mockRejectedValue(error);
    const sender = { getRequestContextUserId: () => "user-a" };
    const { result } = renderHook(() =>
      useAppearanceEdits({ scope: "scope-a", view: VIEW, send, sender }),
    );
    const press: WritePress = {
      signIn: null,
      notice: { shows: () => true, hold: () => undefined },
      legs: new PressLegs(),
    };
    const failure = vi.spyOn(toast, "error");
    try {
      await act(async () => {
        await expect(
          result.current.edit(
            { kind: "appearance", taskId: TASK, icon: "A" },
            press,
          ),
        ).rejects.toBe(error);
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(failure).not.toHaveBeenCalled();
    } finally {
      failure.mockRestore();
    }
  });
  it("reports an immediate refusal on the original notice", async () => {
    const real = await createRealSignInBinding();
    signIn = real;
    const send = vi.fn<(action: OrganizationAction) => Promise<string>>();
    const sender = { getRequestContextUserId: () => "user-a" };
    const { result } = renderHook(() =>
      useAppearanceEdits({ scope: "scope-a", view: VIEW, send, sender }),
    );
    const press: WritePress = {
      signIn: pressSignIn(real.auth),
      notice: { shows: () => true, hold: () => undefined },
      legs: new PressLegs(),
    };
    await real.reenter();
    const failure = vi.spyOn(toast, "error");
    try {
      await act(async () => {
        await expect(
          result.current.edit(
            { kind: "appearance", taskId: TASK, icon: "A" },
            press,
          ),
        ).rejects.toThrow();
      });
      expect(send).not.toHaveBeenCalled();
      expect(failure).toHaveBeenCalledWith(
        "Couldn't save organization changes.",
      );
    } finally {
      failure.mockRestore();
    }
  });
  it("goes out, merged, once the account that queued it has signed back in", async () => {
    const { real, send, queued, release } = await queueBehindAHeldEdit();

    await real.reenter();
    await act(async () => {
      release();
      await queued;
    });

    expect(send.mock.calls).toEqual([
      [{ kind: "appearance", taskId: TASK, icon: "A" }],
      [{ kind: "appearance", taskId: TASK, color: "#112233", icon: "B" }],
    ]);
  });

  it("is never sent while another account is signed in, and stops being drawn", async () => {
    const { real, send, result, queued, release } =
      await queueBehindAHeldEdit();
    expect(result.current.view?.appearances[0]).toMatchObject({
      color: "#112233",
      icon: "B",
    });

    await real.switchTo("user-b");
    const refused = expect(queued).rejects.toThrow(
      "Organization account changed.",
    );
    await act(async () => {
      release();
      await refused;
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.view?.appearances[0]).toMatchObject({
      color: null,
      icon: "A",
    });
  });
});
