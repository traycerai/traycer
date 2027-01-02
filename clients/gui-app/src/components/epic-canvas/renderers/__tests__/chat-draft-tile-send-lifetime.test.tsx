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
import { act, fireEvent, screen } from "@testing-library/react";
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

// SHA-256 of the five bytes in notes.txt.
const hash = "ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309";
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

async function observeTransport() {
  await vi.dynamicImportSettled();
  // The longer hold is the connection (360 s). Status has a 30 s limit.
  await act(() => vi.advanceTimersByTimeAsync(360_001));
  await vi.dynamicImportSettled();
  expect.soft(transport.start).not.toHaveBeenCalled();
  expect(transport.open).not.toHaveBeenCalled();
}

async function pressWithFile(holdSave: boolean, read: "success" | "failure") {
  let stored = false;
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
    if (read === "failure") throw new Error("file read ended");
    return new TextEncoder().encode("notes");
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
      publishedTask(EPIC, USER, HOST);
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
      "drafts.findFiles": () => ({ missing: stored ? [] : [hash], unread: [] }),
      "drafts.putBlob": () => {
        stored = true;
        return { ok: true };
      },
      "epic.createChat": ({ chatId }) => ({ chatId, resolution: "created" }),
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
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  if (holdSave)
    await untilClockless(
      () =>
        saving.mock.calls.length === 1 &&
        locks?.heldNames().includes(rig.draft.id) === true,
    );
  else await untilClockless(() => started.mock.calls.length === 1);
  await vi.dynamicImportSettled();
  return { save, files, started, draft: rig.draft, messenger: rig.messenger };
}

it.each(["Stop", "obsolete attempt"])(
  "spends no connection or status request on %s during a held save",
  async (reason) => {
    const { save, started, draft } = await pressWithFile(true, "failure");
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
    else
      await untilClockless(
        () =>
          screen.queryByText("Couldn't confirm the send. Try again.") !== null,
      );
    await observeTransport();
  },
);

it.each(["success", "failure"] as const)(
  "never starts speculative transport with an unchanged destination and file read %s",
  async (read) => {
    const { draft, files, messenger } = await pressWithFile(false, read);
    act(() => files.resolve());
    await untilClockless(() => locks?.heldNames().includes(draft.id) === false);
    await observeTransport();
    expect(
      messenger.calls
        .map(({ method }) => method)
        .filter(
          (method) =>
            method === "drafts.putBlob" || method === "epic.createChat",
        ),
    ).toEqual(read === "success" ? ["drafts.putBlob", "epic.createChat"] : []);
  },
);

it.each([
  { reason: "Stop then omission", read: "success" },
  { reason: "target round trip", read: "success" },
  { reason: "Stop then omission", read: "failure" },
  { reason: "target round trip", read: "failure" },
] as const)(
  "starts no speculative transport through $reason and file read $read",
  async ({ reason, read }) => {
    const { draft, files, messenger } = await pressWithFile(false, read);
    const held = () => locks?.heldNames().includes(draft.id);
    expect(held()).toBe(true);
    if (reason === "Stop then omission") {
      act(() => recordListedSandboxState({ ...waking, state: "stopping" }));
      act(() => recordListedSandboxStates([]));
    } else {
      await act(async () => {
        await drafts.setChatDraftHost(draft, HOST, "person");
      });
      await act(async () => {
        await drafts.setChatDraftHost(draft, target, "person");
      });
    }
    await observeTransport();
    expect(held()).toBe(true);
    act(() => files.resolve());
    await untilClockless(() => held() === false);
    await observeTransport();
    const methods = messenger.calls.map(({ method }) => method);
    expect(methods.includes("drafts.putBlob")).toBe(read === "success");
    expect(methods.includes("epic.createChat")).toBe(
      read === "success" && reason === "Stop then omission",
    );
  },
);
