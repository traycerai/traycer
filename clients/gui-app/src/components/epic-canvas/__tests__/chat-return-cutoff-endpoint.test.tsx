import { it, vi, expect } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  localEndpoint,
  retainReader,
  openReturningChat,
} from "./chat-return-cutoff-support";
import {
  MOCK_HOST_DIRECTORY,
  publishPoolDirectoryChange,
  HOST_ID,
} from "./chat-tile-test-support";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
installCutoff();
it.each(["before", "after"])(
  "a PID change %s expiry retires a draining reader even with a ready lease",
  async (order) => {
    const chat = await openReturningChat();
    await chat.content("Recovered", true);
    if (order === "after") await chat.expire();
    act(() => chat.replace());
    if (order === "before") await chat.expire();
    chat.released();
  },
);
it("rejects a transient loss of locality with unchanged final rows", async () => {
  const chat = await retainReader();
  act(() => {
    const local = vi
      .spyOn(MOCK_HOST_DIRECTORY, "getLocalHostId")
      .mockReturnValue("different");
    publishPoolDirectoryChange();
    local.mockRestore();
    publishPoolDirectoryChange();
  });
  chat.released();
});
it("ends on instance replacement without a directory change", async () => {
  processReleasedHosts.observeInstance(HOST_ID, "first");
  const chat = await retainReader();
  await act(async () => {
    await new Promise<void>((resolve) => {
      const stop = processReleasedHosts.subscribeInstanceChange(HOST_ID, () => {
        stop();
        resolve();
      });
      processReleasedHosts.observeInstance(HOST_ID, "second");
    });
  });
  chat.released();
});

it("rejects an old primary whose first answer arrives after a PID replacement", async () => {
  const chat = await openReturningChat();
  const generation = chat.service.localChatFacts(
    HOST_ID,
    Date.now(),
  ).endpointSeq;
  expect(generation).toBeGreaterThan(0);
  chat.time.mockReturnValue(required(chat.handle.primarySend?.writtenAt) + 1);
  act(chat.replace);
  expect(chat.service.localChatFacts(HOST_ID, Date.now()).endpointSeq).toBe(
    Number(generation) + 1,
  );
  await chat.content("Draining", true);
  await chat.expire();
  chat.released();
});

it("a PID replacement before the answer invalidates the write even if the clock moved back", async () => {
  const chat = await openReturningChat();
  const written = required(chat.handle.primarySend?.writtenAt);
  chat.time.mockReturnValue(written - 1);
  act(chat.replace);
  expect(chat.service.localChatFacts(HOST_ID, written).endpointAgeMs).toBe(1);
  await chat.content("Draining", true);
  await chat.expire();
  chat.released();
});

it("a new directory cannot inherit a write at the same endpoint sequence", async () => {
  const chat = await openReturningChat();
  const next = await localEndpoint();
  act(next.replace);
  expect(next.service.localChatFacts(HOST_ID, Date.now()).endpointSeq).toBe(
    chat.service.localChatFacts(HOST_ID, Date.now()).endpointSeq,
  );
  expect(next.service.localEndpointToken).not.toBe(
    chat.service.localEndpointToken,
  );
  await chat.content("Draining", true);
  await chat.expire();
  chat.released();
});

it("a lost write token ends retention even when the directory never changes", async () => {
  const chat = await retainReader();
  const send = required(chat.handle.primarySend);
  expect(send.localEndpointToken).toBeDefined();
  act(() => {
    send.localEndpointToken = undefined;
    publishPoolDirectoryChange();
  });
  chat.released();
});
