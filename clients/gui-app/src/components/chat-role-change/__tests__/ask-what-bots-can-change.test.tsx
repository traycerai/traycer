import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { AskWhatBotsCanChange } from "@/components/chat-role-change/ask-what-bots-can-change";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  makeRoleChangeRig,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  roleChangeChat,
  type RoleChangeRig,
} from "./role-change-rig";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    globalThis.__roleChangeBinding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string } | null) =>
    entry === null
      ? null
      : (globalThis.__roleChangeAvailability?.get(entry.hostId) ?? null),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
  }),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => globalThis.__roleChangeBinding?.binding ?? null,
}));

const rigs = new Set<RoleChangeRig>();

afterEach(() => {
  for (const rig of rigs) rig.dispose();
  rigs.clear();
});

function supportedRequests(rig: RoleChangeRig, computer: "studio" | "office") {
  const host = computer === "studio" ? rig.host : rig.office;
  return host.requests.filter(
    ({ method, params }) =>
      method === "epic.previewChatRoleChange" &&
      typeof params === "object" &&
      params !== null &&
      "kind" in params &&
      params.kind === "supported",
  );
}

async function loadTaskChats(rig: RoleChangeRig): Promise<void> {
  renderHook(() => useEpicSyncChatRecords(rig.epicId), {
    wrapper: rig.wrapper,
  });
  const previous = rig.host.listRequests;
  invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
  await waitFor(() => expect(rig.host.listRequests).toBeGreaterThan(previous));
  const handle = __getOpenEpicRegistryForTests().peek(rig.epicId);
  if (handle === null) throw new Error("task session is missing");
  await waitFor(() =>
    expect(handle.store.getState().chatRecordListAuthoritative).toBe(true),
  );
}

function mount(rig: RoleChangeRig, epicId: string): void {
  render(<AskWhatBotsCanChange epicId={epicId} />, { wrapper: rig.wrapper });
}

describe("AskWhatBotsCanChange", () => {
  it("asks each computer with an active owned bot once, including a large list", async () => {
    const ownBots = Array.from({ length: 200 }, (_, index) =>
      roleChangeChat(`own-${String(index)}`, {
        chatKind: "bot",
        originHostId: ROLE_CHANGE_HOST_ID,
      }),
    );
    const rig = await makeRoleChangeRig([
      ...ownBots,
      roleChangeChat("office-bot", {
        chatKind: "bot",
        originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      }),
      roleChangeChat("archived", {
        chatKind: "bot",
        originHostId: "unlisted-computer",
        archived: true,
      }),
      roleChangeChat("teammate", {
        chatKind: "bot",
        ownerUserId: "teammate",
        origin: "foreign",
        originHostId: "unlisted-computer",
      }),
      roleChangeChat("worker", {
        chatKind: "agent",
        originHostId: "unlisted-computer",
      }),
    ]);
    rigs.add(rig);
    await loadTaskChats(rig);
    mount(rig, rig.epicId);

    await waitFor(() => {
      expect(supportedRequests(rig, "studio")).toHaveLength(1);
      expect(supportedRequests(rig, "office")).toHaveLength(1);
    });

    const requestsBeforeRename = [
      ...supportedRequests(rig, "studio"),
      ...supportedRequests(rig, "office"),
    ];
    const handle = __getOpenEpicRegistryForTests().peek(rig.epicId);
    if (handle === null) throw new Error("task session is missing");
    const chats = handle.store.getState().chats;
    const renamed: ChatProjection = {
      ...chats.byId["own-0"],
      title: "Renamed bot",
    };
    act(() =>
      handle.store.setState({
        chats: {
          ...chats,
          byId: { ...chats.byId, "own-0": renamed },
        },
      }),
    );
    expect([
      ...supportedRequests(rig, "studio"),
      ...supportedRequests(rig, "office"),
    ]).toEqual(requestsBeforeRename);
  });

  it("does not ask a computer whose only bots are archived, owned by someone else, or workers", async () => {
    const rig = await makeRoleChangeRig([
      roleChangeChat("archived", {
        chatKind: "bot",
        originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
        archived: true,
      }),
      roleChangeChat("teammate", {
        chatKind: "bot",
        ownerUserId: "teammate",
        origin: "foreign",
        originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      }),
      roleChangeChat("worker", {
        chatKind: "agent",
        originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      }),
    ]);
    rigs.add(rig);
    await loadTaskChats(rig);
    mount(rig, rig.epicId);
    expect(supportedRequests(rig, "office")).toHaveLength(0);
  });

  it("does not ask from the assistant task", async () => {
    const rig = await makeRoleChangeRig([
      roleChangeChat("own-bot", {
        chatKind: "bot",
        originHostId: ROLE_CHANGE_HOST_ID,
      }),
    ]);
    rigs.add(rig);
    await loadTaskChats(rig);
    mount(rig, assistantTaskIdFor(ROLE_CHANGE_VIEWER));

    expect(supportedRequests(rig, "studio")).toHaveLength(0);
    expect(supportedRequests(rig, "office")).toHaveLength(0);
  });
});
