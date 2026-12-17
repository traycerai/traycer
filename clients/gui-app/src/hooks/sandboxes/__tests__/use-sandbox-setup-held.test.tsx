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
import { useSandboxSetupHeld, useSetupAfter } from "../use-sandbox-setup-held";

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
        useSandboxSetupHeld(data?.sandboxes[0], { data, isError }, null),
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
      useSandboxSetupHeld(data?.sandboxes[0], { data, isError: false }, null),
    { initialProps: { data: old } },
  );
  expect(view.result.current, "omission lost outage").toBe("held");
  const absent = await read(false);
  view.rerender({ data: absent });
  expect(view.result.current).toBe("held");
  act(() => observeSandboxSetup([sandboxHostEntry(hostId, null)], new Set()));
  expect(view.result.current).toBe("held");
  view.rerender({ data: await read(false) });
  expect(view.result.current).toBeNull();
  view.unmount();
  await read(true);
  expect(useSetupAfter.getState().has(hostId)).toBe(false);
});
