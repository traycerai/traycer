import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { projectedArtifactFileForLinkPath } from "@/lib/artifacts/projected-artifact-file";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const READ = "epic.readArtifactObject";
const EPIC_ID = "4f14b1e2-9c3a-4b7d-8e21-7a2c5d6f9b10";
const SHA = "c".repeat(64);
const CONTENT = "sheet-bytes";
const SHEET_PATH = `/home/someone/.traycer/epics/${EPIC_ID}/artifacts/sprite-sheets/Space Crew.avatars-4x4.png`;

function artifact(
  id: string,
  fields: Partial<ArtifactProjection>,
): ArtifactProjection {
  return {
    id,
    kind: "file",
    title: id,
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt: 1,
    status: null,
    createdManually: false,
    ...fields,
  };
}

function sliceOf(artifacts: readonly ArtifactProjection[]): ArtifactsSlice {
  return {
    byId: Object.fromEntries(artifacts.map((entry) => [entry.id, entry])),
    allIds: artifacts.map((entry) => entry.id),
  };
}

const TASK = sliceOf([
  artifact("sheet", {
    layout: "file",
    relativePath: "sprite-sheets/Space Crew.avatars-4x4.png",
    folderName: "Space Crew.avatars-4x4",
    object: {
      sha256: SHA,
      byteLength: CONTENT.length,
      mediaType: "image/png",
      status: "published",
    },
  }),
  artifact("notes", { kind: "spec", folderName: "notes" }),
]);

/** A computer that serves `CONTENT` as the object `SHA`. */
function computer(): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly asked: RequestOfMethod<HostRpcRegistry, typeof READ>[];
} {
  const asked: RequestOfMethod<HostRpcRegistry, typeof READ>[] = [];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "artifact-file",
      handlers: {
        [READ]: (request) => {
          asked.push(request);
          return Promise.resolve({
            kind: "bytes",
            bytesBase64: btoa(CONTENT),
            offset: 0,
            totalBytes: CONTENT.length,
            mediaType: "image/png",
          });
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return { client: spine.createRequester(mockRemoteHostEntry), asked };
}

describe("the file a task shows at an artifact path", () => {
  it("is read whole, by its object, from the computer asked", async () => {
    const { client, asked } = computer();

    const file = projectedArtifactFileForLinkPath({
      artifacts: TASK,
      epicId: EPIC_ID,
      linkPath: SHEET_PATH,
      client,
    });

    expect(file?.byteLength).toBe(CONTENT.length);
    const blob = await file?.read(new AbortController().signal);
    expect(await blob?.text()).toBe(CONTENT);
    expect(blob?.type).toBe("image/png");
    expect(asked).toEqual([
      {
        epicId: EPIC_ID,
        sha256: SHA,
        want: { kind: "range", offset: 0, length: CONTENT.length },
      },
    ]);
  });

  it("is none for a path the task shows no file at", () => {
    const { client } = computer();
    const at = (linkPath: string) =>
      projectedArtifactFileForLinkPath({
        artifacts: TASK,
        epicId: EPIC_ID,
        linkPath,
        client,
      });

    // A document's folder, a file that is not there, and another task's path.
    expect(
      at(`/home/someone/.traycer/epics/${EPIC_ID}/artifacts/notes/index.md`),
    ).toBeNull();
    expect(
      at(
        `/home/someone/.traycer/epics/${EPIC_ID}/artifacts/sprite-sheets/gone.avatars-2x2.png`,
      ),
    ).toBeNull();
    expect(at(SHEET_PATH.replace(EPIC_ID, "another-task"))).toBeNull();
  });
});
