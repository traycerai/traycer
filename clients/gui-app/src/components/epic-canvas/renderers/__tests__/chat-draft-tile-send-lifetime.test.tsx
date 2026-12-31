import {
  transport,
  watchDestination,
  publishedTask,
} from "@/components/sandboxes/__tests__/send-destination-fixture";
import {
  bodySeam,
  locks,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
} from "./chat-draft-tile-test-support";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import * as remote from "@traycer-clients/shared/host-transport/remote/index";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { untilClockless } from "@/__tests__/until-clockless";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import * as drafts from "@/stores/task-bots/chat-draft-store";
import {
  recordListedSandboxStates,
  recordListedSandboxState,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { AuthService } from "@/lib/auth/auth-service";
import * as upload from "@/lib/composer/file-attachment-upload";

const hash = "a".repeat(64);
function withFile(text: string) {
  const attrs = {
    id: "notes",
    hash,
    fileName: "notes.txt",
    mediaType: "text/plain",
    size: "5",
    uploadState: null,
  };
  return {
    type: "doc",
    content: [
      ...(doc(text).content ?? []),
      { type: "paragraph", content: [{ type: "fileAttachment", attrs }] },
    ],
  };
}
const target = "draft-destination";
const waking = sandboxSummaryFixture({ hostId: target, state: "resuming" });
beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

async function pressWithFile(holdSave: boolean) {
  const saved = useListedSandboxStatesStore.getState();
  const save = Promise.withResolvers<void>();
  const files = Promise.withResolvers<void>();
  const started = vi.fn();
  onTestFinished(() => {
    save.resolve();
    files.resolve();
    vi.restoreAllMocks();
    useListedSandboxStatesStore.setState(saved, true);
  });
  vi.spyOn(upload, "readFileBytes").mockImplementation(async () => {
    started();
    await files.promise;
    throw new Error("file read ended");
  });
  // The test supplies the ordinary list and lifecycle updates below. Keep the
  // rig's profile-only fetch from clearing them during the async save.
  vi.spyOn(AuthService.prototype, "listSandboxes").mockImplementation(
    async () => {
      await files.promise;
      return { kind: "ok" as const, response: { sandboxes: [] } };
    },
  );
  const rig = await mountDraftTileRig({
    thread: null,
    rows: [],
    remoteHosts: [
      {
        ...sandboxHostEntry(target, null),
        version: MINIMUM_HOST_VERSION,
        owner: { kind: "user", id: USER },
      },
    ],
    prepareDraft: async (created) => {
      publishedTask(EPIC, USER);
      await drafts.editChatDraft(created, {
        content: withFile("send it"),
        files: [
          {
            fileName: "notes.txt",
            hash,
            mediaType: "text/plain",
            file: new File(["notes"], "notes.txt"),
          },
        ],
      });
      await drafts.setChatDraftHost(created, target, "person");
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(target, CLAUDE_SETTINGS, 1);
    },
    handlers: {
      ...claudeCatalog([CLAUDE_SETTINGS.model], []),
      "drafts.findFiles": () => ({ missing: [hash], unread: [] }),
    },
  });
  await untilClockless(() => bodySeam.latestProps?.canSubmit === true);
  recordNegotiatedStreamMethodVersions(
    target,
    new Map([["epic.status.subscribe", { major: 1, minor: 3 }]]),
  );
  vi.spyOn(remote, "hasReadyRemoteSession").mockImplementation(
    (id) => id === target,
  );
  watchDestination(rig.directory, USER);
  act(() => recordListedSandboxStates([waking]));
  const edit = drafts.editChatDraft;
  const saving = vi
    .spyOn(drafts, "editChatDraft")
    .mockImplementation(async (draft, patch) => {
      await save.promise;
      await edit(draft, patch);
    });
  if (holdSave)
    act(() =>
      bodySeam.latestProps?.onDocumentChange(withFile("local edit"), {
        from: 1,
        to: 1,
      }),
    );
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  if (holdSave)
    await untilClockless(
      () =>
        saving.mock.calls.length === 1 &&
        locks?.heldNames().includes(rig.draft.id) === true,
    );
  else await untilClockless(() => started.mock.calls.length === 1);
  await vi.dynamicImportSettled();
  return { save, started, draft: rig.draft };
}

it.each(["Stop", "obsolete attempt"])(
  "spends no connection or status request on %s during a held save",
  async (reason) => {
    const { save, started, draft } = await pressWithFile(true);
    if (reason === "Stop")
      act(() => recordListedSandboxState({ ...waking, state: "stopping" }));
    else
      await act(async () => {
        await drafts.changeChatDraft(draft, (row) => ({
          ...row,
          attempt: row.attempt + 1,
        }));
      });
    act(() => save.resolve());
    if (reason === "Stop")
      await untilClockless(() => started.mock.calls.length === 1);
    else await screen.findByText("Couldn't confirm the send. Try again.");
    await vi.dynamicImportSettled();
    expect.soft(transport.start).not.toHaveBeenCalled();
    expect(transport.open).not.toHaveBeenCalled();
  },
);

it.each(["Stop", "freeze", "failed", "target change", "tile close"])(
  "releases the destination during file preparation on %s",
  async (reason) => {
    const { draft } = await pressWithFile(false);
    await untilClockless(() => transport.open.mock.calls.length > 0);
    const moving = reason === "Stop" ? "stopping" : "resuming";
    expect(transport.start).toHaveBeenCalledExactlyOnceWith(target);
    expect(transport.open).toHaveBeenCalledExactlyOnceWith(target);
    expect(transport.close).not.toHaveBeenCalled();
    expect(transport.closeStatus).not.toHaveBeenCalled();
    if (reason === "target change")
      await act(async () => {
        await drafts.setChatDraftHost(draft, HOST, "person");
      });
    else if (reason === "tile close") cleanup();
    else
      act(() =>
        recordListedSandboxState({
          ...waking,
          state: reason === "failed" ? "failed" : moving,
          frozen: reason === "freeze",
        }),
      );
    expect.soft(transport.close).toHaveBeenCalledExactlyOnceWith(target);
    expect(transport.closeStatus).toHaveBeenCalledOnce();
  },
);
