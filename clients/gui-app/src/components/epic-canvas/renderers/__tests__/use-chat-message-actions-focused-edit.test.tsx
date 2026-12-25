import { useReducer, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    () => {
      const [ui, dispatchUi] = useReducer(chatTileUiReducer, {
        ...createInitialChatTileUiState(),
        inlineEdit: editOf("edited"),
      });
      return useChatMessageActions({
        ...input,
        dispatchUi,
        activeInlineEdit: ui.inlineEdit,
        revertOnEditOpen: ui.revertOnEditOpen,
        revertOnEditRevertArtifacts: ui.revertOnEditRevertArtifacts,
      });
    },
    { wrapper },
  );
  const editing = () => {
    const actions = view.result.current.messageActionsFor(rowFor("edited"));
    if (actions?.type !== "user") throw new Error("Expected user actions");
    return actions.editing;
  };
  const save = (): void => {
    act(() => editing()?.onSubmit());
  };
  const load = (): void => {
    const steps = detailedLoadOf(script, null);
    act(() => detailed.show(steps.tail));
    act(() => detailed.show(steps.indexed));
    act(() => detailed.show(steps.loaded));
  };
  const question = () => view.result.current.revertOnEdit;
  return { editUserMessage, editing, save, load, question };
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

  it("sends the text typed while it waited", () => {
    const edit = focusedEdit(NO_FILES);
    const typed: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "typed later" }] },
      ],
    };

    edit.save();
    act(() => edit.editing()?.onSnapshot(typed, { from: 1, to: 1 }));
    edit.load();

    expect(edit.editUserMessage).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(edit.editUserMessage.mock.calls[0][0].content),
    ).toContain("typed later");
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

  it("sends once for the account that presses again after a change", async () => {
    const edit = focusedEdit(NO_FILES);

    edit.save();
    await act(() => signIn.switchTo("user-b"));
    edit.save();
    edit.load();

    expect(edit.editUserMessage).toHaveBeenCalledTimes(1);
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
    const supply = vi.fn<ChatFilesSupply>(async (content, press) => {
      const outcome = await computer.supply(content, press);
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
