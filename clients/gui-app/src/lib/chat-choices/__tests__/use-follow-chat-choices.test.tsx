import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ChatChoicesRig } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import {
  choicesAnswer,
  makeRig,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { useFollowChatChoices } from "@/lib/chat-choices/use-follow-chat-choices";

interface StreamBinding {
  readonly transportKey: string;
  readonly client: {
    subscribeAvailabilityRecovered(
      listener: (kind: "reconnect") => void,
    ): () => void;
  };
  readonly pin: () => void;
  readonly unpin: () => void;
}

const hooks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  binding: null as StreamBinding | null,
  hostId: "",
  epicId: "",
  supports: false,
  session: "session-1",
  person: "choices-person",
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => hooks.person,
  readCloudChatViewerId: () => hooks.person,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => hooks.client,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => hooks.hostId,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({}),
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: () => hooks.binding,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => hooks.supports,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (
    select: (state: {
      readonly epicId: string;
      readonly ingestFenceIdentity: string;
    }) => unknown,
  ) => select({ epicId: hooks.epicId, ingestFenceIdentity: hooks.session }),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => ({}),
}));

function wrapper(
  queryClient: QueryClient,
): (props: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function makeBinding(): { readonly binding: StreamBinding; reconnect(): void } {
  let listener: ((kind: "reconnect") => void) | null = null;
  const binding: StreamBinding = {
    transportKey: "hook-binding",
    client: {
      subscribeAvailabilityRecovered: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    },
    pin: () => undefined,
    unpin: () => undefined,
  };
  return { binding, reconnect: () => listener?.("reconnect") };
}

function setup(rig: ChatChoicesRig): QueryClient {
  hooks.client = rig.way.client;
  hooks.hostId = rig.way.hostId;
  hooks.epicId = rig.way.epicId;
  hooks.supports = true;
  hooks.binding = null;
  hooks.session = "session-1";
  hooks.person = "choices-person";
  return new QueryClient();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  hooks.client = null;
  hooks.binding = null;
  hooks.hostId = "";
  hooks.epicId = "";
  hooks.supports = false;
  hooks.person = "choices-person";
  useChatChoicesStore.setState({ tasks: new Map() });
});

describe("useFollowChatChoices", () => {
  it("waits for a stream binding, reads once it arrives, and reads again on reconnect without polling", async () => {
    const rig = makeRig("hook-binding-arrives");
    const queryClient = setup(rig);
    let often = true;
    const view = renderHook(() => useFollowChatChoices(often), {
      wrapper: wrapper(queryClient),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(rig.requests).toEqual([]);

    const stream = makeBinding();
    act(() => {
      hooks.binding = stream.binding;
      often = false;
      view.rerender();
    });
    const first = await rig.next();
    expect(first.request).toEqual({ kind: "read", epicId: rig.way.epicId });
    rig.respond(0, choicesAnswer("r1", [], true));

    act(() => {
      stream.reconnect();
    });
    const second = await rig.next();
    expect(second.request).toEqual({ kind: "read", epicId: rig.way.epicId });
    rig.respond(1, choicesAnswer("r2", [], true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(rig.requests).toEqual([
      { kind: "read", epicId: rig.way.epicId },
      { kind: "read", epicId: rig.way.epicId },
    ]);

    view.unmount();
    act(() => {
      stream.reconnect();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(rig.requests).toEqual([
      { kind: "read", epicId: rig.way.epicId },
      { kind: "read", epicId: rig.way.epicId },
    ]);
  });

  it("does not read without method support, then reads after support appears", async () => {
    const rig = makeRig("hook-method-arrives");
    const queryClient = setup(rig);
    hooks.supports = false;
    const stream = makeBinding();
    hooks.binding = stream.binding;
    const view = renderHook(() => useFollowChatChoices(true), {
      wrapper: wrapper(queryClient),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(rig.requests).toEqual([]);

    act(() => {
      hooks.supports = true;
      view.rerender();
    });
    const read = await rig.next();
    expect(read.request).toEqual({ kind: "read", epicId: rig.way.epicId });
    rig.respond(0, choicesAnswer("supported", [], true));
    view.unmount();
  });

  it("reads once when the task session changes and once when the person changes", async () => {
    const rig = makeRig("hook-identity-changes");
    const queryClient = setup(rig);
    hooks.binding = makeBinding().binding;
    const view = renderHook(() => useFollowChatChoices(false), {
      wrapper: wrapper(queryClient),
    });
    await rig.next();
    rig.respond(0, choicesAnswer("r1", [], true));

    act(() => {
      hooks.session = "session-2";
      view.rerender();
    });
    await rig.next();
    rig.respond(1, choicesAnswer("r2", [], true));

    act(() => {
      hooks.person = "another-person";
      view.rerender();
    });
    await rig.next();
    rig.respond(2, choicesAnswer("r3", [], true));
    expect(rig.requests).toEqual([
      { kind: "read", epicId: rig.way.epicId },
      { kind: "read", epicId: rig.way.epicId },
      { kind: "read", epicId: rig.way.epicId },
    ]);
    view.unmount();
  });

  it("polls every five seconds when often and stops polling after unmount", async () => {
    const rig = makeRig("hook-often-polls");
    const queryClient = setup(rig);
    hooks.binding = makeBinding().binding;
    const view = renderHook(() => useFollowChatChoices(true), {
      wrapper: wrapper(queryClient),
    });
    await rig.next();
    rig.respond(0, choicesAnswer("r1", [], true));
    await vi.advanceTimersByTimeAsync(5_000);
    await rig.next();
    rig.respond(1, choicesAnswer("r2", [], true));
    view.unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rig.requests).toEqual([
      { kind: "read", epicId: rig.way.epicId },
      { kind: "read", epicId: rig.way.epicId },
    ]);
  });
});
