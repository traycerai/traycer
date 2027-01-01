import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

/** A fresh module graph over the same Local Storage: a restart, or a second window. */
async function openWindow() {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const { tellMoveOnce } =
    await import("@/stores/task-move/task-move-told-store");
  const signIn = (userId: string) =>
    useAuthStore.setState({ contextMetadata: { userId, username: userId } });
  signIn("user-me");
  return { signIn, tellMoveOnce };
}

async function windowTells(): Promise<number> {
  const { tellMoveOnce } = await openWindow();
  let told = 0;
  tellMoveOnce("user-me", "task-1", "move-1", () => {
    told += 1;
  });
  return told;
}

beforeEach(() => window.localStorage.clear());

it("tells a move once over two windows or a restart", async () => {
  expect([await windowTells(), await windowTells()]).toEqual([1, 0]);
});

it("tells and marks nothing when its lock is granted after an account switch", async () => {
  const waiting: Array<() => void> = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, run: () => void) => {
        waiting.push(run);
        return Promise.resolve();
      },
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, "locks");
  });
  const { signIn, tellMoveOnce } = await openWindow();
  const tell = vi.fn();

  tellMoveOnce("user-me", "task-1", "move-1", tell);
  signIn("user-other");
  expect(waiting).toHaveLength(1);
  waiting.shift()?.();
  expect(tell).not.toHaveBeenCalled();

  // Nothing was marked either, so its own person still hears of it.
  signIn("user-me");
  tellMoveOnce("user-me", "task-1", "move-1", tell);
  waiting.shift()?.();
  expect(tell).toHaveBeenCalledOnce();
});
