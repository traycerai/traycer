import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  useChatSandboxStart,
  type ChatSandboxStart,
} from "@/hooks/sandboxes/use-chat-sandbox-start";
import type { SandboxWakeOutcome } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  ChatSandboxState,
  HeldChatMessage,
} from "@/lib/sandboxes/chat-sandbox-state";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";

/**
 * When a chat starts its sleeping sandbox with no message to hold. The real
 * hook over the real memory of asked sleeps; only the wake itself and the host
 * runtime above the hook are stood in.
 */

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  startSandboxWake: vi.fn<typeof startSandboxWake>(() => Promise.resolve(null)),
}));

const SLEEPING: SandboxSummary = sandboxSummaryFixture({
  id: "sbx-start",
  hostId: "host-start",
  state: "suspended",
  restingSince: 1_000,
  lastTransitionAt: 1_000,
});

interface Box {
  readonly sandbox: SandboxSummary;
  readonly held: HeldChatMessage;
}

let queryClient = new QueryClient();
const CHAT = { epicId: "epic-1", chatId: "chat-1" };

function stateOf(sandbox: SandboxSummary): ChatSandboxState {
  return sandbox.state === "suspended" || sandbox.state === "stopped"
    ? { kind: "resting", sandbox, configuration: { kind: "personal" } }
    : { kind: "none" };
}

