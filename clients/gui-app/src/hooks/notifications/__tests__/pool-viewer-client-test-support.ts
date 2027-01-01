/**
 * Stands in for `@/hooks/host/use-pool-viewer-client`: a pool that answers
 * `requestTitles`, with a client only while the session is verified.
 */
import { vi } from "vitest";
import type {
  GetArtifactTitlesRequest,
  GetArtifactTitlesResponse,
} from "@traycer/protocol/host/epic/artifact-titles";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export const requestTitles =
  vi.fn<
    (
      method: string,
      params: GetArtifactTitlesRequest,
      signal: AbortSignal,
    ) => Promise<GetArtifactTitlesResponse>
  >();

const client = { requestWithSignal: requestTitles };

/** Every artifact asked about is answered with `title`. */
export function answerTitles(title: string | Promise<string>): void {
  requestTitles.mockImplementation(async (_method, { artifacts }) => {
    const answered = await title;
    return {
      titles: artifacts.map((artifact) => ({ ...artifact, title: answered })),
    };
  });
}

export function signInViewer(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "viewer-1",
      userName: "viewer-1",
      email: "viewer-1@example.com",
    },
    { userId: "viewer-1", username: "viewer-1" },
    [],
  );
}

export function usePoolViewerClient() {
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return { client: authorized ? client : null, viewer };
}
