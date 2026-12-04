/**
 * Pins where a file tree may offer Download: the shell has to be able to move
 * a staged item where the user picks, this machine's host has to run copy
 * jobs, and a tree on ANOTHER machine needs that machine to serve the legs the
 * local host pulls through. A tree on this machine needs no second host.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ILocalPathSaveHost } from "@traycer-clients/shared/platform/runner-host";
import { useWorkspacePathDownloadAvailability } from "../use-workspace-path-download-mutation";

const LOCAL_HOST = "host-local";
const REMOTE_HOST = "host-remote";

const LOCAL_PATH_SAVE: ILocalPathSaveHost = {
  chooseTarget: () => Promise.resolve(null),
  commit: () => Promise.resolve({ name: "saved", path: null }),
  discard: () => Promise.resolve(),
};

const state = vi.hoisted(() => ({
  localPathSave: null as ILocalPathSaveHost | null,
  localHostId: null as string | null,
  /** `hostId:method` pairs the handshakes advertised. */
  supported: new Set<string>(),
}));

vi.mock("@/hooks/files/use-file-save-host", () => ({
  useFileSaveHost: () => ({ localPathSave: state.localPathSave }),
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => state.localHostId,
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (hostId: string | null, method: string) =>
    hostId !== null && state.supported.has(`${hostId}:${method}`),
}));

function available(hostId: string | null): boolean {
  return renderHook(() => useWorkspacePathDownloadAvailability(hostId)).result
    .current;
}

describe("useWorkspacePathDownloadAvailability", () => {
  beforeEach(() => {
    state.localPathSave = LOCAL_PATH_SAVE;
    state.localHostId = LOCAL_HOST;
    state.supported = new Set([
      `${LOCAL_HOST}:host.fileCopy.start`,
      `${LOCAL_HOST}:host.resolveRepoPaths`,
      `${REMOTE_HOST}:host.fileTransfer.open`,
    ]);
  });

  it("offers Download for a tree on another machine that serves transfers", () => {
    expect(available(REMOTE_HOST)).toBe(true);
  });

  it("offers Download for a tree on this machine without asking a second host", () => {
    state.supported.delete(`${REMOTE_HOST}:host.fileTransfer.open`);

    expect(available(LOCAL_HOST)).toBe(true);
  });

  it("withholds Download from a remote tree whose host cannot serve transfers", () => {
    state.supported.delete(`${REMOTE_HOST}:host.fileTransfer.open`);

    expect(available(REMOTE_HOST)).toBe(false);
  });

  it("withholds Download when this machine's host cannot run copy jobs", () => {
    state.supported.delete(`${LOCAL_HOST}:host.fileCopy.start`);

    expect(available(REMOTE_HOST)).toBe(false);
  });

  it("withholds Download on a shell that cannot keep a staged item, or has no host of its own", () => {
    state.localPathSave = null;
    expect(available(REMOTE_HOST)).toBe(false);

    state.localPathSave = LOCAL_PATH_SAVE;
    state.localHostId = null;
    expect(available(REMOTE_HOST)).toBe(false);
  });

  it("withholds Download from a tree with no host", () => {
    expect(available(null)).toBe(false);
  });
});
