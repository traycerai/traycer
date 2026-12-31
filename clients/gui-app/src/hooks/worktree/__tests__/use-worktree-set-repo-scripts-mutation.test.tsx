import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostMethodVersionUnsatisfiedError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  SCRIPTS_CHANGED,
  useWorktreeSetRepoScriptsFor,
} from "@/hooks/worktree/use-worktree-set-repo-scripts-mutation";

const script = { default: "", macos: null, windows: null, linux: null };
const request = {
  epicId: "",
  workspacePath: "/repo/trees/one",
  setup: script,
  teardown: script,
  requireWorktreeRoot: true,
};
const requirement = {
  method: "worktree.setRepoScripts",
  version: { major: 1, minor: 1 },
};

function renderSave(
  answer: ResponseOfMethod<HostRpcRegistry, "worktree.setRepoScripts">,
) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-save",
    handlers: { "worktree.setRepoScripts": () => answer },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: () => mockLocalHostEntry,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: "user-1", username: "user-1", providerHandle: null },
      origin: "renderer",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const { result } = renderHook(() => useWorktreeSetRepoScriptsFor(client), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  });
  const invalidated = vi.spyOn(queryClient, "invalidateQueries");
  return { messenger, invalidated, save: result.current.mutateAsync };
}

describe("useWorktreeSetRepoScriptsFor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [true, requirement],
    [false, null],
  ])(
    "with refuseOlderHost %s requires %o of the host",
    async (refuseOlderHost, required) => {
      const { messenger, save } = renderSave({ updated: true });
      await save({ ...request, refuseOlderHost });
      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]?.params).toEqual(request);
      expect(messenger.calls[0]?.requiredHostMethodVersion).toEqual(required);
    },
  );

  it.each([
    [{ updated: false, reason: "changed" as const }, SCRIPTS_CHANGED, 2],
    [{ updated: false }, "Couldn't save the scripts.", 0],
  ])("after the answer %j says why", async (answer, message, lists) => {
    const shown = vi.spyOn(toast, "error");
    const { invalidated, save } = renderSave(answer);
    await save({ ...request, refuseOlderHost: false });
    expect(shown.mock.calls).toEqual([[message]]);
    expect(invalidated).toHaveBeenCalledTimes(lists);
  });

  it("says that the computer needs an update when its host is too old", async () => {
    const shown = vi.spyOn(toast, "error");
    const { messenger, save } = renderSave({ updated: true });
    vi.spyOn(messenger, "request").mockRejectedValue(
      new HostMethodVersionUnsatisfiedError({
        requirement,
        negotiated: { major: 1, minor: 0 },
        requestId: "req-save",
        method: "worktree.setRepoScripts",
        hostId: mockLocalHostEntry.hostId,
      }),
    );
    await expect(save({ ...request, refuseOlderHost: true })).rejects.toThrow(
      HostMethodVersionUnsatisfiedError,
    );
    expect(shown.mock.calls).toEqual([
      [
        "Update Traycer on the computer with this worktree to save its scripts.",
      ],
    ]);
  });
});
