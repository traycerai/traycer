import { createRef, type RefObject } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatActiveTurn,
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { createComposerPickerStore } from "../picker/composer-picker-store";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  useChatComposerSubmit,
  type ChatComposerSubmitResult,
} from "../use-chat-composer-submit";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { toast } from "sonner";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { appLogger } from "@/lib/logger";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { Attachment } from "@/lib/composer/types";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { installBrowserDraftOwner } from "@/stores/home/__tests__/browser-draft-storage.fixture";
import { textDocument } from "@/stores/home/__tests__/sending-draft-fixture";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

/**
 * Drift-gating branch of `useChatComposerSubmit` (decision 6).
 *
 * A Mod-Enter that would steer opens the settings-conflict dialog when the
 * toolbar settings differ from the running turn on a turn-start-baked field
 * (model/harness/reasoning/tier/agent-mode/profile). permissionMode alone is
 * soft and must not open the dialog. Follows the harness style of
 * chat-composer-submit-gate.test.tsx.
 */

const DIRTY = textDocument("steer me");

const MATCHING_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: true,
  turnId: "turn-1",
  status: "running",
  harnessId: "claude",
  model: "claude-sonnet",
  reasoningEffort: "medium",
  serviceTier: null,
  profileId: null,
  userMessageId: "message-1",
  startedAt: 1,
  updatedAt: 1,
};

interface ChatComposerSubmitInput {
  readonly content: JsonContent;
  readonly contentText: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly settings: ChatRunSettings;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  readonly restartConfirmed: boolean;
}

function acceptSubmit(_input: ChatComposerSubmitInput): boolean {
  return true;
}

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({ drafts: {} });
  vi.restoreAllMocks();
  useSettingsStore.setState({ askBeforeEndingTurn: true });
});

describe("useChatComposerSubmit on a host that ends the turn for other settings", () => {
  function mountEndingHost() {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
      settingsEndTurn: true,
    });
    return { result, onSubmitMessage };
  }

  it("asks to end the turn, and sends after the turn on Wait", () => {
    const { result, onSubmitMessage } = mountEndingHost();

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(result.current.steerConflict).toMatchObject({
      open: true,
      runsNext: false,
      agentSwitch: null,
    });
    expect(result.current.steerConflict.onWait).not.toBeNull();

    act(() => {
      result.current.steerConflict.onWait?.();
    });

    const input = onSubmitMessage.mock.calls[0]?.[0];
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(input.deliveryPolicy).toBe("auto");
    expect(input.restartConfirmed).toBe(false);
    expect(result.current.steerConflict.open).toBe(false);
  });

  it("sends at once, ending the turn, once the person asked not to be asked", () => {
    useSettingsStore.setState({ askBeforeEndingTurn: false });
    const { result, onSubmitMessage } = mountEndingHost();

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    const input = onSubmitMessage.mock.calls[0]?.[0];
    expect(input.deliveryPolicy).toBe("after_safe_point");
    expect(input.restartConfirmed).toBe(true);
    expect(input.settings).toMatchObject({ model: "claude-opus" });
  });

  it("sends after the next safe point without asking when only an effort the turn switches to differs", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: {
        ...MATCHING_TURN,
        reasoningEffort: "low",
        midTurnSettings: { model: false, reasoningEffort: true },
      },
      onSubmitMessage,
      modelSlug: "claude-sonnet",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
      settingsEndTurn: true,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    const input = onSubmitMessage.mock.calls[0]?.[0];
    expect(input.deliveryPolicy).toBe("after_safe_point");
    expect(input.settings).toMatchObject({ reasoningEffort: "medium" });
  });

  it("still asks on a host that runs it after the turn, whatever the preference", () => {
    useSettingsStore.setState({ askBeforeEndingTurn: false });
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(result.current.steerConflict).toMatchObject({
      open: true,
      runsNext: true,
      onWait: null,
    });
  });
});