function mountBox(
  chat: { readonly epicId: string; readonly chatId: string },
  sandbox: SandboxSummary,
) {
  const initialProps: Box = { sandbox, held: "none" };
  const view = renderHook(
    (box: Box) => useChatSandboxStart(chat, stateOf(box.sandbox), box.held),
    {
      initialProps,
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  return {
    ...view,
    show: (next: SandboxSummary) =>
      view.rerender({ sandbox: next, held: "none" }),
    hold: (held: HeldChatMessage) => view.rerender({ sandbox, held }),
    edit: () =>
      act(() => Promise.resolve().then(() => view.result.current.start("use"))),
    send: () =>
      act(() =>
        Promise.resolve().then(() => view.result.current.start("send")),
      ),
  };
}

function wakes(): number {
  return vi.mocked(startSandboxWake).mock.calls.length;
}

/** The sandbox on its way, then back in the sleep a failed start left. */
function failStart(box: {
  readonly show: (next: SandboxSummary) => void;
}): void {
  box.show({ ...SLEEPING, state: "resuming", lastTransitionAt: 2_000 });
  box.show({ ...SLEEPING, lastTransitionAt: 3_000 });
}

/** A Resume pressed and left unanswered; the returned call refuses it. */
async function pressResume(): Promise<() => Promise<void>> {
  let fail: () => void = () => {
    throw new Error("the resume never started");
  };
  const resume = queryClient.getMutationCache().build(queryClient, {
    mutationKey: sandboxMutationKeys.verb(SLEEPING.id),
    mutationFn: () =>
      new Promise<void>((_resolve, reject) => {
        fail = () => reject(new Error("provider_unavailable"));
      }),
    // Signed out, as the hook under test reads the account.
    onMutate: () => ({ userId: null }),
    retry: false,
  });
  let settled: Promise<void> = Promise.resolve();
  await act(async () => {
    settled = resume.execute("resume").catch(() => undefined);
    await Promise.resolve();
  });
  return () =>
    act(async () => {
      fail();
      await settled;
    });
}

/** Holds the next wake open; the returned call answers it. */
function holdNextWake(): () => Promise<void> {
  const wake = Promise.withResolvers<SandboxWakeOutcome | null>();
  vi.mocked(startSandboxWake).mockImplementationOnce(() => wake.promise);
  return () =>
    act(async () => {
      wake.resolve(null);
      await wake.promise;
    });
}

function pass(milliseconds: number): Promise<void> {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

beforeEach(() => {
  // A sign-in empties the memory of asked sleeps, which outlives a test.
  useAuthStore.setState({ status: "signing-in" });
  useAuthStore.setState(useAuthStore.getInitialState());
  queryClient = new QueryClient();
  vi.mocked(startSandboxWake).mockClear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("a chat's box starts its sandbox once in a sleep", () => {
  it("asks for the first edit only, in any tab of the chat, mounted then or later", async () => {
    const box = mountBox(CHAT, SLEEPING);

    await box.edit();
    await box.edit();
    const secondTab = mountBox(CHAT, SLEEPING);
    await secondTab.edit();
    box.unmount();
    secondTab.unmount();
    await mountBox(CHAT, SLEEPING).edit();

    expect(wakes()).toBe(1);
  });

  it("leaves a start that failed to Send", async () => {
    const box = mountBox(CHAT, SLEEPING);
    await box.edit();
    failStart(box);

    await box.edit();
    expect(wakes()).toBe(1);
    await box.send();
    expect(wakes()).toBe(2);
  });

  it.each([
    ["by when it came to rest", 4_000, 4_000],
    ["by its last change, with no time at rest", null, 4_000],
  ])(
    "asks again once it has run and fallen asleep again, told %s",
    async (_name, restingSince, lastTransitionAt) => {
      const first = {
        ...SLEEPING,
        restingSince: restingSince === null ? null : SLEEPING.restingSince,
      };
      const box = mountBox(CHAT, first);
      await box.edit();
      box.show({ ...first, state: "awake", restingSince: null });
      box.show({ ...first, restingSince, lastTransitionAt });

      await box.edit();

      expect(wakes()).toBe(2);
    },
  );

  it("keeps another chat on the same sandbox its own ask", async () => {
    await mountBox(CHAT, SLEEPING).edit();
    await mountBox({ ...CHAT, chatId: "chat-2" }, SLEEPING).edit();

    expect(wakes()).toBe(2);
  });

  it("asks nothing for an edit while the sandbox is out of credits", async () => {
    const box = mountBox(CHAT, { ...SLEEPING, frozen: true });

    await box.edit();

    expect(wakes()).toBe(0);
  });

  it("gives the wake no reason for an edit, and Send's for a Send", async () => {
    const box = mountBox(CHAT, SLEEPING);

    await box.edit();
    await box.send();

    expect(
      vi.mocked(startSandboxWake).mock.calls.map((call) => [call[2], call[3]]),
    ).toEqual([
      ["host-start", null],
      ["host-start", "send"],
    ]);
  });

  it("asks nothing after a held message's start failed", async () => {
    const box = mountBox(CHAT, SLEEPING);
    box.hold("starting");
    box.hold("waiting");

    await box.edit();

    expect(wakes()).toBe(0);
  });

  it("asks nothing after a Resume that failed", async () => {
    const box = mountBox(CHAT, SLEEPING);
    const fail = await pressResume();
    await vi.waitFor(() => expect(box.result.current.asked).toBe("recent"));
    await fail();

    await box.edit();

    expect(wakes()).toBe(0);
  });
});

describe("how long an asked start reads as recent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function expectsOverdueFrom15Seconds(box: {
    readonly result: { readonly current: ChatSandboxStart };
  }): Promise<void> {
    expect(box.result.current.asked).toBe("recent");
    await pass(14_900);
    expect(box.result.current.asked).toBe("recent");
    await pass(100);
    expect(box.result.current.asked).toBe("overdue");
  }

  it("calls an unanswered edit's start overdue after 15 s, until the wake settles", async () => {
    const settle = holdNextWake();
    const box = mountBox(CHAT, SLEEPING);
    await box.edit();

    await expectsOverdueFrom15Seconds(box);
    await pass(39 * 60_000);
    expect(box.result.current.asked).toBe("overdue");
    await settle();

    expect(box.result.current.asked).toBe(false);
  });

  it("calls a held message's start overdue after 15 s, until it stops starting", async () => {
    const box = mountBox(CHAT, SLEEPING);
    box.hold("starting");

    await expectsOverdueFrom15Seconds(box);
    await pass(39 * 60_000);
    expect(box.result.current.asked).toBe("overdue");
    box.hold("waiting");

    expect(box.result.current.asked).toBe(false);
  });

  it("gives a held message that failed and is tried again its own 15 s", async () => {
    const box = mountBox(CHAT, SLEEPING);
    box.hold("starting");
    await pass(15_000);
    expect(box.result.current.asked).toBe("overdue");
    box.hold("waiting");

    box.hold("starting");

    await expectsOverdueFrom15Seconds(box);
  });

  it("is recent again for a Resume over an overdue start, and overdue as soon as it is refused", async () => {
    holdNextWake();
    const box = mountBox(CHAT, SLEEPING);
    await box.edit();
    await pass(15_000);
    expect(box.result.current.asked).toBe("overdue");

    const fail = await pressResume();
    await pass(0);
    expect(box.result.current.asked).toBe("recent");
    await fail();
    await pass(0);

    expect(box.result.current.asked).toBe("overdue");
  });

  it("gives a second start its own 15 s", async () => {
    const settle = holdNextWake();
    const box = mountBox(CHAT, SLEEPING);
    await box.edit();
    await pass(15_000);
    await settle();
    expect(box.result.current.asked).toBe(false);

    holdNextWake();
    await box.send();

    await expectsOverdueFrom15Seconds(box);
  });
});
