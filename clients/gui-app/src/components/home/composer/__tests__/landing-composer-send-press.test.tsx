import {
  sendingBeginInput,
  sendingAttempt,
} from "@/stores/home/__tests__/sending-draft-fixture";
import * as viewport from "@/hooks/ui/use-mobile-viewport";
import {
  host,
  TYPED,
  composer,
  mount,
  draftById,
  toolbar,
  handOffDraft,
  waitingName,
  pressSend,
  recordingGuest,
} from "./landing-composer-stage-fixture";
import { pressedHost } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import * as prestart from "@/lib/epics/new-chat-prestart";
import { ACCOUNT_PROBE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { Editor } from "@tiptap/core";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { LandingTaskBeginArgs } from "@/components/home/hooks/use-landing-composer-actions";
import { flushLandingDraftProjection } from "@/stores/home/landing-draft-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

describe("Start once hands an unsent draft to the awake sandbox", () => {
  function pressEditorEnter() {
    const editor = new Editor({
      extensions: buildComposerExtensions({
        pickerStore: createComposerPickerStore(),
        getPlaceholder: () => "",
        onSubmit: {
          current: () => {
            host.editorSubmit?.();
          },
        },
        slashProviderId: "codex",
        getHasPastedImageBytes: () => null,
        getIngestPastedComposerImages: () => null,
      }),
      content: "hello",
    });
    try {
      act(() => {
        editor.commands.keyboardShortcut("Enter");
      });
    } finally {
      editor.destroy();
    }
  }

  it("keeps the original phone Send deadline through an account wait", async ({
    signal,
  }) => {
    const phone = vi
      .spyOn(viewport, "useIsMobileViewport")
      .mockReturnValue(true);
    onTestFinished(() => phone.mockRestore());
    const { redraw, answerProviders } = await handOffDraft(signal, "codex");
    const begun = Promise.withResolvers<LandingTaskBeginArgs>();
    const begin = vi.fn((input: LandingTaskBeginArgs) => {
      begun.resolve(input);
      return true;
    });
    host.realBeginTask = begin;
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const pressTime = Date.now();
    pressSend();
    vi.setSystemTime(pressTime + 200);
    answerProviders("company");
    host.companyModels = "luna";
    redraw();
    const started = await begun.promise;
    expect(begin).toHaveBeenCalledTimes(1);
    expect(started.stopDeadline).toBe(pressTime + 500);
  });

  it("keeps the owner its computer had at Send through an account wait", async ({
    signal,
  }) => {
    const { redraw, answerProviders } = await handOffDraft(signal, "codex");
    const begun = Promise.withResolvers<LandingTaskBeginArgs>();
    host.realBeginTask = (input) => {
      begun.resolve(input);
      return true;
    };
    onTestFinished(() => resetHostDirectoryRows());
    installHostDirectoryRows([sandboxHostEntry("guest-awake", null)]);
    const atPress = pressedHost("guest-awake");
    pressSend();
    installHostDirectoryRows([
      sandboxHostEntry("guest-awake", { id: "team-1", name: "Team" }),
    ]);
    answerProviders("company");
    host.companyModels = "luna";
    redraw();

    expect(atPress.owner).not.toBeNull();
    expect((await begun.promise).pressedHost).toEqual(atPress);
  });

  it.for([true, false])(
    "takes a fresh Stop deadline on Retry only on phones (mobile %s)",
    async (mobile, { signal }) => {
      const phone = vi
        .spyOn(viewport, "useIsMobileViewport")
        .mockReturnValue(mobile);
      onTestFinished(() => phone.mockRestore());
      const { redraw, answerProviders } = await handOffDraft(signal, "codex");
      const failed = Promise.withResolvers<void>();
      host.realBeginTask = ({ runtime, hostId, content }) => {
        const task = runtime.pendingTask;
        const attempt = sendingAttempt(runtime.draftId, content);
        expect(
          task.begin({
            ...sendingBeginInput(content),
            hostId,
            userId: "user-a",
            saveHandoff: () => true,
          }),
        ).toBe(true);
        task.attach(attempt, hostId);
        task.filesStopped(attempt, "Missing file");
        task.finish(attempt);
        failed.resolve();
        return false;
      };
      pressSend();
      answerProviders("company");
      host.companyModels = "luna";
      redraw();
      await act(() => failed.promise);
      const retried = Promise.withResolvers<LandingTaskBeginArgs>();
      host.realBeginTask = (args) => {
        retried.resolve(args);
        return false;
      };
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const now = Date.now();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect((await retried.promise).stopDeadline).toBe(
        mobile ? now + 500 : null,
      );
    },
  );

  describe.for(["click", "Enter"] as const)("%s after handoff", (press) => {
    it.for(["providers first", "models first"] as const)(
      "keeps an early Send until the selected account’s list answers (%s)",
      async (order, { signal }) => {
        const { redraw, answerProviders } = await handOffDraft(signal, "codex");
        const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
        host.realBeginTask = begin;
        if (press === "click")
          fireEvent.click(screen.getByRole("button", { name: "Send" }));
        else pressEditorEnter();
        const waiting = screen.getByRole("button", {
          name: "Waiting for accounts. Press to cancel",
        });
        expect(waiting.getAttribute("aria-busy")).toBe("true");
        expect(begin).not.toHaveBeenCalled();
        if (order === "models first") {
          host.localModels = "luna";
          redraw();
        }
        answerProviders("company");
        expect(begin).not.toHaveBeenCalled();
        expect(host.submit).not.toHaveBeenCalled();
        host.companyModels = "luna";
        redraw();
        await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
        expect(begin).toHaveBeenCalledTimes(1);
        expect(begin.mock.calls[0]?.[0]).toMatchObject({
          content: TYPED,
          hostId: "guest-awake",
        });
        expect(host.submittedHost).toHaveBeenCalledWith("guest-awake");
        expect(host.startTask).not.toHaveBeenCalled();
      },
    );
  });

  it.for(["click", "Enter", "Space", "assistive click"] as const)(
    "cancels only from the waiting button by %s",
    async (key, { signal }) => {
      const { answerProviders, id } = await handOffDraft(signal, "codex");
      const send = screen.getByRole("button", { name: "Send" });
      const activate = async () => {
        if (key === "assistive click") fireEvent.click(send, { detail: 0 });
        else if (key === "click") await userEvent.click(send);
        else await userEvent.keyboard(key === "Space" ? " " : "{Enter}");
      };
      send.focus();
      await activate();
      const button = screen.getByRole("button", { name: waitingName });
      expect(document.activeElement).toBe(button);
      pressEditorEnter();
      expect(screen.getByRole("button", { name: waitingName })).toBe(button);
      await activate();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Send" }),
      );
      host.companyModels = "luna";
      answerProviders("company");
      expect(host.submit).not.toHaveBeenCalled();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for(["Send", "cancel"] as const)(
    "acts once on held Enter starting on %s",
    async (action, { signal }) => {
      const { requests, answerProviders, removed, id } =
        await recordingGuest(signal);
      const user = userEvent.setup();
      const send = screen.getByRole("button", { name: "Send" });
      send.focus();
      if (action === "cancel") await user.keyboard("{Enter}");
      await user.keyboard("[Enter>2/]");
      expect(
        screen.getByRole("button", {
          name: action === "Send" ? waitingName : "Send",
        }),
      ).toBe(send);
      expect(document.activeElement).toBe(send);
      host.companyModels = "luna";
      answerProviders("company");
      if (action === "Send") await removed.promise;
      else expect(draftById(id)?.content).toEqual(TYPED);
      expect(requests).toHaveLength(action === "Send" ? 1 : 0);
    },
  );

  it.for([
    ["Space", "Send"],
    ["pointer", "Send"],
    ["Space", "cancel"],
    ["pointer", "cancel"],
  ] as const)(
    "ignores a %s release after %s changes action",
    async ([input, action], { signal }) => {
      const { answerProviders, requests, removed, id } =
        await recordingGuest(signal);
      vi.useFakeTimers({ toFake: ["Date"] });
      const user = userEvent.setup();
      const send = screen.getByRole("button", { name: "Send" });
      send.focus();
      if (action === "cancel") pressSend();
      if (input === "Space") await user.keyboard("[Space>]");
      else fireEvent.pointerDown(send);
      host.companyModels = "luna";
      if (action === "cancel") {
        vi.setSystemTime(Date.now() + ACCOUNT_PROBE_WAIT_MS + 1);
        answerProviders("company");
      } else pressEditorEnter();
      const name = action === "Send" ? waitingName : "Send";
      expect(screen.getByRole("button", { name })).toBe(send);
      if (input === "Space") await user.keyboard("[/Space]");
      else fireEvent.click(send, { detail: 1 });
      expect(document.activeElement).toBe(send);
      expect(screen.getByRole("button", { name })).toBe(send);
      if (action === "Send") {
        answerProviders("company");
        await removed.promise;
      } else {
        expect(host.submittedHost).not.toHaveBeenCalled();
        expect(draftById(id)?.content).toEqual(TYPED);
      }
      expect(requests).toHaveLength(action === "Send" ? 1 : 0);
    },
  );

  it.for(["PHM", "PMH", "HPM", "HMP", "MPH", "MHP"])(
    "matches the full ordinary create when Enter races click and lists answer %s",
    async (order, { signal }) => {
      host.delayGuestHarnesses = true;
      const {
        requests,
        messages,
        ids,
        account,
        view,
        saved,
        answerProviders,
        redraw,
        removed,
      } = await recordingGuest(signal);
      expect(toolbar().getState().catalog.harnesses).toBeUndefined();
      // Hold launch identity and time constant across the two independent sends.
      vi.useFakeTimers({ toFake: ["Date"] });
      const launch = vi
        .spyOn(prestart, "takeNewChatLaunchIds")
        .mockReturnValue({
          epicId: crypto.randomUUID(),
          chatId: crypto.randomUUID(),
          close: () => undefined,
        });
      onTestFinished(() => {
        launch.mockRestore();
      });
      const atPress = buildChatRunSettings(toolbar().getState());
      const send = screen.getByRole("button", { name: "Send" });
      fireEvent.pointerDown(send);
      pressEditorEnter();
      const waiting = screen.getByRole("button", { name: waitingName });
      fireEvent.click(waiting, { detail: 1 });
      pressEditorEnter();
      for (const step of order) {
        if (step === "P") answerProviders("company");
        else {
          if (step === "H") host.delayGuestHarnesses = false;
          else host.companyModels = "luna";
          redraw();
        }
      }
      await removed.promise;
      expect(host.startTask).not.toHaveBeenCalled();
      expect(host.submittedHost.mock.calls).toEqual([[account.hostId]]);
      expect(messages).toMatchObject([
        { content: TYPED, settings: { ...atPress, profileId: "company" } },
      ]);

      // A fresh, ordinary press on this computer must carry exactly the same
      // message, including its sender, account context and all run settings.
      view.unmount();
      const draft = useLandingDraftStore.getState();
      const other = draft.createDraft(atPress);
      useComposerRunSettingsStore
        .getState()
        .setLandingDraftRunSelection(other, { ...saved, settings: atPress });
      draft.setDraftContent(other, TYPED, { from: 1, to: 1 });
      await flushLandingDraftProjection();
      const normal = mount(other, atPress);
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      normal.rerender(composer(other, atPress));
      const done = Promise.withResolvers<void>();
      onTestFinished(
        useLandingDraftStore.subscribe(() => {
          if (!draftById(other)) done.resolve();
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await done.promise;
      expect(requests).toEqual([requests[0], requests[0]]);
      expect(ids.size).toBe(4);
    },
  );
});