describe("useChatComposerSubmit steer drift gate", () => {
  it("sends after_safe_point immediately when settings match the running turn", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: null,
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    const input = onSubmitMessage.mock.calls[0]?.[0];
    expect(input.deliveryPolicy).toBe("after_safe_point");
    expect(input.contentText).toBe("steer me");
    // No dialog was shown, so nothing was confirmed.
    expect(input.restartConfirmed).toBe(false);
  });

  it("sends after_safe_point silently when only permissionMode differs", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: null,
      permission: "full_access",
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]?.deliveryPolicy).toBe(
      "after_safe_point",
    );
  });

  it("opens the conflict dialog and keeps composer text on model drift (does not send)", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    const clear = vi.fn();
    editorRef.current = {
      ...editorHandle(DIRTY),
      clear,
    };

    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(result.current.steerConflict.open).toBe(true);
    expect(result.current.steerConflict.changed).toEqual(["model"]);
    expect(clear).not.toHaveBeenCalled();
  });

  it("sends the staged after_safe_point input with the new settings on restart confirm", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });
    expect(result.current.steerConflict.open).toBe(true);
    expect(onSubmitMessage).not.toHaveBeenCalled();

    act(() => {
      result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    const input = onSubmitMessage.mock.calls[0]?.[0];
    expect(input.deliveryPolicy).toBe("after_safe_point");
    expect(input.settings).toMatchObject({
      harnessId: "claude",
      model: "claude-opus",
      profileId: null,
    } satisfies Partial<ChatRunSettings>);
    expect(input.restartConfirmed).toBe(true);
    expect(result.current.steerConflict.open).toBe(false);
  });

  it.each([
    { change: "new revision", answer: "Restart" },
    { change: "same revision", answer: "Restart" },
    { change: "pending projection", answer: "Wait" },
    { change: "new identity", answer: "Restart" },
  ])(
    "quietly keeps a replacement draft on $answer ($change)",
    ({ change, answer }) => {
      const notice = vi.spyOn(toast, "info").mockReturnValue("notice");
      installBrowserDraftOwner("user-1");
      const address = epic1Chat("task-steer-1");
      const draft = useComposerDraftStore.getState();
      draft.setSnapshot(address, DIRTY, null);
      const editor = editorHandle(DIRTY);
      const clear = vi.spyOn(editor, "clear");
      const onSubmitMessage = vi.fn(acceptSubmit);
      const { result } = mountSubmit({
        activeTurn: MATCHING_TURN,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: { current: editor },
        settingsEndTurn: answer === "Wait",
        steerCapable: true,
        steerProtocolSupported: null,
      });

      act(() => result.current.submitDraft("mod-enter"));
      expect(result.current.steerConflict.open).toBe(true);
      const staged = readComposerDraftSnapshot(address);
      const newer =
        change === "new identity" ? DIRTY : textDocument("keep this instead");
      act(() => {
        if (change === "new revision") {
          draft.setSnapshot(address, newer, null);
        } else {
          // A desktop projection can carry another writer's edit at the same revision.
          useComposerDraftStore.setState({
            drafts: {
              [chatDraftKey(address)]: {
                ...staged,
                draftId:
                  change === "new identity" ? "another-draft" : staged.draftId,
                content: newer,
              },
            },
          });
        }
        if (change !== "pending projection") {
          vi.spyOn(editor, "getJSON").mockReturnValue(newer);
        }
      });
      const confirm =
        answer === "Wait"
          ? result.current.steerConflict.onWait
          : result.current.steerConflict.onRestart;
      if (confirm === null) throw new Error("Expected a steering choice");
      act(confirm);

      expect(onSubmitMessage).not.toHaveBeenCalled();
      expect(result.current.steerConflict.open).toBe(false);
      expect(clear).not.toHaveBeenCalled();
      expect(readComposerDraftSnapshot(address).content).toEqual(newer);
      expect(notice).not.toHaveBeenCalled();
    },
  );

  it("dismisses the staged conflict without sending when the dialog closes", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });
    expect(result.current.steerConflict.open).toBe(true);

    act(() => {
      result.current.steerConflict.onOpenChange(false);
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).not.toHaveBeenCalled();
  });

  it("does not run the drift gate for plain Enter (queues with auto)", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]?.deliveryPolicy).toBe("auto");
  });

  it("skips the drift dialog on an unsupported harness and sends after_safe_point directly", () => {
    // Capability gates only the confirm dialog. Unsupported harnesses still
    // send after_safe_point so the host can mark a labeled fallback row.
    const onSubmitMessage = vi.fn(acceptSubmit);
    const { result } = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: false,
      steerProtocolSupported: null,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(result.current.steerConflict.open).toBe(false);
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]?.deliveryPolicy).toBe(
      "after_safe_point",
    );
    expect(onSubmitMessage.mock.calls[0]?.[0]?.settings.model).toBe(
      "claude-opus",
    );
  });

  it("re-resolves onRestart to auto when steerProtocolSupported flips false while the dialog is open (F1)", () => {
    // Staged conflict stores INTENT only. Confirm re-runs
    // resolveSubmitDeliveryPolicy against CURRENT connection/turn state so a
    // host downgrade (1.5 → 1.4) while the dialog is open cannot emit a stale
    // after_safe_point.
    const onSubmitMessage = vi.fn(acceptSubmit);
    const mount = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);
    expect(onSubmitMessage).not.toHaveBeenCalled();

    act(() => {
      mount.rerender({
        activeTurn: MATCHING_TURN,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: null,
        steerCapable: true,
        steerProtocolSupported: false,
      });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]?.deliveryPolicy).toBe("auto");
    expect(onSubmitMessage.mock.calls[0]?.[0]?.settings.model).toBe(
      "claude-opus",
    );
    expect(mount.result.current.steerConflict.open).toBe(false);
  });

  it("keeps after_safe_point onRestart when steerProtocolSupported stays true (F1 mirror)", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const mount = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);

    act(() => {
      mount.rerender({
        activeTurn: MATCHING_TURN,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: null,
        steerCapable: true,
        steerProtocolSupported: true,
        activeTurnStatus: null,
        hasPendingApprovals: false,
        sendDisabled: false,
        workspaceBlocked: false,
      });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]?.deliveryPolicy).toBe(
      "after_safe_point",
    );
    expect(mount.result.current.steerConflict.open).toBe(false);
  });

  it("degrades onRestart to auto when the live turn is a successor of the origin turn (T1→T2 stale consent)", () => {
    // Consent is bound to originTurnId. Confirming after T1 is replaced by T2
    // must never interrupt-restart T2 on T1's consent - plain auto queue only.
    const onSubmitMessage = vi.fn(acceptSubmit);
    const turnT1: ChatActiveTurn = { ...MATCHING_TURN, turnId: "T1" };
    const turnT2: ChatActiveTurn = {
      ...MATCHING_TURN,
      turnId: "T2",
      userMessageId: "message-2",
    };
    const mount = mountSubmit({
      activeTurn: turnT1,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);
    expect(onSubmitMessage).not.toHaveBeenCalled();

    act(() => {
      mount.rerender({
        activeTurn: turnT2,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: null,
        steerCapable: true,
        steerProtocolSupported: true,
        activeTurnStatus: null,
        hasPendingApprovals: false,
        sendDisabled: false,
        workspaceBlocked: false,
      });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]).toMatchObject({
      deliveryPolicy: "auto",
      restartConfirmed: false,
    });
    expect(mount.result.current.steerConflict.open).toBe(false);
  });

  it("sends a run-next answer after the turn when the line starts ending the turn while the question is open", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const base: MountSubmitInput = {
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
    };
    const mount = mountSubmit(base);

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict).toMatchObject({
      open: true,
      runsNext: true,
    });

    act(() => {
      mount.rerender({ ...base, settingsEndTurn: true });
    });
    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]).toMatchObject({
      deliveryPolicy: "auto",
      restartConfirmed: false,
    });
  });

  it("dismisses the dialog without sending when activeTurnStatus becomes stopping while open", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const mount = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);

    act(() => {
      mount.rerender({
        activeTurn: MATCHING_TURN,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: null,
        steerCapable: true,
        steerProtocolSupported: true,
        activeTurnStatus: "stopping",
        hasPendingApprovals: false,
        sendDisabled: false,
        workspaceBlocked: false,
      });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(mount.result.current.steerConflict.open).toBe(false);
  });

  it("dismisses the dialog without sending when hasPendingApprovals becomes true while open", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const mount = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);

    act(() => {
      mount.rerender({
        activeTurn: MATCHING_TURN,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: null,
        steerCapable: true,
        steerProtocolSupported: true,
        activeTurnStatus: null,
        hasPendingApprovals: true,
        sendDisabled: false,
        workspaceBlocked: false,
      });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(mount.result.current.steerConflict.open).toBe(false);
  });

  it("dismisses the dialog without sending when sendDisabled becomes true while open", () => {
    const onSubmitMessage = vi.fn(acceptSubmit);
    const mount = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);

    act(() => {
      mount.rerender({
        activeTurn: MATCHING_TURN,
        onSubmitMessage,
        modelSlug: "claude-opus",
        permission: null,
        editorRef: null,
        steerCapable: true,
        steerProtocolSupported: true,
        activeTurnStatus: null,
        hasPendingApprovals: false,
        sendDisabled: true,
        workspaceBlocked: false,
      });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(mount.result.current.steerConflict.open).toBe(false);
  });

  it("reports the refusal when the confirm is dismissed because sending became disabled", () => {
    const notice = vi.spyOn(toast, "info").mockReturnValue("notice");
    const info = vi.spyOn(appLogger, "info");
    const onSubmitMessage = vi.fn(acceptSubmit);
    const base: MountSubmitInput = {
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    };
    const mount = mountSubmit(base);
    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);
    act(() => {
      mount.rerender({ ...base, sendDisabled: true });
    });

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledOnce();
    expect(info).toHaveBeenCalledWith(
      "[composer] submit refused: send disabled",
      {
        chatId: "task-steer-1",
        hostId: null,
        connectionStatus: null,
        reason: "stream-not-open",
        stage: "after-confirmation",
      },
    );
  });

  it("keeps after_safe_point onRestart when sameTurn and steerProtocolSupported stay true (positive control)", () => {
    // Same origin turn + protocol still live → re-resolved steer policy.
    const onSubmitMessage = vi.fn(acceptSubmit);
    const mount = mountSubmit({
      activeTurn: MATCHING_TURN,
      onSubmitMessage,
      modelSlug: "claude-opus",
      permission: null,
      editorRef: null,
      steerCapable: true,
      steerProtocolSupported: true,
      activeTurnStatus: null,
      hasPendingApprovals: false,
      sendDisabled: false,
      workspaceBlocked: false,
    });

    act(() => {
      mount.result.current.submitDraft("mod-enter");
    });
    expect(mount.result.current.steerConflict.open).toBe(true);

    act(() => {
      mount.result.current.steerConflict.onRestart();
    });

    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0]?.deliveryPolicy).toBe(
      "after_safe_point",
    );
    expect(mount.result.current.steerConflict.open).toBe(false);
  });
});

