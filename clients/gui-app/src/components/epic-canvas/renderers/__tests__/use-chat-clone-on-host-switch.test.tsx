import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { createAppQueryClient } from "@/lib/query-client";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import type { CloneChatOnHostSwitchArgs } from "@/lib/commands/actions/clone-chat-on-host-switch";
import { useChatCloneOnHostSwitch } from "../use-chat-clone-on-host-switch";

const cloneOnHostSwitchMock =
  vi.fn<(args: CloneChatOnHostSwitchArgs) => () => undefined>();

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({
    directory: {
      onChange: () => ({ dispose() {} }),
      getLocalHostId: () => null,
    },
    hostClient: { request: vi.fn() },
  }),
}));

vi.mock("@/hooks/epic/use-chat-target-attachment", () => ({
  useChatTargetAttachment: () => cloneTargetState.attachTarget,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => cloneTargetState.hostId,
  useDerivedEffectiveHostId: () => cloneTargetState.hostId,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => cloneTargetState.client,
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));

vi.mock("@/lib/commands/actions/clone-chat-on-host-switch", () => ({
  cloneChatOnHostSwitch: (args: CloneChatOnHostSwitchArgs) =>
    cloneOnHostSwitchMock(args),
}));

const cloneTargetState = {
  hostId: "host-B" as string | null,
  client: {} as object | null,
  attachTarget: null as (() => Promise<boolean>) | null,
};

const ARGS = {
  epicId: "epic-1",
  tabId: "tab-1",
  chatId: "chat-1",
  sourceHostId: "host-A",
  sourceTitle: "",
  sourceOwnerUserId: "user-1",
};

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

let queryClient = createAppQueryClient();
let webLocks: FakeWebLocks;

beforeEach(() => {
  queryClient = createAppQueryClient();
  webLocks = installFakeWebLocks();
  cloneTargetState.hostId = "host-B";
  cloneTargetState.client = {};
  cloneTargetState.attachTarget = null;
  cloneOnHostSwitchMock.mockClear();
  cloneOnHostSwitchMock.mockReturnValue(() => undefined);
  vi.mocked(toast).mockClear();
});

afterEach(() => {
  cleanup();
  webLocks.releaseAll();
  webLocks.restore();
});

/**
 * S6 - the refusal at `use-chat-clone-on-host-switch.ts:73-81`: when the
 * connected computer the Clone button would target IS the agent's own bound host,
 * there is nowhere to clone to. Before this refusal existed, clicking Clone
 * in that state silently did nothing - which reads as a broken button, not a
 * deliberate no-op. Already closed; this is a PIN, not a fix, and the assert
 * is on the refusal TOAST's presence, not merely on "no clone happened" -
 * that weaker assertion is also true when the button is unwired entirely, so
 * it would not tell the two states apart.
 */
describe("useChatCloneOnHostSwitch - S6 same-host refusal", () => {
  it("toasts a refusal and never starts a clone when the connected computer equals the agent's own bound host", () => {
    cloneTargetState.hostId = "host-A"; // same as ARGS.sourceHostId
    const { result } = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });

    act(() => {
      result.current.clone();
    });

    expect(toast).toHaveBeenCalledWith(
      "This agent already runs on the connected computer.",
    );
    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(result.current.cloning).toBe(false);
    expect(webLocks.heldNames()).toEqual([]);
  });

  it("starts a clone when the connected computer differs from the agent's bound host - the refusal is scoped, not a general block", async () => {
    const started = Promise.withResolvers<void>();
    cloneOnHostSwitchMock.mockImplementationOnce(() => {
      started.resolve();
      return () => undefined;
    });
    cloneTargetState.hostId = "host-B"; // differs from ARGS.sourceHostId
    const { result } = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });

    act(() => {
      result.current.clone();
    });

    await act(() => started.promise);
    expect(cloneOnHostSwitchMock).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalledWith(
      "This agent already runs on the connected computer.",
    );
    expect(result.current.cloning).toBe(true);
  });

  it("keeps the chat on its source when attaching it to the target team is refused", async () => {
    const attachment = Promise.withResolvers<boolean>();
    const started = Promise.withResolvers<void>();
    cloneTargetState.attachTarget = vi.fn(() => {
      started.resolve();
      return attachment.promise;
    });
    const { result } = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });

    act(() => {
      result.current.clone();
    });
    await act(() => started.promise);
    expect(cloneTargetState.attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(result.current.cloning).toBe(true);

    attachment.resolve(false);
    await act(() => attachment.promise);

    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(result.current.cloning).toBe(false);
    expect(webLocks.heldNames()).toEqual([]);
  });

  it("excludes concurrent same-source, same-target clone clicks across windows until attachment and clone completion", async () => {
    const attachmentStarted = Promise.withResolvers<void>();
    const attachment = Promise.withResolvers<boolean>();
    const attachTarget = vi.fn(() => {
      attachmentStarted.resolve();
      return attachment.promise;
    });
    cloneTargetState.attachTarget = attachTarget;

    const firstCloneStarted =
      Promise.withResolvers<CloneChatOnHostSwitchArgs>();
    cloneOnHostSwitchMock.mockImplementation((args) => {
      firstCloneStarted.resolve(args);
      return () => undefined;
    });

    const firstWindow = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });
    const secondWindow = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });
    const lockRequests = vi.spyOn(navigator.locks, "request");

    act(() => {
      firstWindow.result.current.clone();
      firstWindow.result.current.clone();
      secondWindow.result.current.clone();
    });
    await act(async () => {
      await attachmentStarted.promise;
    });

    expect(attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(webLocks.heldNames()).toHaveLength(1);

    const deniedAttachmentWindowRequests = lockRequests.mock.results
      .slice(1)
      .flatMap((request) =>
        request.type === "return" ? [Promise.resolve(request.value)] : [],
      );
    await act(async () => {
      await Promise.all(deniedAttachmentWindowRequests);
    });
    expect(attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();

    attachment.resolve(true);
    let firstCloneArgs: CloneChatOnHostSwitchArgs | undefined;
    await act(async () => {
      firstCloneArgs = await firstCloneStarted.promise;
    });
    expect(cloneOnHostSwitchMock).toHaveBeenCalledTimes(1);
    expect(webLocks.heldNames()).toHaveLength(1);
    for (const [, options] of lockRequests.mock.calls) {
      expect(options).toEqual(expect.objectContaining({ ifAvailable: true }));
    }

    const heldName = webLocks.heldNames()[0];
    let releaseObserverStarted = false;
    const releaseObserver = navigator.locks.request(
      heldName,
      { mode: "exclusive" },
      () => {
        releaseObserverStarted = true;
      },
    );

    const requestsBeforeCloneCompletion = lockRequests.mock.results.length;
    act(() => {
      firstWindow.result.current.clone();
      secondWindow.result.current.clone();
    });
    const deniedCloneWindowRequests = lockRequests.mock.results
      .slice(requestsBeforeCloneCompletion)
      .flatMap((request) =>
        request.type === "return" ? [Promise.resolve(request.value)] : [],
      );
    await act(async () => {
      await Promise.all(deniedCloneWindowRequests);
    });

    expect(releaseObserverStarted).toBe(false);
    expect(attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).toHaveBeenCalledTimes(1);
    expect(webLocks.heldNames()).toEqual([heldName]);

    const completedCloneArgs = firstCloneArgs;
    if (completedCloneArgs === undefined)
      throw new Error("clone completion callback was not captured");
    await act(async () => {
      completedCloneArgs.onCloneCreated();
      await releaseObserver;
    });

    expect(releaseObserverStarted).toBe(true);
    expect(webLocks.heldNames()).toEqual([]);
  });

  it("excludes concurrent hooks on one page without Web Locks until attachment and clone completion", async () => {
    webLocks.remove();
    expect(navigator.locks).toBeUndefined();

    const attachmentStarted = Promise.withResolvers<void>();
    const attachment = Promise.withResolvers<boolean>();
    const attachTarget = vi.fn(() => {
      attachmentStarted.resolve();
      return attachment.promise;
    });
    cloneTargetState.attachTarget = attachTarget;

    const cloneStarted = Promise.withResolvers<CloneChatOnHostSwitchArgs>();
    cloneOnHostSwitchMock.mockImplementation((args) => {
      cloneStarted.resolve(args);
      return () => undefined;
    });

    const firstHook = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });
    const secondHook = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });

    act(() => {
      firstHook.result.current.clone();
      firstHook.result.current.clone();
      secondHook.result.current.clone();
    });
    await act(async () => {
      await attachmentStarted.promise;
    });

    expect(attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(firstHook.result.current.cloning).toBe(true);

    attachment.resolve(true);
    let firstCloneArgs: CloneChatOnHostSwitchArgs | undefined;
    await act(async () => {
      firstCloneArgs = await cloneStarted.promise;
    });
    expect(attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).toHaveBeenCalledTimes(1);

    act(() => {
      firstHook.result.current.clone();
      secondHook.result.current.clone();
    });
    expect(attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).toHaveBeenCalledTimes(1);

    const completed = firstCloneArgs;
    if (completed === undefined)
      throw new Error("clone completion callback was not captured");
    act(() => {
      completed.onCloneCreated();
    });

    expect(firstHook.result.current.cloning).toBe(false);
  });
});
