import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useChatSandboxStart } from "@/hooks/sandboxes/use-chat-sandbox-start";
import { sandboxMutationKeys } from "@/lib/query-keys";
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
let chats = 0;

/** A chat no other case has asked for: the memory of asks outlives a test. */
function nextChat(): { readonly epicId: string; readonly chatId: string } {
  chats += 1;
  return { epicId: "epic-1", chatId: `chat-${chats}` };
}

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

beforeEach(() => {
  queryClient = new QueryClient();
  vi.mocked(startSandboxWake).mockClear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("a chat's box starts its sandbox once in a sleep", () => {
  it("asks for the first edit only, in any tab of the chat, mounted then or later", async () => {
    const chat = nextChat();
    const box = mountBox(chat, SLEEPING);

    await box.edit();
    await box.edit();
    const secondTab = mountBox(chat, SLEEPING);
    await secondTab.edit();
    box.unmount();
    secondTab.unmount();
    await mountBox(chat, SLEEPING).edit();

    expect(wakes()).toBe(1);
  });

  it("leaves a start that failed to Send", async () => {
    const box = mountBox(nextChat(), SLEEPING);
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
      const box = mountBox(nextChat(), first);
      await box.edit();
      box.show({ ...first, state: "awake", restingSince: null });
      box.show({ ...first, restingSince, lastTransitionAt });

      await box.edit();

      expect(wakes()).toBe(2);
    },
  );

  it("keeps another chat on the same sandbox its own ask", async () => {
    await mountBox(nextChat(), SLEEPING).edit();
    await mountBox(nextChat(), SLEEPING).edit();

    expect(wakes()).toBe(2);
  });

  it("asks nothing for an edit while the sandbox is out of credits", async () => {
    const box = mountBox(nextChat(), { ...SLEEPING, frozen: true });

    await box.edit();

    expect(wakes()).toBe(0);
  });

  it("gives the wake no reason for an edit, and Send's for a Send", async () => {
    const box = mountBox(nextChat(), SLEEPING);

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
    const box = mountBox(nextChat(), SLEEPING);
    box.hold("starting");
    box.hold("waiting");

    await box.edit();

    expect(wakes()).toBe(0);
  });

  it("asks nothing after a Resume that failed", async () => {
    const box = mountBox(nextChat(), SLEEPING);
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
    await vi.waitFor(() => expect(box.result.current.asked).toBe(true));
    await act(async () => {
      fail();
      await settled;
    });

    await box.edit();

    expect(wakes()).toBe(0);
  });
});
