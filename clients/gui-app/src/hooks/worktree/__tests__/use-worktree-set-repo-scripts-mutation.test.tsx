import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { WorktreeSetRepoScriptsResponse } from "@traycer/protocol/host/worktree-schemas";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys";
import { useWorktreeSetRepoScriptsFor } from "@/hooks/worktree/use-worktree-set-repo-scripts-mutation";

const script = { default: "", macos: null, windows: null, linux: null };
const request = {
  epicId: "",
  workspacePath: "/repo/trees/one",
  setup: script,
  teardown: script,
};
const checks = {
  method: "worktree.getRepoScripts",
  version: { major: 1, minor: 0 },
};
const READS = [
  "worktree.listByWorkspacePaths",
  "worktree.listAllForHost",
  "worktree.getRepoScripts",
] as const;
const FAILED = "Couldn't save the scripts.";

function renderSave(answer: WorktreeSetRepoScriptsResponse) {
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
  const keys = READS.map((method) => [
    ...hostQueryKeys.methodScope(mockLocalHostEntry.hostId, method),
    "read",
  ]);
  for (const key of keys) queryClient.setQueryData(key, {});
  const stale = () =>
    keys.map((key) => queryClient.getQueryState(key)?.isInvalidated);
  const { result } = renderHook(() => useWorktreeSetRepoScriptsFor(client), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  });
  return { messenger, stale, save: result.current.mutateAsync };
}

describe("useWorktreeSetRepoScriptsFor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [{ openedWith: { setup: script, teardown: script } }, checks],
    [{ openedWith: null }, checks],
    [{}, null],
  ])(
    "a save with %o asks the host for the checks it needs",
    async (opened, required) => {
      const { messenger, save } = renderSave({ updated: true });
      await save({ ...request, ...opened });
      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]?.params).toEqual({ ...request, ...opened });
      expect(messenger.calls[0]?.requiredHostMethodVersion).toEqual(required);
    },
  );

  it.each<[WorktreeSetRepoScriptsResponse, string[][]]>([
    [{ updated: true }, []],
    [
      { updated: false, reason: "changed" },
      [
        [
          "The scripts changed since you opened this window. Copy your text, then close and open it again.",
        ],
      ],
    ],
    [{ updated: false }, [[FAILED]]],
  ])(
    "after the answer %o says so and reads the scripts again",
    async (answer, messages) => {
      const shown = vi.spyOn(toast, "error");
      const { save, stale } = renderSave(answer);
      expect(stale()).toEqual([false, false, false]);
      await save({ ...request, openedWith: null });
      expect(shown.mock.calls).toEqual(messages);
      expect(stale()).toEqual([true, true, true]);
    },
  );

  it("says that a host which is too old couldn't save", async () => {
    const shown = vi.spyOn(toast, "error");
    const { messenger, save } = renderSave({ updated: true });
    vi.spyOn(messenger, "request").mockRejectedValue(
      new HostMethodVersionUnsatisfiedError({
        requirement: checks,
        negotiated: undefined,
        requestId: "req-save",
        method: "worktree.setRepoScripts",
        hostId: mockLocalHostEntry.hostId,
      }),
    );
    await expect(save({ ...request, openedWith: null })).rejects.toThrow(
      HostMethodVersionUnsatisfiedError,
    );
    expect(shown.mock.calls.map((call) => call[0])).toEqual([FAILED]);
  });
});
