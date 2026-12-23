import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi, type Mock } from "vitest";
import { fetchResolveArtifactByPath } from "@/lib/host/resolve-artifact-by-path";
import type { ResolveArtifactByPathResponse } from "@traycer/protocol/host/epic/unary-schemas";

const HOST_ID = "host-1";
const EPIC_ID = "epic-1";
const FILE_PATH =
  "/Users/me/.traycer/epics/epic-1/artifacts/some-spec/index.md";

type ResolveRequest = (
  method: string,
  params: unknown,
) => Promise<ResolveArtifactByPathResponse>;

// Only `client.request` is exercised by fetchResolveArtifactByPath; the rest of
// HostClient is irrelevant here, so the double carries just that method (mirrors
// the `as never` test-double pattern used elsewhere in the suite).
function makeArgs(queryClient: QueryClient, request: Mock<ResolveRequest>) {
  return {
    queryClient,
    client: { request } as never,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    filePath: FILE_PATH,
  };
}

describe("fetchResolveArtifactByPath", () => {
  it("reports an artifact deleted between two clicks as gone on the second", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const request = vi.fn<ResolveRequest>();
    request
      .mockResolvedValueOnce({ artifact: { artifactId: "a1", kind: "spec" } })
      .mockResolvedValueOnce({ artifact: null });
    const args = makeArgs(queryClient, request);

    expect(await fetchResolveArtifactByPath(args)).toEqual({
      artifactId: "a1",
      kind: "spec",
    });
    expect(await fetchResolveArtifactByPath(args)).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("makes one request for two clicks at once", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const request = vi.fn<ResolveRequest>();
    request.mockResolvedValue({ artifact: { artifactId: "a1", kind: "spec" } });
    const args = makeArgs(queryClient, request);

    const answers = await Promise.all([
      fetchResolveArtifactByPath(args),
      fetchResolveArtifactByPath(args),
    ]);

    expect(answers).toEqual([
      { artifactId: "a1", kind: "spec" },
      { artifactId: "a1", kind: "spec" },
    ]);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