interface MountSubmitInput {
  readonly activeTurn: ChatActiveTurn | null;
  readonly onSubmitMessage: (payload: ChatComposerSubmitInput) => boolean;
  readonly modelSlug: string | null;
  readonly permission: "supervised" | "full_access" | null;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null> | null;
  readonly steerCapable: boolean;
  readonly steerProtocolSupported: boolean | null;
  /**
   * Overrides `activeTurn?.status` for the hook's `activeTurnStatus` prop
   * (e.g. force "stopping" while still exposing the origin turn via
   * getActiveTurnForSteer). Pass `null` or omit to derive from activeTurn.
   */
  readonly activeTurnStatus?: ChatActiveTurn["status"] | null;
  readonly hasPendingApprovals?: boolean;
  readonly sendDisabled?: boolean;
  readonly workspaceBlocked?: boolean;
  /** The host ends the running turn for a send with other settings. */
  readonly settingsEndTurn?: boolean;
}

interface MountSubmitHookProps {
  readonly activeTurn: ChatActiveTurn | null;
  readonly onSubmitMessage: (payload: ChatComposerSubmitInput) => boolean;
  readonly steerCapable: boolean;
  readonly steerProtocolSupported: boolean;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly hasPendingApprovals: boolean;
  readonly sendDisabled: boolean;
  readonly workspaceBlocked: boolean;
  readonly settingsEndTurn: boolean;
}

