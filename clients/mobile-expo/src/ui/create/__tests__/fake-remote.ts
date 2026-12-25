import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { vi } from "vitest";
import type { Remote } from "../creation";

/** A computer that answers what each test queues on `sendUnary`. */
export function fakeRemote(createMinor: number) {
  const sendUnary = vi.fn();
  const streamClient = new FakeStreamClient(true);
  const remote: Remote = {
    session: { sendUnary },
    streamClient,
    connection: {
      get: () => ({ state: "connected", since: 0, refusal: null }),
      subscribe: () => () => undefined,
      retry: () => undefined,
    },
    hostId: "host-1",
    userId: "user-1",
    signal: new AbortController().signal,
    unaryVersion: () => ({ major: 1, minor: createMinor }),
  };
  return { remote, sendUnary, streamClient };
}

export const noFolders = {
  workspaceFolders: [],
  worktreeIntent: null,
  workspaceMode: "folderless",
} as const;
