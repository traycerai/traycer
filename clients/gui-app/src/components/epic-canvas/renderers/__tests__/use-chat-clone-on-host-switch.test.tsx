import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { createAppQueryClient } from "@/lib/query-client";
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

beforeEach(() => {
  queryClient = createAppQueryClient();
  cloneTargetState.hostId = "host-B";
  cloneTargetState.client = {};
  cloneTargetState.attachTarget = null;
  cloneOnHostSwitchMock.mockClear();
  cloneOnHostSwitchMock.mockReturnValue(() => undefined);
  vi.mocked(toast).mockClear();
});

afterEach(cleanup);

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
  });

  it("starts a clone when the connected computer differs from the agent's bound host - the refusal is scoped, not a general block", () => {
    cloneTargetState.hostId = "host-B"; // differs from ARGS.sourceHostId
    const { result } = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });

    act(() => {
      result.current.clone();
    });

    expect(cloneOnHostSwitchMock).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalledWith(
      "This agent already runs on the connected computer.",
    );
    expect(result.current.cloning).toBe(true);
  });

  it("keeps the chat on its source when attaching it to the target team is refused", async () => {
    const attachment = Promise.withResolvers<boolean>();
    cloneTargetState.attachTarget = vi.fn(() => attachment.promise);
    const { result } = renderHook(() => useChatCloneOnHostSwitch(ARGS), {
      wrapper: Wrapper,
    });

    act(() => {
      result.current.clone();
    });
    expect(cloneTargetState.attachTarget).toHaveBeenCalledTimes(1);
    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(result.current.cloning).toBe(true);

    attachment.resolve(false);
    await act(() => attachment.promise);

    expect(cloneOnHostSwitchMock).not.toHaveBeenCalled();
    expect(result.current.cloning).toBe(false);
  });
});
