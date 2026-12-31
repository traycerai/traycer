/**
 * A full Local Storage of the website throws into no screen: not when a person
 * signs out or another one signs in, and not when a message is sent. Who must
 * know that a message or a sandbox request was not saved is told so.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { setWebApp } from "@/lib/mobile-app";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  handOverStagedSandbox,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  fillStorage,
  reset,
  signIn,
  USER,
} from "@/stores/home/__tests__/full-storage.fixture";
import { pendingSendSurfaceKey } from "@/stores/sandboxes/pending-sandbox-send-store";

const TARGET: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: 10_080,
  },
  name: "",
  wakeString: "Resumes in about a second",
};

beforeEach(() => {
  installFreshIndexedDb();
  setWebApp(true);
  reset();
  signIn(USER);
});

afterEach(() => {
  cleanup();
  reset();
  useInitialChatHandoffStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
  useAuthStore.setState({ namedRetirementAccountId: null });
  setWebApp(false);
});

it.each([
  ["out", null],
  ["in as another person", "somebody-else"],
])("signs %s and finishes the clean-up", (_name, next) => {
  useStagedSandboxStore.getState().stage("composer:1", TARGET);
  render(
    <EpicSessionLifecycleBridge>
      <div data-testid="app" />
    </EpicSessionLifecycleBridge>,
  );
  window.localStorage.clear();
  fillStorage();

  act(() => {
    useAuthStore.setState({ namedRetirementAccountId: USER });
    signIn(next);
  });

  expect(readStagedSandbox("composer:1")).toBeNull();
});

it("tells who sends a first message that it was not saved, and keeps none", () => {
  fillStorage();

  expect(
    registerInitialChatHandoff({
      hostId: null,
      userId: USER,
      epicId: "epic-1",
      chatId: "chat-1",
      content: { type: "doc", content: [] },
      settings: PICKED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "message-1",
      clientActionId: "action-1",
      createdAt: 1,
    }),
  ).toBe(false);

  expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
});

it("creates no sandbox for a message whose request could not be saved", () => {
  const { stage, begin } = useStagedSandboxStore.getState();
  const surface = pendingSendSurfaceKey("send-1");
  stage("composer:1", TARGET);
  const clientRequestId = begin("composer:1", false, 1, false);
  expect(clientRequestId).not.toBeNull();
  const source = readStagedSandbox("composer:1");
  if (source === null) throw new Error("nothing is staged");
  fillStorage();

  expect(() =>
    handOverStagedSandbox({
      fromSurfaceKey: "composer:1",
      toSurfaceKey: surface,
      userId: USER,
      stage: source,
      current: () => true,
      patch: {
        clientRequestId,
        ownerId: null,
        sendTaken: true,
        openTerminal: false,
      },
      restoreCurrent: null,
    }),
  ).toThrow("could not be saved");

  expect(begin(surface, true, 2, false)).toBeNull();
});
