import { useReducer, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type { ChatFilesSupply } from "@/hooks/composer/use-supply-message-files";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  changedArtifact,
  detailedBeside,
  detailedLoadOf,
  focusedWindowOf,
  replied,
  said,
  type ChatScript,
  type DetailedBeside,
} from "@/lib/chat/__tests__/focused-and-detailed-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
  fileComputer,
  type DeviceFile,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
import { heldComposerContents } from "@/lib/composer/composer-content-image-roots";
import { messageFiles } from "@/lib/composer/message-files";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  editOf,
  fakeChatActions,
  inputWith,
  rowFor,
} from "./use-chat-message-actions-fixtures";

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

const FILES_CHANGED: ChatScript = {
  messages: [said("first", 1), said("edited", 2), replied("edited", 3)],
  events: [changedArtifact("edited", "plan")],
  drawn: ["first", "edited"],
};

const NO_FILES: ChatScript = { ...FILES_CHANGED, events: [] };

let detailed: DetailedBeside;
let signIn: RealSignInBinding;

beforeEach(async () => {
  detailed = detailedBeside();
  signIn = await createRealSignInBinding();
});

afterEach(() => {
  detailed.dispose();
  signIn.dispose();
  useAuthStore.getState().setSignedOut();
});

const queryClient = new QueryClient();

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={signIn.runnerHost}>
        <HostRuntimeContext.Provider value={signIn.binding}>
          <TabHostProvider hostId="host-1">{children}</TabHostProvider>
        </HostRuntimeContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

/** What the tile says of an edit's Save. */
interface SaveGate {
  readonly canModifyMessages: boolean;
  readonly sendWaits: boolean;
}

const SENDS: SaveGate = { canModifyMessages: true, sendWaits: false };
const AGENT_INSTALLING: SaveGate = { ...SENDS, sendWaits: true };
const TURN_RUNS: SaveGate = { ...SENDS, canModifyMessages: false };

/** An open edit of `edited`, over the tile's own UI state. */
function openEdit(
  script: ChatScript,
  window: TranscriptWindow,
  supplyFiles: ChatFilesSupply,
) {
  const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
  const records = hydratedRecords(window);
  const input = inputWith({
    messages: records.messages,
    events: records.events,
    transcriptWindow: window,
    transcripts: detailed.views,
    chatActions: fakeChatActions(editUserMessage),
    supplyFiles,
  });
  const view = renderHook(
    (gate: SaveGate) => {
      const [ui, dispatchUi] = useReducer(chatTileUiReducer, {
        ...createInitialChatTileUiState(),
        inlineEdit: editOf("edited"),
      });
      return useChatMessageActions({
        ...input,
        ...gate,
        sendWaitsRefusal: () =>
          gate.sendWaits ? "Preparing Codex… 40%" : null,
        dispatchUi,
        activeInlineEdit: ui.inlineEdit,
        revertOnEditOpen: ui.revertOnEditOpen,
        revertOnEditRevertArtifacts: ui.revertOnEditRevertArtifacts,
      });
    },
    { wrapper, initialProps: SENDS },
  );
  const actionsOnEdited = () => {
    const actions = view.result.current.messageActionsFor(rowFor("edited"));
    if (actions?.type !== "user") throw new Error("Expected user actions");
    return actions;
  };
  const editing = () => actionsOnEdited().editing;
  const reopen = (): void => {
    act(() => actionsOnEdited().onEdit?.());
  };
  const save = (): void => {
    act(() => editing()?.onSubmit());
  };
  const type = (text: string): void => {
    const typed: JsonContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    };
    act(() => editing()?.onSnapshot(typed, { from: 1, to: 1 }));
  };
  const sentTexts = (): ReadonlyArray<string> =>
    editUserMessage.mock.calls.map(([sent]) => JSON.stringify(sent.content));
  const load = (): void => {
    const steps = detailedLoadOf(script, null);
    act(() => detailed.show(steps.tail));
    act(() => detailed.show(steps.indexed));
    act(() => detailed.show(steps.loaded));
  };
  const question = () => view.result.current.revertOnEdit;
  return {
    editUserMessage,
    editing,
    reopen,
    save,
    type,
    sentTexts,
    load,
    question,
    tileSays: view.rerender,
  };
}

