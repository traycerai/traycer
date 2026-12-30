import {
  findSettingsElement,
  MAC_NAME,
  macStatus,
  machine,
  members,
  mountShell,
  preparePersonalHosts,
  showsMac,
} from "./hosts-moved-computer-fixture";
import { act, render, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  deferred,
  OTHER_HOST_ID,
  PERSONAL_ENV,
  recordNameOf,
  savedHost,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { browserTabId } from "@/lib/browser-tab-identity";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const saved = { hostId: WINDOW_HOST_ID, name: MAC_NAME };

function expectSaved(): void {
  expect(
    useSettingsHostScopeStore.getState().hostByEnvironment.personal,
  ).toEqual(saved);
  expect(savedHost()).toMatchObject(saved);
}

async function confirmPlacement(
  cache: number | "already fetching",
  result: "local" | "personal" | "failed",
): Promise<void> {
  const {
    tree,
    harness: { queryClient },
  } = mountShell(undefined);
  preparePersonalHosts();
  world.registry = world.registry.map((item) =>
    item.hostId === WINDOW_HOST_ID ? { ...item, displayName: MAC_NAME } : item,
  );
  members.set(
    PERSONAL_ENV,
    result === "local" ? [OTHER_HOST_ID] : [WINDOW_HOST_ID, OTHER_HOST_ID],
  );
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({
      state: {
        pick: { kind: "personal" },
        host: { environment: "personal", ...saved },
      },
      version: 1,
    }),
  );
  const queryKey = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    WINDOW_HOST_ID,
    "environment.status",
    {},
  );
  machine.place = { kind: "local" };
  const cached = macStatus(null);
  queryClient.setQueryData(queryKey, cached, {
    updatedAt: Date.now() - (cache === "already fetching" ? 1_000 : cache),
  });
  machine.place = result === "local" ? { kind: "local" } : { kind: "personal" };
  machine.failStatus = vi.fn(() => result === "failed");
  const hold = deferred();
  machine.restart = hold;
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (!query) throw new Error("Missing cached Mac status");
  if (cache === "already fetching") {
    const earlier = deferred();
    onTestFinished(() => earlier.resolve());
    const read = async () => {
      await earlier.promise;
      return cached;
    };
    void queryClient.prefetchQuery({ queryKey, queryFn: read, staleTime: 0 });
    expect(query.state.fetchStatus).toBe("fetching");
  }
  const previous = query.promise;
  render(tree());
  await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`);
  expectSaved();
  await waitFor(() => {
    expect(query.state.fetchStatus).toBe("fetching");
    expect(query.promise).not.toBe(previous);
  });
  const pending = query.promise;
  if (!pending) throw new Error("Missing Mac status request");
  await act(async () => {
    hold.resolve();
    if (result === "failed") await expect(pending).rejects.toThrow();
    else await pending;
  });
  expect(machine.failStatus).toHaveBeenCalledTimes(1);
  expect(query.state.status).toBe(result === "failed" ? "error" : "success");
  if (result === "local") expect(query.state.data).toBe(cached);
  if (result === "personal")
    expect(query.state.data).toMatchObject({
      principal: { kind: "personal" },
      planes: { records: "moved", broker: "moved", room: "moved" },
    });
}

it.each([1_000, 310_000])(
  "keeps the saved Personal Mac when the cached Local answer is %i ms old and the Mac answers Personal",
  async (age) => {
    await confirmPlacement(age, "personal");
    await showsMac("after the Personal answer");
    expectSaved();
  },
);

it("replaces a Local status read started before Settings opened", async () => {
  await confirmPlacement("already fetching", "personal");
  await showsMac("after the new request");
  expectSaved();
});

it("clears the saved Personal Mac when the fresh answer repeats the cached Local status", async () => {
  await confirmPlacement(1_000, "local");
  await waitFor(() =>
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toBeUndefined(),
  );
  expect(savedHost()).toBeNull();
});

it("keeps the saved Personal Mac when checking the cached Local answer fails", async () => {
  await confirmPlacement(310_000, "failed");
  expectSaved();
});
