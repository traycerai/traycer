import { it, expect } from "vitest";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";
import {
  HOST_ID,
  MOCK_HOST_ENTRY,
  directoryListTestState,
  publishPoolDirectoryChange,
} from "./chat-tile-test-support";

installCutoff();

it("another window's session keeps the lease ready but cannot keep a lost primary", async () => {
  const chat = await retainReader();
  act(() => {
    chat.authority.connectOtherWindowFirst(HOST_ID);
    chat.lose();
  });
  expect(
    chat.authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
  ).toBe("ready");
  chat.released();
});

it("a booting endpoint cannot recover the same episode even when the row returns", async () => {
  const chat = await retainReader();
  act(() => {
    directoryListTestState.entries = [
      {
        ...MOCK_HOST_ENTRY,
        websocketUrl: null,
        transportDialability: "not-dialable",
      },
    ];
    publishPoolDirectoryChange();
    directoryListTestState.entries = [MOCK_HOST_ENTRY];
    publishPoolDirectoryChange();
  });
  chat.released();
});
