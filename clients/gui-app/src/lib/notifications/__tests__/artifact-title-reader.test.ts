import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  GET_ARTIFACT_TITLES_MAX,
  type ArtifactRef,
  type GetArtifactTitlesResponse,
} from "@traycer/protocol/host/epic/artifact-titles";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  batchArtifactTitleReads,
  createArtifactTitleReader,
  type ReadArtifactTitle,
} from "@/lib/notifications/artifact-title-reader";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

const VIEWER = {
  userId: "viewer-1",
  userName: "Viewer",
  email: "viewer@example.com",
};
const VIEWER_CONTEXT = { userId: "viewer-1", username: "Viewer" };

function titleOf({ epicId, artifactId }: ArtifactRef): string {
  return `${epicId}/${artifactId}`;
}

/** Answers every artifact asked, in the reverse of the order asked. */
function answerInReverse(
  artifacts: readonly ArtifactRef[],
): Promise<GetArtifactTitlesResponse> {
  return Promise.resolve({
    titles: artifacts
      .map((artifact) => ({ ...artifact, title: titleOf(artifact) }))
      .reverse(),
  });
}

/** Lets the batching window close and reports how each read ended. */
async function settle(
  reads: readonly Promise<string | null>[],
): Promise<PromiseSettledResult<string | null>[]> {
  const settled = Promise.allSettled(reads);
  await vi.advanceTimersByTimeAsync(100);
  return settled;
}

const resolved = (value: string | null) => ({ status: "fulfilled", value });
const refused: unknown = expect.objectContaining({ status: "rejected" });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("batchArtifactTitleReads", () => {
  it("makes one call for reads made together and gives each its own title", async () => {
    const requestTitles = vi.fn(answerInReverse);
    const read = batchArtifactTitleReads(requestTitles);
    const artifacts = [
      { epicId: "epic-1", artifactId: "shared-id" },
      { epicId: "epic-2", artifactId: "shared-id" },
      { epicId: "epic-1", artifactId: "other-id" },
    ];

    const results = await settle(artifacts.map(read));

    expect(requestTitles.mock.calls).toEqual([[artifacts]]);
    expect(results).toEqual(
      artifacts.map((artifact) => resolved(titleOf(artifact))),
    );
  });

  it("splits more reads than one call may name", async () => {
    const requestTitles = vi.fn(answerInReverse);
    const read = batchArtifactTitleReads(requestTitles);
    const artifacts = Array.from(
      { length: GET_ARTIFACT_TITLES_MAX + 1 },
      (_, index) => ({ epicId: "epic-1", artifactId: `artifact-${index}` }),
    );

    const results = await settle(artifacts.map(read));

    expect(requestTitles.mock.calls.map(([asked]) => asked.length)).toEqual([
      GET_ARTIFACT_TITLES_MAX,
      1,
    ]);
    expect(results).toEqual(
      artifacts.map((artifact) => resolved(titleOf(artifact))),
    );
  });

  it("resolves no title to null and rejects an artifact the answer left out", async () => {
    const untitled = { epicId: "epic-1", artifactId: "untitled" };
    const unread = { epicId: "epic-1", artifactId: "unread" };
    const read = batchArtifactTitleReads(() =>
      Promise.resolve({ titles: [{ ...untitled, title: null }] }),
    );

    const results = await settle([read(untitled), read(unread)]);

    expect(results).toEqual([resolved(null), refused]);
  });

  it("rejects every read of a failed call and asks again at the next read", async () => {
    const requestTitles = vi
      .fn(answerInReverse)
      .mockRejectedValueOnce(new Error("no connection"));
    const read = batchArtifactTitleReads(requestTitles);
    const first = { epicId: "epic-1", artifactId: "first" };
    const second = { epicId: "epic-1", artifactId: "second" };

    const failed = await settle([read(first), read(second)]);
    const again = await settle([read(first)]);

    expect(failed).toEqual([refused, refused]);
    expect(again).toEqual([resolved(titleOf(first))]);
    expect(requestTitles).toHaveBeenCalledTimes(2);
  });
});

describe("createArtifactTitleReader", () => {
  const artifact = { epicId: "epic-1", artifactId: "artifact-1" };

  /** A reader for the signed-in viewer that has already read once. */
  async function readerThatHasRead(): Promise<{
    readonly read: ReadArtifactTitle;
    readonly messenger: MockHostMessenger<HostRpcRegistry>;
  }> {
    useAuthStore.getState().setSignedIn(VIEWER, VIEWER_CONTEXT, []);
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "titles-1",
      handlers: {
        "epic.getArtifactTitles": ({ artifacts }) => answerInReverse(artifacts),
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(createAppQueryClient()),
      messenger,
      findHostById: () => mockLocalHostEntry,
    });
    client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    const read = createArtifactTitleReader(
      client.createRequesterForHostId(mockLocalHostEntry.hostId),
      VIEWER.userId,
    );
    expect(await settle([read(artifact)])).toEqual([
      resolved(titleOf(artifact)),
    ]);
    return { read, messenger };
  }

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  it("sends nothing once another account signs in during the wait", async () => {
    const { read, messenger } = await readerThatHasRead();

    const waiting = read(artifact);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer-2", userName: "Other", email: "o@example.com" },
        { userId: "viewer-2", username: "Other" },
        [],
      );

    expect(await settle([waiting])).toEqual([refused]);
    expect(messenger.calls).toHaveLength(1);
  });

  it("sends nothing once the session loses its cloud verdict during the wait", async () => {
    const { read, messenger } = await readerThatHasRead();

    const waiting = read(artifact);
    useAuthStore.getState().setUnverifiedSession(VIEWER, VIEWER_CONTEXT);

    expect(await settle([waiting])).toEqual([refused]);
    expect(messenger.calls).toHaveLength(1);
  });
});
