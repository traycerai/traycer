import { testState } from "./new-conversation-modal-test-mocks";
import { act, cleanup } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LatestConversationWorkspaceSeed } from "@/hooks/worktree/use-latest-conversation-workspace-seed";
import { buildForkWorkspaceSeedFromWorkspaceFolders } from "@/lib/worktree/fork-workspace-seed";
import {
  installModalPrestartHost,
  modalPrestart,
  mountPrestartModal,
  resetModalPrestartHost,
  typeAsPerson,
} from "./new-conversation-modal-prestart-harness";

interface SeedRead {
  readonly seed: LatestConversationWorkspaceSeed | null;
  readonly pending: boolean;
}

const latest = vi.hoisted(
  (): {
    read: SeedRead;
    listeners: Set<() => void>;
  } => ({ read: { seed: null, pending: false }, listeners: new Set() }),
);

function setLatestRead(read: SeedRead): void {
  act(() => {
    latest.read = read;
    for (const listener of latest.listeners) listener();
  });
}

beforeEach(() => {
  latest.read = { seed: null, pending: true };
  // The modal's one read of the latest conversation's workspace seed, which
  // the shared mocks pin to "settled, none".
  vi.doMock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
    latestCreatedConversationOwner: () => null,
    useLatestConversationWorkspaceSeed: () =>
      useSyncExternalStore(
        (listener) => {
          latest.listeners.add(listener);
          return () => {
            latest.listeners.delete(listener);
          };
        },
        () => latest.read,
      ),
  }));
  installModalPrestartHost();
});

afterEach(async () => {
  cleanup();
  vi.doUnmock("@/hooks/worktree/use-latest-conversation-workspace-seed");
  latest.listeners.clear();
  await resetModalPrestartHost();
});

describe("the new-conversation modal's early agent and the latest conversation's workspace seed", () => {
  it("opens no stream while the seed is pending, and one once it settles with none", async () => {
    await mountPrestartModal();

    typeAsPerson("hello");
    expect(modalPrestart.client.sessions).toHaveLength(0);

    setLatestRead({ seed: null, pending: false });

    expect(modalPrestart.client.live).toHaveLength(1);
    expect(testState.createChat).not.toHaveBeenCalled();
  });

  it("opens one stream, for the seeded workspace, once the pending seed settles with one", async () => {
    await mountPrestartModal();
    typeAsPerson("hello");
    expect(modalPrestart.client.sessions).toHaveLength(0);

    const seeded = buildForkWorkspaceSeedFromWorkspaceFolders(
      ["/work/seeded"],
      "host-a",
    );
    setLatestRead({
      seed: { ...seeded, sourceOwnerId: "chat-0", sourceOwnerKind: "chat" },
      pending: false,
    });

    expect(modalPrestart.client.sessions).toHaveLength(1);
    expect(modalPrestart.client.live).toHaveLength(1);
  });
});
