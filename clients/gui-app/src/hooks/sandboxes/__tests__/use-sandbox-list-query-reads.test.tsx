import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it } from "vitest";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import { sandboxListQueryOptions } from "../use-sandbox-list-query";

function listIn(state: "awake" | "stopped"): SandboxListFetchResult {
  return {
    kind: "ok",
    response: { sandboxes: [sandboxSummaryFixture({ hostId: "box", state })] },
  };
}

it("keeps an account's list read when another account's read starts and answers first", async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<SandboxListFetchResult>();
  let answer = (): Promise<SandboxListFetchResult> =>
    Promise.resolve(listIn("awake"));
  const auth = { listSandboxes: () => answer() };
  const own = sandboxListQueryOptions(auth, "user-a", true);
  await client.fetchQuery(own);
  answer = () => held.promise;
  const read = client.fetchQuery({ ...own, staleTime: 0 });
  answer = () => Promise.resolve(listIn("stopped"));
  await client.fetchQuery(sandboxListQueryOptions(auth, "user-b", true));
  held.resolve(listIn("awake"));

  expect((await read)?.sandboxes[0]?.state).toBe("awake");
  expect(client.getQueryData(own.queryKey)?.sandboxes[0]?.state).toBe("awake");
});

it("lets a list read finish when its last observer unmounts, rather than answering the list before it", async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<SandboxListFetchResult>();
  let answer = (): Promise<SandboxListFetchResult> =>
    Promise.resolve(listIn("stopped"));
  const options = sandboxListQueryOptions(
    { listSandboxes: () => answer() },
    null,
    true,
  );
  await client.fetchQuery(options);
  const unmount = new QueryObserver(client, {
    ...options,
    staleTime: Infinity,
  }).subscribe(() => undefined);
  answer = () => held.promise;
  const read = client.fetchQuery({ ...options, staleTime: 0 });
  unmount();
  held.resolve(listIn("awake"));

  expect((await read)?.sandboxes[0]?.state).toBe("awake");
});
