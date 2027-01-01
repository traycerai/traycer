import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { useEpicCreateArtifact } from "@/hooks/epic/use-epic-node-mutations";
import {
  createKeyedLostAnswerHost,
  type KeyedLostAnswerHost,
} from "@/lib/host/test-support/keyed-lost-answer-host";

const toastMocks = vi.hoisted(() => ({
  toast: vi.fn<(message: unknown, options: unknown) => string>(),
  error: vi.fn<(message: unknown) => string>(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(toastMocks.toast, { error: toastMocks.error }),
}));

/**
 * A new artifact is created through the real hook, a real `HostClient` and the
 * real retrying messenger, to a host that records each request and answers a
 * repeated key with the first answer. The host mints the artifact's id, so a
 * create applied twice makes two artifacts.
 */
let queryClient: QueryClient;
let host: KeyedLostAnswerHost | null;
let artifactIds: string[];

beforeEach(() => {
  artifactIds = [];
  host = null;
  toastMocks.toast.mockReset();
  toastMocks.error.mockReset();
  queryClient = createAppQueryClient();
});

afterEach(() => {
  cleanup();
  host?.dispose();
  queryClient.clear();
});

describe("a new artifact is created once", () => {
  it("a createArtifact whose answer was lost is re-sent with the same key; one artifact", async () => {
    const opened = createKeyedLostAnswerHost("local", (keyed) => ({
      "epic.createArtifact": keyed(
        "epic.createArtifact",
        (): { artifactId: string; committedSeq: null } => {
          const artifactId = `artifact-${String(artifactIds.length + 1)}`;
          artifactIds.push(artifactId);
          return { artifactId, committedSeq: null };
        },
      ),
    }));
    host = opened;
    opened.fates.push("dropped-keyed");
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        <EpicSessionHostClientContext.Provider value={opened.requester}>
          {props.children}
        </EpicSessionHostClientContext.Provider>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useEpicCreateArtifact(), { wrapper });

    const response = await act(() =>
      result.current.mutateAsync({
        epicId: "epic-1",
        parentId: null,
        artifactType: "spec",
        title: "New spec",
      }),
    );

    expect(response).toEqual({ artifactId: "artifact-1", committedSeq: null });
    expect(opened.arrivals.map((arrival) => arrival.method)).toEqual([
      "epic.createArtifact",
      "epic.createArtifact",
    ]);
    const [first, second] = opened.arrivals.map((arrival) => arrival.key);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(artifactIds).toHaveLength(1);
    expect(toastMocks.toast).not.toHaveBeenCalled();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });
});