function focusedEdit(script: ChatScript) {
  return openEdit(script, focusedWindowOf(script), supplyWithNoComputer);
}

describe("saving an edit from the Focused view", () => {
  it("asks what the Detailed view asks, with the same count", () => {
    const onDetailed = openEdit(
      FILES_CHANGED,
      detailedLoadOf(FILES_CHANGED, null).loaded,
      supplyWithNoComputer,
    );
    onDetailed.save();
    const expected = {
      open: onDetailed.question().open,
      artifacts: onDetailed.question().artifactCount,
    };

    const onFocused = focusedEdit(FILES_CHANGED);
    onFocused.load();
    onFocused.save();

    expect({
      open: onFocused.question().open,
      artifacts: onFocused.question().artifactCount,
    }).toEqual(expected);
    expect(onFocused.editUserMessage).not.toHaveBeenCalled();
  });
});

describe("Save pressed while Detailed's rows are on their way", () => {
  it("drops the pending save when a turn starts and finishes before the rows arrive", () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    edit.tileSays(TURN_RUNS);
    edit.tileSays(SENDS);
    edit.load();

    expect(edit.editUserMessage).not.toHaveBeenCalled();
    expect(edit.editing()).not.toBeNull();
  });

  it("sends and asks nothing, then asks with the count once they are in", () => {
    const edit = focusedEdit(FILES_CHANGED);

    edit.save();
    expect(edit.question().open).toBe(false);
    expect(edit.editUserMessage).not.toHaveBeenCalled();
    edit.load();

    expect(edit.question().open).toBe(true);
    expect(edit.question().artifactCount).toBe(1);
    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it("sends once when there is nothing to ask, however often it was pressed", () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    edit.save();
    expect(edit.editUserMessage).not.toHaveBeenCalled();
    edit.load();

    expect(edit.editUserMessage).toHaveBeenCalledTimes(1);
    expect(edit.question().open).toBe(false);
  });

  it("sends nothing once the person has typed on", () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    edit.type("typed later");
    edit.load();

    expect(edit.editUserMessage).not.toHaveBeenCalled();
    expect(edit.editing()).not.toBeNull();
  });

  it("sends the text of the last Save", () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    edit.type("typed later");
    edit.save();
    edit.load();

    expect(edit.sentTexts()).toEqual([expect.stringContaining("typed later")]);
  });

  it("sends and asks nothing once the edit is cancelled", () => {
    const edit = focusedEdit(FILES_CHANGED);

    edit.save();
    act(() => edit.editing()?.onCancel());
    edit.load();

    expect(edit.editing()).toBeNull();
    expect(edit.question().open).toBe(false);
    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it("sends nothing once another account signs in", async () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    await act(() => signIn.switchTo("user-b"));
    edit.load();

    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it.each([
    { owner: "has changed", team: { id: "team-1", name: "Team" }, sends: 0 },
    { owner: "is the same", team: null, sends: 1 },
  ])(
    "sends $sends edits when the computer's owner $owner by then",
    ({ team, sends }) => {
      onTestFinished(resetHostDirectoryRows);
      installHostDirectoryRows([sandboxHostEntry("host-1", null)]);
      const edit = focusedEdit(NO_FILES);

      edit.save();
      installHostDirectoryRows([sandboxHostEntry("host-1", team)]);
      edit.load();

      expect(edit.editUserMessage).toHaveBeenCalledTimes(sends);
      // The next press is for the owner there is now.
      edit.save();
      expect(edit.editUserMessage).toHaveBeenCalledTimes(sends + 1);
    },
  );

  it("sends once for the account that presses again after a change", async () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    await act(() => signIn.switchTo("user-b"));
    edit.save();
    edit.load();

    expect(edit.editUserMessage).toHaveBeenCalledTimes(1);
  });
});

