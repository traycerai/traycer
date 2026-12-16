import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import { sandboxListQueryOptions } from "../use-sandbox-list-query";
import {
  useSandboxSetupHeld,
  observeSandboxSetup,
} from "../use-sandbox-setup-held";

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
              response: { sandboxes: [row] },
            }),
        },
        "viewer",
        true,
      ),
    );
  const old = await read();
  const mount = () =>
    renderHook(
      ({ data, isError }) => useSandboxSetupHeld(row, { data, isError }, null),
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
  act(() => observeSandboxSetup([], new Set()));
  expect(second.result.current).toBeNull();
});
