import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, onTestFinished } from "vitest";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import {
  recordSandboxRowAnswer,
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSentAt,
  sandboxListReadSequence,
} from "../use-sandbox-list-query";
import { setupFor, useSetupAfter } from "../use-sandbox-setup-held";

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

it("preserves the list read's sentAt and unified setup sequence across recordSandboxRowAnswer", async () => {
  onTestFinished(() => {
    useSetupAfter.setState(new Map(), true);
    useAuthStore.getState().setSignedOut();
  });
  useSetupAfter.setState(new Map(), true);
  const client = new QueryClient();
  const initialRow = sandboxSummaryFixture({
    id: "sbx-provenance",
    hostId: "provenance-box",
    state: "stopped",
    lastTransitionAt: 100,
  });
  const auth = {
    listSandboxes: (): Promise<SandboxListFetchResult> =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [initialRow] } }),
  };
  const own = sandboxListQueryOptions(auth, "user-a", true);
  await client.fetchQuery(own);
  const before = client.getQueryData(own.queryKey);
  if (before === null || before === undefined)
    throw new Error("expected cached list response before row answer");
  const sentAt = sandboxListReadSentAt(before);
  const sequence = sandboxListReadSequence(before);
  expect(sentAt).toEqual(expect.any(Number));
  expect(sequence).toBe(sandboxListReadBoundary());

  const verbRow = {
    ...initialRow,
    state: "awake" as const,
    guestConfigured: true,
    phase: "ready" as const,
    lastTransitionAt: 101,
  };
  await recordSandboxRowAnswer(client, own.queryKey, verbRow, () => true);

  const after = client.getQueryData(own.queryKey);
  if (after === null || after === undefined)
    throw new Error("expected cached list response after row answer");
  expect(after).not.toBe(before);
  expect(after.sandboxes).toEqual([verbRow]);
  expect(sandboxListReadSentAt(after)).toBe(sentAt);
  expect(sandboxListReadSequence(after)).toBe(sequence);
  // A verb's row answer carries the prior read's provenance without admitting setup.
  expect(setupFor("provenance-box")).toBeUndefined();
});

it("cancelling an in-flight list read via recordSandboxRowAnswer stops its late answer from recording setup evidence", async () => {
  onTestFinished(() => {
    useSetupAfter.setState(new Map(), true);
    useAuthStore.getState().setSignedOut();
  });
  useSetupAfter.setState(new Map(), true);
  const {
    id: userId,
    name,
    email,
  } = createAuthenticatedUserFixture(undefined).user;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: name ?? userId, email: email ?? "" },
      { userId, username: name ?? userId },
      [],
    );
  const client = new QueryClient();
  const initialRow = sandboxSummaryFixture({
    id: "sbx-cancel",
    hostId: "cancel-box",
    state: "stopped",
    lastTransitionAt: 10,
  });
  const held = Promise.withResolvers<SandboxListFetchResult>();
  let answer = (): Promise<SandboxListFetchResult> =>
    Promise.resolve({ kind: "ok", response: { sandboxes: [initialRow] } });
  const auth = { listSandboxes: () => answer() };
  const own = sandboxListQueryOptions(auth, userId, true);
  await client.fetchQuery(own);
  useSetupAfter.setState(new Map(), true);

  answer = () => held.promise;
  const inFlight = client
    .fetchQuery({ ...own, staleTime: 0 })
    .catch(() => undefined);

  const verbRow = {
    ...initialRow,
    state: "suspending" as const,
    lastTransitionAt: 20,
  };
  await recordSandboxRowAnswer(client, own.queryKey, verbRow, () => true);

  held.resolve({
    kind: "ok",
    response: {
      sandboxes: [
        {
          ...initialRow,
          state: "awake",
          guestConfigured: true,
          phase: "ready",
          lastTransitionAt: 15,
        },
      ],
    },
  });
  await inFlight;
  await Promise.resolve();
  await Promise.resolve();

  expect(client.getQueryData(own.queryKey)?.sandboxes).toEqual([verbRow]);
  expect(setupFor("cancel-box")).toBeUndefined();
});
