import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  claimSandboxStart,
  draftAwaitsSandbox,
  startingSandboxHostIds,
  subscribeSandboxStarts,
  useSandboxStartRunning,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
import { AuthService } from "@/lib/auth/auth-service";

const auth: SandboxStartAuth = new AuthService({
  runnerHost: createFakeRunnerHost({}),
});
const EPIC = "task-1";

interface Claim {
  readonly created: (hostId: string) => void;
  readonly release: () => void;
}

const released: Claim[] = [];

afterEach(() => {
  for (const claim of released.splice(0)) claim.release();
});

function press(
  surfaceKey: string,
  where: { readonly epicId: string | null; readonly draftId: string | null },
  current: boolean,
): Claim | null {
  const claim = claimSandboxStart(auth, {
    surfaceKey,
    ...where,
    isCurrent: () => current,
    releaseNamedHost: undefined,
  });
  if (claim !== null) released.push(claim);
  return claim;
}

describe("a start of a sandbox pressed for a draft", () => {
  it("is awaited by that draft alone, not by another draft, the dialog, or another task", () => {
    press("surface-tab-1", { epicId: EPIC, draftId: "tab-1" }, true);

    expect([
      draftAwaitsSandbox(auth, EPIC, "tab-1"),
      draftAwaitsSandbox(auth, EPIC, "tab-2"),
      draftAwaitsSandbox(auth, EPIC, null),
      draftAwaitsSandbox(auth, "task-2", "tab-1"),
    ]).toEqual([true, false, false, false]);
  });

  it("takes no press from a surface that has moved on", () => {
    expect(
      press("surface-a", { epicId: null, draftId: null }, false),
    ).toBeNull();
  });

  it("is not blocked by an earlier press of its surface that has moved on", () => {
    let current = true;
    const earlier = claimSandboxStart(auth, {
      surfaceKey: "surface-a",
      epicId: null,
      draftId: null,
      isCurrent: () => current,
      releaseNamedHost: undefined,
    });
    if (earlier !== null) released.push(earlier);
    current = false;

    expect(
      press("surface-a", { epicId: null, draftId: null }, true),
    ).not.toBeNull();
  });

  it("is awaited by every draft of the task and its dialog when pressed in a chat or the dialog", () => {
    press("surface-chat", { epicId: EPIC, draftId: null }, true);

    expect([
      draftAwaitsSandbox(auth, EPIC, "tab-1"),
      draftAwaitsSandbox(auth, EPIC, "tab-2"),
      draftAwaitsSandbox(auth, EPIC, null),
      draftAwaitsSandbox(auth, "task-2", null),
    ]).toEqual([true, true, true, false]);
  });

  it("is awaited by no one once its window's sign-in has moved on, or it is released", () => {
    press("surface-gone", { epicId: EPIC, draftId: null }, false);
    const live = press(
      "surface-live",
      { epicId: "task-2", draftId: null },
      true,
    );

    expect(draftAwaitsSandbox(auth, EPIC, null)).toBe(false);
    expect(draftAwaitsSandbox(auth, "task-2", null)).toBe(true);
    live?.release();
    expect(draftAwaitsSandbox(auth, "task-2", null)).toBe(false);
  });
});

describe("claiming a start", () => {
  it("gives the task one start at a time, and the same button none while its own runs", () => {
    const first = press("surface-a", { epicId: EPIC, draftId: null }, true);
    const sameTask = press(
      "surface-b",
      { epicId: EPIC, draftId: "tab-1" },
      true,
    );
    const otherTask = press(
      "surface-c",
      { epicId: "task-2", draftId: null },
      true,
    );
    first?.release();
    const afterRelease = press(
      "surface-b",
      { epicId: EPIC, draftId: "tab-1" },
      true,
    );

    expect(first).not.toBeNull();
    expect(sameTask).toBeNull();
    expect(otherTask).not.toBeNull();
    expect(afterRelease).not.toBeNull();
  });

  it("starts nothing when the named host cannot be let go", () => {
    const claim = claimSandboxStart(auth, {
      surfaceKey: "surface-named",
      epicId: EPIC,
      draftId: "tab-1",
      isCurrent: () => true,
      releaseNamedHost: () => false,
    });

    expect(claim).toBeNull();
    expect(draftAwaitsSandbox(auth, EPIC, "tab-1")).toBe(false);
  });

  it("lists the sandbox a start created while it is being set up, and not after", () => {
    const claim = press("surface-a", { epicId: EPIC, draftId: null }, true);
    const before = startingSandboxHostIds(auth);

    claim?.created("sandbox-host-1");
    const during = startingSandboxHostIds(auth);
    claim?.release();

    expect(before).toEqual([]);
    expect(during).toEqual(["sandbox-host-1"]);
    expect(startingSandboxHostIds(auth)).toEqual([]);
  });

  it("lets a release by an earlier press leave a later one's slot alone", () => {
    const earlier = press("surface-a", { epicId: EPIC, draftId: null }, true);
    earlier?.release();
    const later = press("surface-a", { epicId: EPIC, draftId: null }, true);

    earlier?.release();

    expect(later).not.toBeNull();
    expect(draftAwaitsSandbox(auth, EPIC, null)).toBe(true);
  });

  it("tells those who listen on a claim, a created sandbox and a release", () => {
    const heard = vi.fn();
    const unsubscribe = subscribeSandboxStarts(heard);

    const claim = press("surface-a", { epicId: EPIC, draftId: null }, true);
    claim?.created("sandbox-host-1");
    claim?.release();
    unsubscribe();
    press("surface-b", { epicId: EPIC, draftId: null }, true);

    expect(heard).toHaveBeenCalledTimes(3);
  });
});

describe("a button's wait for a start", () => {
  it("shows another button of the task waiting, and not a button of another task", () => {
    press("surface-a", { epicId: EPIC, draftId: null }, true);

    const sameTask = renderHook(() =>
      useSandboxStartRunning(auth, "surface-b", EPIC),
    );
    const otherTask = renderHook(() =>
      useSandboxStartRunning(auth, "surface-c", "task-2"),
    );

    expect(sameTask.result.current).toBe(true);
    expect(otherTask.result.current).toBe(false);
  });
});
