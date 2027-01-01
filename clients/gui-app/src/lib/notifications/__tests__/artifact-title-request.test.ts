import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createArtifactTitleRequest } from "@/lib/notifications/artifact-title-request";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

const VIEWER = {
  userId: "viewer-1",
  userName: "Viewer",
  email: "viewer@example.com",
};
const VIEWER_CONTEXT = { userId: "viewer-1", username: "Viewer" };
const ARTIFACTS = [{ epicId: "epic-1", artifactId: "artifact-1" }];
const TITLES = [{ ...ARTIFACTS[0], title: "Winter menu" }];

function signInAnotherAccount(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer-2", userName: "Other", email: "o@example.com" },
      { userId: "viewer-2", username: "Other" },
      [],
    );
}

function loseVerdict(): void {
  useAuthStore.getState().setUnverifiedSession(VIEWER, VIEWER_CONTEXT);
}

/** A request for the signed-in viewer, answered when `answer` settles. */
function requestFor(answer: Promise<void>) {
  useAuthStore.getState().setSignedIn(VIEWER, VIEWER_CONTEXT, []);
  const received = Promise.withResolvers<void>();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "titles-1",
    handlers: {
      "epic.getArtifactTitles": async () => {
        received.resolve();
        await answer;
        return { titles: TITLES };
      },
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
  const request = createArtifactTitleRequest(
    client.createRequesterForHostId(mockLocalHostEntry.hostId),
    VIEWER.userId,
  );
  return { request, messenger, received: received.promise };
}

beforeEach(() => {
  useAuthStore.getState().setSignedOut();
});

afterEach(() => {
  useAuthStore.getState().setSignedOut();
});

describe("createArtifactTitleRequest", () => {
  it("asks for the artifacts it is given and hands back the answer", async () => {
    const { request, messenger } = requestFor(Promise.resolve());

    await expect(request(ARTIFACTS)).resolves.toEqual({ titles: TITLES });
    expect(messenger.calls.map((call) => call.params)).toEqual([
      { artifacts: ARTIFACTS },
    ]);
  });

  it.each([
    ["another account signed in", signInAnotherAccount],
    ["the session lost its cloud verdict", loseVerdict],
  ])("sends nothing once %s", async (_change, change) => {
    const { request, messenger } = requestFor(Promise.resolve());
    change();

    await expect(request(ARTIFACTS)).rejects.toThrow(
      "no longer holds a cloud verdict",
    );
    expect(messenger.calls).toEqual([]);
  });

  it.each([
    ["another account signs in", signInAnotherAccount],
    ["the session loses its cloud verdict", loseVerdict],
  ])("refuses an answer that arrives after %s", async (_change, change) => {
    const answer = Promise.withResolvers<void>();
    const { request, received } = requestFor(answer.promise);
    const asked = expect(request(ARTIFACTS)).rejects.toThrow(
      "no longer holds a cloud verdict",
    );
    await received;

    change();
    answer.resolve();

    await asked;
  });
});
