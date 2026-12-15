import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOSTS = ["host-a", "host-b", "host-c", "host-d"].map((hostId) =>
  hostScopeOptionFixture({ hostId }),
);

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

afterEach(() => {
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
  });
});

describe("useHostChoiceRecents", () => {
  it("remembers only the latest three accepted IDs and intersects them with permitted hosts", () => {
    signIn("viewer-a");
    const { result, rerender } = renderHook(
      ({ permitted }) => useHostChoiceRecents("settings:personal", permitted),
      { initialProps: { permitted: HOSTS } },
    );

    act(() => {
      result.current.recordAccepted("host-a");
      result.current.recordAccepted("host-b");
      result.current.recordAccepted("host-c");
      result.current.recordAccepted("host-d");
    });
    expect(result.current.recentIds).toEqual(["host-d", "host-c", "host-b"]);

    rerender({
      permitted: HOSTS.filter(
        ({ hostId }) => hostId === "host-a" || hostId === "host-d",
      ),
    });
    expect(result.current.recentIds).toEqual(["host-d"]);
  });

  it("ignores an acceptance callback retained across sign-out and sign-in", () => {
    signIn("viewer-a");
    const { result, rerender } = renderHook(() =>
      useHostChoiceRecents("monitor", HOSTS),
    );
    const staleRecordAccepted = result.current.recordAccepted;

    act(() =>
      useAuthStore.setState({ status: "signed-out", contextMetadata: null }),
    );
    act(() => signIn("viewer-b"));
    rerender();
    act(() => staleRecordAccepted("host-a"));

    expect(result.current.recentIds).toEqual([]);
  });

  it("keeps a null-key scope only for its mounted caller", () => {
    signIn("viewer-a");
    const first = renderHook(() => useHostChoiceRecents(null, HOSTS));
    act(() => first.result.current.recordAccepted("host-a"));
    expect(first.result.current.recentIds).toEqual(["host-a"]);
    first.unmount();

    const second = renderHook(() => useHostChoiceRecents(null, HOSTS));
    expect(second.result.current.recentIds).toEqual([]);
  });

  it("shares monitor history and keeps Settings history per configuration", () => {
    signIn("viewer-a");
    const usage = renderHook(() => useHostChoiceRecents("monitor", HOSTS));
    const resources = renderHook(() => useHostChoiceRecents("monitor", HOSTS));
    const personal = renderHook(() =>
      useHostChoiceRecents("settings:personal", HOSTS),
    );
    const team = renderHook(() =>
      useHostChoiceRecents("settings:team:team-a", HOSTS),
    );

    act(() => {
      usage.result.current.recordAccepted("host-a");
      personal.result.current.recordAccepted("host-b");
    });

    expect(resources.result.current.recentIds).toEqual(["host-a"]);
    expect(personal.result.current.recentIds).toEqual(["host-b"]);
    expect(team.result.current.recentIds).toEqual([]);
  });
});
