import { observeSandboxSetup } from "@/lib/host/return-watch";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import { sandboxListQueryOptions } from "../use-sandbox-list-query";
import {
  readHostRegistrationEpoch,
  useSandboxSetupHeld,
  useSetupAfter,
} from "../use-sandbox-setup-held";

afterEach(() => {
  useSetupAfter.setState(new Map(), true);
});

it("a remount cannot admit an in-flight answer", async () => {
  const client = new QueryClient();
  const hostId = "held-box";
  const row = sandboxSummaryFixture({ hostId, guestConfigured: false });
  const read = () =>
    client.fetchQuery(
      sandboxListQueryOptions(
        {
          listSandboxes: () =>
            Promise.resolve({
              kind: "ok" as const,
              response: { sandboxes: [{ ...row }] },
            }),
        },
        null,
        true,
      ),
    );
  const old = await read();
  const mount = () =>
    renderHook(
      ({ data, isError }) =>
        useSandboxSetupHeld(data?.sandboxes[0], { isError }, null),
      { initialProps: { data: old, isError: false } },
    );
  const first = mount();
  expect(first.result.current).toBeNull();
  act(() => observeSandboxSetup([offlineSandboxHost(hostId)], new Set()));
  expect(first.result.current).toBe("held");
  first.unmount();

  const joined = read();
  observeSandboxSetup([sandboxHostEntry(hostId, null)], new Set());
  const second = mount();
  expect(second.result.current).toBe("held");
  second.rerender({ data: await joined, isError: false });
  expect(second.result.current).toBe("held");
  const data = await read();
  second.rerender({ data, isError: true });
  expect(second.result.current).toBe("held");
  second.rerender({ data, isError: false });
  expect(second.result.current).toBeNull();
  act(() => observeSandboxSetup([offlineSandboxHost(hostId)], new Set()));
  expect(second.result.current).toBe("held");
  act(() => observeSandboxSetup([], new Set([hostId])));
  expect(second.result.current).toBe("held");
  second.unmount();
});

it("offline evidence starts with a dead lease alone and survives directory omission until a positive return and a new list", async () => {
  const client = new QueryClient();
  const hostId = "omitted-box";
  const row = sandboxSummaryFixture({ hostId, guestConfigured: false });
  const read = (removed: boolean) =>
    client.fetchQuery(
      sandboxListQueryOptions(
        {
          listSandboxes: () =>
            Promise.resolve({
              kind: "ok" as const,
              response: { sandboxes: removed ? [] : [{ ...row }] },
            }),
        },
        null,
        true,
      ),
    );
  const old = await read(false);
  observeSandboxSetup([], new Set([hostId]));
  const view = renderHook(
    ({ data }) =>
      useSandboxSetupHeld(data?.sandboxes[0], { isError: false }, null),
    { initialProps: { data: old } },
  );
  expect(view.result.current, "omission lost outage").toBe("held");
  await read(true);
  view.rerender({ data: await read(false) });
  expect(view.result.current).toBe("held");
  act(() => observeSandboxSetup([sandboxHostEntry(hostId, null)], new Set()));
  expect(view.result.current).toBe("held");
  view.rerender({ data: await read(false) });
  expect(view.result.current).toBeNull();
  view.unmount();
  await read(true);
  expect(useSetupAfter.getState().has(hostId)).toBe(false);
});

function guestReads(hostId: string) {
  const client = new QueryClient();
  return (guestConfigured: boolean | null) =>
    client.fetchQuery(
      sandboxListQueryOptions(
        {
          listSandboxes: () =>
            Promise.resolve({
              kind: "ok" as const,
              response: {
                sandboxes: [
                  sandboxSummaryFixture({
                    hostId,
                    guestConfigured,
                    phase: "ready",
                  }),
                ],
              },
            }),
        },
        null,
        true,
      ),
    );
}

it.each([true, null])(
  "cold return holds a first dead lease after an earlier %s guest",
  async (guestConfigured) => {
    const hostId = "missed-edge";
    const read = guestReads(hostId);
    await read(guestConfigured);
    observeSandboxSetup([], new Set([hostId]));
    const data = await read(false);
    const view = renderHook(() =>
      useSandboxSetupHeld(data?.sandboxes[0], { isError: false }, null),
    );
    expect(view.result.current, "dead lease admitted guest failure").toBe(
      "held",
    );
    act(() => observeSandboxSetup([sandboxHostEntry(hostId, null)], new Set()));
    expect(view.result.current).toBe("held");
    view.unmount();
  },
);

it.each(["superseded", "cancelled", "cancelled older", "removed"] as const)(
  "cold return rejects a %s list before it can erase a newer guest failure",
  async (mode) => {
    const hostId = "ordered-guest";
    const row = sandboxSummaryFixture({ hostId, guestConfigured: false });
    const read = guestReads(hostId);
    const oldClient = new QueryClient();
    const pending = Promise.withResolvers<void>();
    const options = sandboxListQueryOptions(
      {
        listSandboxes: async () => {
          await pending.promise;
          return {
            kind: "ok" as const,
            response: {
              sandboxes:
                mode === "removed"
                  ? []
                  : [{ ...row, guestConfigured: true, phase: "ready" }],
            },
          };
        },
      },
      null,
      true,
    );
    const before = mode === "cancelled" ? await read(false) : null;
    const old = oldClient.fetchQuery(options).catch(() => null);
    if (mode !== "superseded")
      await oldClient.cancelQueries({ queryKey: options.queryKey });
    const current = before ?? (await read(false));
    const admitted = useSetupAfter.getState().get(hostId);
    const failure = current?.sandboxes[0];
    if (!failure) throw new Error("Expected a reported guest failure");
    expect(admitted?.report).toEqual(failure);
    pending.resolve();
    await old;
    await Promise.resolve();
    expect(useSetupAfter.getState().get(hostId)).toBe(admitted);
    expect(admitted?.stamp).toBeUndefined();
    const data = await read(null);
    const view = renderHook(() =>
      useSandboxSetupHeld(data?.sandboxes[0], { isError: false }, null),
    );
    expect(view.result.current, "obsolete response erased guest failure").toBe(
      "held",
    );
    view.unmount();
  },
);

it("advances only the returning guest when a registration changes between polls", () => {
  const guest = {
    ...sandboxHostEntry("returning-guest", null),
    publicKey: "ab".repeat(32),
    registrationRevision: "7",
  };
  const other = sandboxHostEntry("neighbor-guest", null);
  const poll = (registrationRevision: string) =>
    observeSandboxSetup([{ ...guest, registrationRevision }, other], new Set());
  poll("7");
  const initial = readHostRegistrationEpoch(guest.hostId);
  const neighbor = readHostRegistrationEpoch(other.hostId);
  observeSandboxSetup(
    [{ ...guest, publicKey: guest.publicKey.toUpperCase() }, other],
    new Set(),
  );
  expect(readHostRegistrationEpoch(guest.hostId)).toBe(initial);
  poll("19");
  expect(readHostRegistrationEpoch(guest.hostId)).toBe(initial + 1);
  expect(readHostRegistrationEpoch(other.hostId)).toBe(neighbor);
});