describe("a waiting Save whose rows come in while the agent is being installed", () => {
  function heldForTheInstall(script: ChatScript) {
    const edit = focusedEdit(script);
    edit.save();
    edit.tileSays(AGENT_INSTALLING);
    edit.load();
    expect(edit.editUserMessage).not.toHaveBeenCalled();
    expect(edit.question().open).toBe(false);
    return edit;
  }

  it("sends once when the agent is installed", () => {
    const edit = heldForTheInstall(NO_FILES);

    edit.tileSays(SENDS);
    edit.tileSays(AGENT_INSTALLING);
    edit.tileSays(SENDS);

    expect(edit.editUserMessage).toHaveBeenCalledTimes(1);
  });

  it("asks its question when the agent is installed", () => {
    const edit = heldForTheInstall(FILES_CHANGED);

    edit.tileSays(SENDS);

    expect(edit.question().open).toBe(true);
    expect(edit.question().artifactCount).toBe(1);
    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it("sends nothing once the person has typed on, until Save is pressed again", () => {
    const edit = heldForTheInstall(NO_FILES);

    edit.type("half a sent");
    edit.tileSays(SENDS);
    expect(edit.editUserMessage).not.toHaveBeenCalled();
    expect(JSON.stringify(edit.editing()?.currentContent)).toContain(
      "half a sent",
    );
    edit.type("half a sentence, finished");
    edit.save();

    expect(edit.sentTexts()).toEqual([
      expect.stringContaining("half a sentence, finished"),
    ]);
  });

  it("sends nothing for an edit cancelled and opened again meanwhile", () => {
    const edit = heldForTheInstall(NO_FILES);

    act(() => edit.editing()?.onCancel());
    edit.reopen();
    edit.tileSays(SENDS);

    expect(edit.editing()).not.toBeNull();
    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it("sends nothing once another account signs in", async () => {
    const edit = heldForTheInstall(NO_FILES);

    await act(() => signIn.switchTo("user-b"));
    edit.tileSays(SENDS);

    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it("is given up when a turn starts, whose answer it would clear", () => {
    const edit = heldForTheInstall(NO_FILES);

    edit.tileSays(TURN_RUNS);
    edit.tileSays(SENDS);

    expect(edit.editing()).not.toBeNull();
    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });
});

describe("Save pressed on an edit with a file, while the rows are on their way", () => {
  /** An edit that names `file`, whose file step answers once `release` runs. */
  function editWithFile(file: DeviceFile) {
    const computer = fileComputer({
      hostId: "host-1",
      files: [file],
      held: [file],
    });
    const uploaded = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    const supply = vi.fn<ChatFilesSupply>(async (content, press, hostOwner) => {
      const outcome = await computer.supply(content, press, hostOwner);
      uploaded.resolve();
      await answered.promise;
      return outcome;
    });
    const edit = openEdit(NO_FILES, focusedWindowOf(NO_FILES), supply);
    act(() =>
      edit.editing()?.onSnapshot(docOfDeviceFiles([file]), { from: 1, to: 1 }),
    );
    /** Brings the rows in, and waits until the computer has the file. */
    const loadAndUpload = async (): Promise<void> => {
      edit.load();
      expect(supply).toHaveBeenCalledTimes(1);
      await uploaded.promise;
    };
    // The held content is let go of once the Save has ended, sent or not.
    const release = async (): Promise<void> => {
      await act(async () => {
        answered.resolve();
        await waitFor(() => expect(heldComposerContents()).toEqual([]));
      });
    };
    return { ...edit, supply, loadAndUpload, release };
  }

  it("waits for the rows, then for the file, and sends once", async () => {
    const file = await deviceFile("a.csv");
    const edit = editWithFile(file);

    edit.save();
    expect(edit.supply).not.toHaveBeenCalled();
    await edit.loadAndUpload();
    edit.save();
    expect(edit.editUserMessage).not.toHaveBeenCalled();
    await edit.release();

    expect(edit.supply).toHaveBeenCalledTimes(1);
    expect(edit.editUserMessage).toHaveBeenCalledTimes(1);
    expect(
      messageFiles(edit.editUserMessage.mock.calls[0][0].content).map(
        ({ hash }) => hash,
      ),
    ).toEqual([file.hash]);
  });

  it("sends nothing once the edit is cancelled during the wait for the file", async () => {
    const edit = editWithFile(await deviceFile("a.csv"));

    edit.save();
    await edit.loadAndUpload();
    act(() => edit.editing()?.onCancel());
    await edit.release();

    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });

  it("sends nothing once another account signs in during the wait for the file", async () => {
    const edit = editWithFile(await deviceFile("a.csv"));

    edit.save();
    await edit.loadAndUpload();
    await act(() => signIn.switchTo("user-b"));
    await edit.release();

    expect(edit.editUserMessage).not.toHaveBeenCalled();
  });
});
