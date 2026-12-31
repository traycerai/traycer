import { it, expect, vi } from "vitest";
import { act } from "@testing-library/react";
import {
  observeSelection,
  installCutoff,
  required,
} from "./chat-return-cutoff-support";
import { CHAT_ARTIFACT, EPIC_ID, HOST_ID } from "./chat-tile-test-support";

installCutoff();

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
