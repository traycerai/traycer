/** The published copy of a chat gives its webhook cards the chat's bot, and says who may act on it. */
import {
  chatTileSessionViewCalls,
  environments,
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mockUseCloudChatTranscript,
  NODE,
  readyState,
  refusedUnpublished,
  render,
  replicaNotFetched,
  replicaOk,
} from "./published-chat-tile-test-support";
import { waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_COHORT } from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { PublishedChatTile } from "@/components/epic-canvas/renderers/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";

const epic = vi.hoisted((): { role: "editor" | "viewer" } => ({
  role: "editor",
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => epic.role,
}));

installPublishedChatTileHooks(undefined);

beforeEach(() => {
  epic.role = "editor";
});

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: "Ada", email: "ada@example.test" },
    contextMetadata: { userId, username: "Ada" },
  });
}

/** The copy the owner's computer keeps, read while Traycer cloud holds none. */
function readReplica(): void {
  mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
  mockUseChatReplicaRead.mockReturnValue(replicaOk(NODE));
}

function mountTile(): void {
  render(
    <PublishedChatTile
      node={NODE}
      viewTabId="tab-1"
      tileId="pane-1"
      isActive
      epicId={NODE.taskId}
    />,
  );
}

/** Waits for the session the tile gives, and checks who it says may act. */
async function expectSession(canEdit: boolean): Promise<void> {
  await waitFor(() => {
    expect(chatTileSessionViewCalls.at(-1)?.triggerSession).toMatchObject({
      bot: {
        taskId: NODE.taskId,
        botOwnerKey: NODE.ownerUserId,
        botChatId: NODE.chatId,
      },
      hostId: NODE.ownerHostId,
      canEdit,
      publishedCopy: true,
    });
  });
}

describe("PublishedChatTile's trigger session", () => {
  it.each([
    { who: "its owner", userId: NODE.ownerUserId, copy: "cloud" },
    { who: "somebody else", userId: "user-2", copy: "cloud" },
    { who: "its owner", userId: NODE.ownerUserId, copy: "replica" },
    { who: "somebody else", userId: "user-2", copy: "replica" },
  ])("is given to the $copy copy read by $who", async ({ userId, copy }) => {
    signIn(userId);
    if (copy === "cloud") {
      mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
      mockUseCloudChatTranscript.mockReturnValue(
        await readyState([FIRST_COHORT]),
      );
    } else {
      readReplica();
    }

    mountTile();

    await expectSession(userId === NODE.ownerUserId);
  });

  it("lets nobody but the owner act while the owner is not yet told apart from a team", async () => {
    environments.pool = true;
    environments.list = undefined;
    signIn("user-2");
    readReplica();

    mountTile();

    await expectSession(false);
  });

  it("lets the owner do nothing with a role that cannot edit the task", async () => {
    epic.role = "viewer";
    signIn(NODE.ownerUserId);
    readReplica();

    mountTile();

    await expectSession(false);
  });
});
