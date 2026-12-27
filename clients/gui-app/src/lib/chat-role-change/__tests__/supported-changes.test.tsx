import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  makeRoleChangeRig,
  openWorkers,
  roleChangeChat,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_HOST_ID,
} from "@/components/chat-role-change/__tests__/role-change-rig";
import {
  connectionTo,
  holdConnection,
  useAskSupportedChanges,
  useSupportedChanges,
} from "@/lib/chat-role-change/supported-changes";
import { useAuthStore } from "@/stores/auth/auth-store";

const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});

function useTaskSupport(epicId: string) {
  useAskSupportedChanges(epicId, ROLE_CHANGE_HOST_ID);
  return useSupportedChanges(epicId, ROLE_CHANGE_HOST_ID);
}

function useOfficeTaskSupport(epicId: string) {
  useAskSupportedChanges(epicId, ROLE_CHANGE_OFFICE_HOST_ID);
  return useSupportedChanges(epicId, ROLE_CHANGE_OFFICE_HOST_ID);
}

describe("supported role changes", () => {
  it("asks once per task, person and computer, with separate answers per task", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    const otherEpicId = `${rig.epicId}-other`;
    const ownAnswer = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "bot" as const }],
      undo: true,
    };
    const otherAnswer = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "bot" as const }],
      undo: false,
    };
    rig.host.setSupported(rig.epicId, ownAnswer);
    rig.host.setSupported(otherEpicId, otherAnswer);
    const first = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() =>
      expect(
        rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(1),
    );
    expect(first.result.current).toEqual(ownAnswer);
    first.rerender();
    expect(first.result.current).toEqual(ownAnswer);
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(1);

    const otherTask = renderHook(() => useTaskSupport(otherEpicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() => expect(otherTask.result.current).toEqual(otherAnswer));
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(2);
  });

  it("asks again for a different signed-in person", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    const support = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() => expect(support.result.current).not.toBeNull());
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(1);
    useAuthStore.setState((state) => ({
      ...state,
      contextMetadata: { userId: "another-person", username: "another-person" },
    }));
    await waitFor(() =>
      expect(
        rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(2),
    );
  });

  it("drops the old answer on reconnect until the new answer arrives", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    await rig.render();
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… worker" });
    const support = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    const release = rig.host.holdSupported();
    const reducedAnswer = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "agent" as const }],
      undo: true,
    };
    rig.host.setSupported(rig.epicId, reducedAnswer);
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(
        rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Change to… worker" }),
      ).toBeNull(),
    );
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(support.result.current).toBeNull();
    act(() => release());
    await waitFor(() => expect(support.result.current).toEqual(reducedAnswer));
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it.each([
    { label: "neither method", methods: [] as const },
    {
      label: "only the asking method",
      methods: ["epic.previewChatRoleChange"] as const,
    },
    {
      label: "only the changing method",
      methods: ["epic.changeChatRole"] as const,
    },
  ])("does not ask when the computer has $label", async ({ methods }) => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.serveOnly(methods);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await rig.render();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(0);
  });

  it("asks a computer that has both methods later", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.serveOnly([]);
    const support = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    expect(support.result.current).toBeNull();
    rig.serveOnly(["epic.previewChatRoleChange", "epic.changeChatRole"]);
    await waitFor(() => expect(support.result.current).not.toBeNull());
  });

  it("holds the connection for a press, but not for one that is over", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    const support = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() => expect(support.result.current).not.toBeNull());
    const release = holdConnection(ROLE_CHANGE_HOST_ID);
    const connection = connectionTo(ROLE_CHANGE_HOST_ID);
    expect(connection?.aborted).toBe(false);
    support.unmount();
    expect(connection?.aborted).toBe(false);
    release();
    expect(connection?.aborted).toBe(true);
    expect(connectionTo(ROLE_CHANGE_HOST_ID)).toBeNull();
    const next = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() => expect(next.result.current).not.toBeNull());
    expect(connectionTo(ROLE_CHANGE_HOST_ID)?.aborted).toBe(false);
  });

  it("leaves the replaced stream and ignores its late reconnect", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    const replacement = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "bot" as const }],
      undo: false,
    };
    rig.host.setSupported(rig.epicId, replacement);
    const support = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() => expect(support.result.current).toEqual(replacement));
    const oldConnection = connectionTo(ROLE_CHANGE_HOST_ID);
    const release = holdConnection(ROLE_CHANGE_HOST_ID);
    expect(rig.host.listeners).toBe(1);

    rig.host.replaceStream();
    support.rerender();
    await waitFor(() => expect(rig.host.listeners).toBe(1));
    await waitFor(() => expect(oldConnection?.aborted).toBe(true));
    await waitFor(() =>
      expect(
        rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(2),
    );
    await waitFor(() => expect(support.result.current).toEqual(replacement));
    rig.host.reconnectOldStream();
    await waitFor(() => expect(rig.host.listeners).toBe(1));
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(2);
    expect(support.result.current).toEqual(replacement);
    support.unmount();
    release();
    expect(connectionTo(ROLE_CHANGE_HOST_ID)).toBeNull();
  });

  it("does not ask when the computer is off", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.turnComputerOff();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const support = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(support.result.current).toBeNull();
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(0);
  });

  it("keeps support answers and reconnect refreshes separate by computer", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    const studioAnswer = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "bot" as const }],
      undo: false,
    };
    const officeAnswer = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "bot" as const }],
      undo: true,
    };
    const refreshedOfficeAnswer = {
      kind: "supported" as const,
      changes: [{ from: "agent" as const, to: "agent" as const }],
      undo: false,
    };
    rig.host.setSupported(rig.epicId, studioAnswer);
    rig.office.setSupported(rig.epicId, officeAnswer);
    const studio = renderHook(() => useTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    const office = renderHook(() => useOfficeTaskSupport(rig.epicId), {
      wrapper: rig.wrapper,
    });
    await waitFor(() => expect(studio.result.current).toEqual(studioAnswer));
    await waitFor(() => expect(office.result.current).toEqual(officeAnswer));
    rig.office.setSupported(rig.epicId, refreshedOfficeAnswer);
    rig.office.reconnect();
    await waitFor(() =>
      expect(
        rig.office.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(office.result.current).toEqual(refreshedOfficeAnswer),
    );
    expect(studio.result.current).toEqual(studioAnswer);
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
    ).toHaveLength(1);
  });
});
