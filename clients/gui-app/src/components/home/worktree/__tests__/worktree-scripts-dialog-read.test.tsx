import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { WorktreeGetRepoScriptsResponse } from "@traycer/protocol/host/worktree-schemas";
import {
  WorktreeScriptsDialog,
  type WorktreeScriptsContext,
} from "@/components/home/worktree/worktree-scripts-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

const HOST = "host-a";
const WORKSPACE = "/tmp/a";

const script = (command: string) => ({
  default: command,
  macos: null,
  windows: null,
  linux: null,
});
const answer = (command: string): WorktreeGetRepoScriptsResponse => ({
  scripts: { setup: script(command), teardown: script("") },
});

/** Mounts Local's window, closed, over a host that reads the scripts. */
function mountWindow() {
  const read = vi.fn<() => Promise<WorktreeGetRepoScriptsResponse>>();
  recordNegotiatedHostManifest(HOST, {
    "worktree.getRepoScripts": { major: 1, minor: 0 },
  });
  const { client } = buildEnvironmentClient({
    hostId: HOST,
    handlers: { "worktree.getRepoScripts": () => read() },
  });
  const context: WorktreeScriptsContext = {
    epicId: "",
    ownerId: null,
    ownerKind: null,
    binding: null,
    stagingKey: { surface: "landing", hostId: HOST, draftId: null },
    hostClient: client,
    regenerateBranchNameForWorkspace: () => null,
  };
  function Opener() {
    const [open, setOpen] = useState(false);
    return (
      <TooltipProvider>
        <button onClick={() => setOpen(true)}>Open</button>
        <WorktreeScriptsDialog
          open={open}
          onOpenChange={setOpen}
          target={{
            workspacePath: WORKSPACE,
            summary: {
              workspacePath: WORKSPACE,
              isGitRepo: false,
              repoIdentifier: null,
              mainBranch: "main",
              worktrees: [],
              scripts: null,
              repoBranchPrefix: { status: "absent" },
              resolvedAt: 1,
            },
          }}
          context={context}
        />
      </TooltipProvider>
    );
  }
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <Opener />
    </QueryClientProvider>,
  );
  return read;
}

const openWindow = () => fireEvent.click(screen.getByText("Open"));
const closeWindow = () =>
  fireEvent.click(screen.getByText("Close", { selector: "button" }));
const setup = () =>
  screen.getByLabelText<HTMLTextAreaElement>("Setup script (Default)");

beforeEach(() => {
  useWorktreeIntentStagingStore.setState({ intentByKey: {} });
});
afterEach(() => {
  cleanup();
});

describe("opening the scripts window", () => {
  it("reads the file again each time", async () => {
    const read = mountWindow();
    const second = Promise.withResolvers<WorktreeGetRepoScriptsResponse>();
    read
      .mockResolvedValueOnce(answer("first"))
      .mockReturnValueOnce(second.promise);
    openWindow();
    await waitFor(() => expect(setup().value).toBe("first"));
    closeWindow();
    openWindow();
    // Nothing of the earlier opening shows while the new read is under way.
    expect(screen.getByRole("status").textContent).toContain("Loading scripts");
    await act(async () => {
      second.resolve(answer("second"));
      await second.promise;
    });
    await waitFor(() => expect(setup().value).toBe("second"));
  });

  it("shows the note on the first failure, without asking again", async () => {
    const read = mountWindow();
    read.mockRejectedValue(new Error("unreadable"));
    openWindow();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't load this folder's scripts.",
    );
    expect(read).toHaveBeenCalledTimes(1);
  });
});
