import { it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import {
  installCutoff,
  openReturningChat,
  required,
} from "./chat-return-cutoff-support";
import { CHAT_ARTIFACT, EPIC_ID, HOST_ID } from "./chat-tile-test-support";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useRecoveredLocalReader } from "../renderers/use-recovered-local-reader";

installCutoff();

// A keyed tile remount or parking can release the registry entry independently.
// Exercise the real hook with the same live primary while varying one input.
const initial = {
  tile: CHAT_ARTIFACT.instanceId,
  owner: "owner-1",
  parked: false,
  dropHeld: false,
};
async function observeSelection(scope: "current" | "stale") {
  const chat = await openReturningChat();
  await chat.content("Recovered", true);
  const task = required(getOpenEpicRegistry().peek(EPIC_ID));
  const registry = getChatSessionRegistry();
  const key = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID };
  const binding = {
    handle: chat.handle,
    servingHostId: HOST_ID,
    address: key.chatId,
    scopeKey: required(registry.peekScopeKey(EPIC_ID, key.chatId, HOST_ID)),
  };
  if (scope === "stale") binding.scopeKey = "previous-" + binding.scopeKey;
  const observer = renderHook(
    (input: typeof initial) => {
      const reader = useRecoveredLocalReader(key, input.tile, input.owner, {
        parked: input.parked,
        dropHeld: input.dropHeld,
        peer: "holding",
      });
      useLayoutEffect(() => reader.remember(binding));
      return reader.continued;
    },
    {
      initialProps: initial,
      wrapper: ({ children }: { children: ReactNode }) => (
        <EpicSessionContext value={task}>{children}</EpicSessionContext>
      ),
    },
  );
  await chat.expire();
  expect(observer.result.current).toBe(scope === "current");
  return { chat, observer, registry };
}

it.each(["tile", "owner", "parked", "dropHeld"] as const)(
  "a change to %s alone retires continuation before the binding changes",
  async (input) => {
    const { chat, observer } = await observeSelection("current");
    observer.rerender({
      ...initial,
      [input]: input === "tile" || input === "owner" ? "another" : true,
    });
    expect(observer.result.current).toBe(false);
    observer.rerender(initial);
    expect(observer.result.current).toBe(false);
    chat.check();
  },
);

it("registry release invalidates the selected reader without a prop change", async () => {
  const { observer, registry } = await observeSelection("current");
  act(() => registry.forceRelease(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID));
  expect(observer.result.current).toBe(false);
});

it("the right primary under a stale selection scope cannot continue", async () => {
  const { chat } = await observeSelection("stale");
  chat.check();
});

// A force release also closes the primary. Deliver just a temporary registry
// scope change to check the subscription independently of stream state.
it("a registry notification invalidates a scope restored before render", async () => {
  const { observer, registry, chat } = await observeSelection("current");
  const scope = required(
    registry.peekScopeKey(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID),
  );
  const announce = () =>
    registry.announcePoolLeaseTakeover(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
      chat.handle,
    );
  act(() => {
    const changed = vi
      .spyOn(registry, "peekScopeKey")
      .mockReturnValue("replacement-" + scope);
    try {
      announce();
    } finally {
      changed.mockRestore();
    }
    announce();
  });
  expect(observer.result.current).toBe(false);
  chat.released();
});
