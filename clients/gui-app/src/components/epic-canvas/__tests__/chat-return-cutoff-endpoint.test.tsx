import { it, vi } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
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
  const writtenAt = chat.deadline - 61000;
  Object.defineProperty(MOCK_HOST_DIRECTORY, "localEndpointSince", {
    get: () => writtenAt + 1,
    configurable: true,
  });
  required(chat.handle.primarySend).writtenAt = writtenAt;
  await chat.content("Draining", true);
  await chat.expire();
  chat.released();
});