function toHookProps(input: MountSubmitInput): MountSubmitHookProps {
  return {
    activeTurn: input.activeTurn,
    onSubmitMessage: input.onSubmitMessage,
    steerCapable: input.steerCapable,
    steerProtocolSupported:
      input.steerProtocolSupported === null
        ? true
        : input.steerProtocolSupported,
    activeTurnStatus:
      input.activeTurnStatus === undefined ? null : input.activeTurnStatus,
    hasPendingApprovals: input.hasPendingApprovals === true,
    sendDisabled: input.sendDisabled === true,
    workspaceBlocked: input.workspaceBlocked === true,
    settingsEndTurn: input.settingsEndTurn === true,
  };
}

function mountSubmit(input: MountSubmitInput): {
  readonly result: { current: ChatComposerSubmitResult };
  readonly rerender: (next: MountSubmitInput) => void;
} {
  const modelSlug =
    input.modelSlug === null ? "claude-sonnet" : input.modelSlug;
  const permission =
    input.permission === null ? "supervised" : input.permission;
  const editorRef =
    input.editorRef === null
      ? createRef<ComposerPromptEditorHandle | null>()
      : input.editorRef;
  if (editorRef.current === null) {
    editorRef.current = editorHandle(DIRTY);
  }
  const pickerStore = createComposerPickerStore();
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "chat-submit-steer-test",
    values: {
      ultracode: false,
      permission,
      selection: {
        harnessId: "claude",
        modelSlug,
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });

  function resolveStatus(
    props: MountSubmitHookProps,
  ): ChatActiveTurn["status"] | null {
    if (props.activeTurnStatus !== null) return props.activeTurnStatus;
    if (props.activeTurn === null) return null;
    return props.activeTurn.status;
  }

  const hook = renderHook(
    (props: MountSubmitHookProps) =>
      useChatComposerSubmit({
        taskId: "task-steer-1",
        draftAddress: epic1Chat("task-steer-1"),
        draftStored: true,
        textOnly: false,
        editorRef,
        pickerStore,
        toolbarStore,
        activeTurnStatus: resolveStatus(props),
        steerCapable: props.steerCapable,
        steerEnabled: true,
        steerProtocolSupported: props.steerProtocolSupported,
        getActiveTurnForSteer: () => props.activeTurn,
        hasPendingApprovals: props.hasPendingApprovals,
        sendDisabled: props.sendDisabled,
        sendDisabledHint: null,
        sendNoticeRef: null,
        workspaceBlocked: props.workspaceBlocked,
        imagesUnsupported: false,
        attachmentPreparationPending: false,
        onSubmitMessage: props.onSubmitMessage,
        onSideChat: null,
        targetHostId: null,
        queueEditTargetId: null,
        // The gate is off in these fixtures: they predate it and assert the
        // inline behaviour, which is what `false` preserves exactly.
        supplyFiles: () => null,
        getDraftBlobBridgeSupported: () => false,
        getSteerWithOtherSettingsEndsTurn: () => props.settingsEndTurn,
      }),
    {
      initialProps: toHookProps(input),
    },
  );

  return {
    result: hook.result,
    rerender: (next) => {
      hook.rerender(toHookProps(next));
    },
  };
}

function editorHandle(content: JsonContent): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => content,
    isEmpty: () => false,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    removeImageAttachmentById: () => undefined,
    changeAttachments: () => undefined,
    rewriteImageAttachmentHashById: () => false,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}
