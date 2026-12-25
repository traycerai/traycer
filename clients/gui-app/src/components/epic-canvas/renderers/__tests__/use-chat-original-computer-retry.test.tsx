import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
} from "@/lib/chats/test-support/chat-hosts";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { evictChatOwnerRetry } from "@/stores/chats/chat-tile-load-waits";
import { useChatOriginalComputerRetry } from "../use-chat-original-computer-retry";

const HOST_ID = "host-of-the-chat";
const INSTANCE_ID = "tile-1";
const OWNER_ID = "owner-1";

const hosts = vi.hoisted((): { directory: HostDirectoryService | null } => ({
  directory: null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    hosts.directory === null ? null : { directory: hosts.directory },
}));

function retryFor(entry: HostDirectoryEntry) {
  hosts.directory = directoryOf(entry);
  const retryProbe = vi.fn();
  const queryClient = new QueryClient();
  const { result } = renderHook(
    () =>
      useChatOriginalComputerRetry({
        hostId: entry.hostId,
        epicId: "epic-1",
        chatId: "chat-1",
        instanceId: INSTANCE_ID,
        ownerUserId: OWNER_ID,
        retryProbe,
      }),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  return { result, retryProbe };
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: OWNER_ID,
      userName: "Owner",
      email: "owner@example.test",
    },
    contextMetadata: { userId: OWNER_ID, username: "Owner" },
  });
});

afterEach(() => {
  cleanup();
  evictChatOwnerRetry(INSTANCE_ID);
  useAuthStore.getState().setSignedOut();
  hosts.directory = null;
});

describe("Retry for the chat's own host", () => {
  it.each(["a personal sandbox", "a team's sandbox"] as const)(
    "asks %s again while the app is connected to it",
    (kind) => {
      const entry = chatHostEntry(kind, HOST_ID, true);
      publishChatHostLease(entry, true);
      const { result, retryProbe } = retryFor(entry);

      act(() => result.current?.retry());

      expect(retryProbe).toHaveBeenCalledOnce();
      expect(result.current?.pending).toBe(true);
    },
  );

  it.each(["a personal sandbox", "a team's sandbox"] as const)(
    "is not offered for %s the app is not connected to",
    (kind) => {
      const entry = chatHostEntry(kind, HOST_ID, false);
      publishChatHostLease(entry, false);

      expect(retryFor(entry).result.current).toBeNull();
    },
  );

  it("is offered for a computer that is away", () => {
    const entry = chatHostEntry("another computer", HOST_ID, false);
    publishChatHostLease(entry, false);

    expect(retryFor(entry).result.current).not.toBeNull();
  });

  it("is not offered for Traycer cloud", () => {
    expect(retryFor(poolEntry).result.current).toBeNull();
  });
});
