/**
 * An unsent new-chat box across a sign-out on the website: the real clean-up
 * releases it, and opening the task brings it back. The stubs come first.
 */
import "./start-thread-stubs";
import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ITokenStore } from "@traycer-clients/shared/platform/runner-host";
import {
  BOT_ID,
  OWNER_ID,
  TASK_ID,
  boot,
  chatRow,
  installStartThreadLifecycle,
  type App,
} from "./start-thread-harness";
import { SETTINGS } from "./first-send-test-support";

installStartThreadLifecycle();

interface Loaded {
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly canvas: typeof import("@/stores/epics/canvas/store");
  readonly drafts: typeof import("@/stores/task-bots/chat-draft-store");
  readonly cleanup: typeof import("@/lib/auth/web-sign-out-cleanup");
  readonly hook: typeof import("@/components/epic-canvas/hooks/use-reopen-released-drafts");
  readonly session: typeof import("@/lib/registries/epic-session-registry");
  readonly note: typeof import("@traycer-clients/shared/auth/web-session/app-data-person");
  readonly tokenStore: ITokenStore;
}

/** The modules of the app `boot` just loaded. */
async function loaded(web: boolean): Promise<Loaded> {
  const [mobile, auth, canvas, drafts, cleanup, slot, hook, session, note] =
    await Promise.all([
      import("@/lib/mobile-app"),
      import("@/stores/auth/auth-store"),
      import("@/stores/epics/canvas/store"),
      import("@/stores/task-bots/chat-draft-store"),
      import("@/lib/auth/web-sign-out-cleanup"),
      import("@traycer-clients/shared/auth/web-session/web-token-store"),
      import("@/components/epic-canvas/hooks/use-reopen-released-drafts"),
      import("@/lib/registries/epic-session-registry"),
      import("@traycer-clients/shared/auth/web-session/app-data-person"),
    ]);
  mobile.setWebApp(web);
  return {
    auth,
    canvas,
    drafts,
    cleanup,
    hook,
    session,
    note,
    tokenStore: new slot.WebTokenStore("https://authn.test"),
  };
}

/** A new bot's box with `text` typed in it. */
async function unsentBox(app: App, m: Loaded, text: string): Promise<string> {
  app.createTaskBot();
  const [box] = await app.draftTabsOpen(1);
  const draft = await app.storedDraft(box.ref.id);
  if (draft === undefined) throw new Error("the box was not stored");
  await m.drafts.editChatDraft(draft, {
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  });
  return box.ref.id;
}

/** Signs out, which removes the tabs and runs the clean-up, and signs back in. */
async function signOutAndIn(m: Loaded): Promise<void> {
  const { profile, contextMetadata } = m.auth.useAuthStore.getState();
  if (profile === null || contextMetadata === null) throw new Error("no one");
  localStorage.setItem(m.note.APP_DATA_PERSON_KEY, OWNER_ID);
  await m.cleanup.cleanUpAfterSignOut(m.tokenStore);
  const tabId = m.canvas.useEpicCanvasStore
    .getState()
    .resolveTabIdForEpic(TASK_ID);
  if (tabId === null) throw new Error("the task is not open");
  m.canvas.useEpicCanvasStore.setState({ canvasByTabId: {} });
  m.auth.useAuthStore.getState().setSignedIn(profile, contextMetadata, []);
}

/** The rig saves no layout: answers as if this tab's holds what is on screen. */
async function layoutSaved(): Promise<void> {
  const rows = await import("@/stores/epics/canvas/canvas-browser-storage");
  vi.spyOn(rows, "tileInWindowRows").mockResolvedValue(true);
}

/** What the task's shell does when the task is on screen. */
function openTask(app: App, m: Loaded): void {
  renderHook(
    () => {
      m.hook.useReopenReleasedDrafts({
        epicId: TASK_ID,
        tabId: app.tabId,
        active: true,
      });
    },
    {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(
          m.session.EpicSessionContext,
          { value: app.epic },
          props.children,
        ),
    },
  );
}

/** A task whose lists have answered, with no live chat to open first. */
function answeredEmptyTask(app: App): void {
  app.epic.store.setState({ chatRecordListAuthoritative: true });
}

/**
 * Settles after any reopening the shell has started: its read of the drafts was
 * queued before this one.
 */
function released(m: Loaded) {
  return m.drafts.readReleasedChatDrafts(OWNER_ID, TASK_ID);
}

describe("an unsent new-chat box after signing out on the website", () => {
  it("comes back with its text, and once sent is gone at the next load", async () => {
    const app = await boot();
    const m = await loaded(true);
    await layoutSaved();
    const id = await unsentBox(app, m, "unsent words");

    await signOutAndIn(m);
    expect(app.draftTabs()).toEqual([]);
    answeredEmptyTask(app);
    openTask(app, m);

    const [box] = await app.draftTabsOpen(1);
    expect(box.ref.id).toBe(id);
    // With no other tab, it is the one shown.
    expect(app.focusedInstanceId()).toBe(box.ref.instanceId);
    const draft = await app.storedDraft(id);
    if (draft === undefined) throw new Error("the box lost its draft");
    expect(JSON.stringify(draft.content)).toContain("unsent words");

    const { sendChatDraft } = await import("@/lib/bots-in-tasks/first-send");
    const { deriveWorkspaceMode } =
      await import("@/lib/worktree/workspace-mode");
    await sendChatDraft(draft, {
      settings: SETTINGS,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.resolve(false),
      threadIsAway: false,
      workspaceMode: deriveWorkspaceMode(1, null),
      flushLocalDraft: null,
      readPendingEdit: null,
      onFlushError: null,
      dispatch: () =>
        Promise.resolve({ chatId: draft.chatId, resolution: "created" }),
    });
    // The tile shows the chat in the box's place from this.
    expect((await app.storedDraft(id))?.destination).toBe(draft.chatId);

    // The next load: the chat has the box's tab.
    await m.drafts.sweepClosedChatDrafts(OWNER_ID, new Set());
    expect(await app.storedDraft(id)).toBeUndefined();
  });

  it("is deleted when closed, and does not come back again", async () => {
    const app = await boot();
    const m = await loaded(true);
    await layoutSaved();
    const id = await unsentBox(app, m, "unsent words");
    await signOutAndIn(m);
    answeredEmptyTask(app);
    openTask(app, m);
    await app.draftTabsOpen(1);
    // Adopted once it is on screen.
    await vi.waitFor(async () => {
      expect(await released(m)).toEqual([]);
    });

    await m.drafts.closeChatDraft(OWNER_ID, id);

    expect(await app.storedDraft(id)).toBeUndefined();
  });

  it("comes back once after a load with no saved layout, and closing it then deletes it", async () => {
    const app = await boot();
    const m = await loaded(true);
    await layoutSaved();
    const id = await unsentBox(app, m, "unsent words");
    m.canvas.useEpicCanvasStore.setState((state) => ({
      canvasByTabId: Object.fromEntries(
        Object.keys(state.canvasByTabId).map((tabId) => [tabId, undefined]),
      ),
    }));
    expect(app.draftTabs()).toEqual([]);

    expect(m.canvas.reconcileLocalChatDrafts(OWNER_ID, () => true)).toBe(true);
    answeredEmptyTask(app);
    openTask(app, m);
    const [box] = await app.draftTabsOpen(1);
    expect(box.ref.id).toBe(id);

    m.canvas.useEpicCanvasStore
      .getState()
      .closeCanvasTabs(app.tabId, [box.ref.instanceId]);
    await vi.waitFor(async () =>
      expect(await app.storedDraft(id)).toBeUndefined(),
    );
  });

  it("waits for the task to open its own first tabs", async () => {
    const app = await boot();
    const m = await loaded(true);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const id = await unsentBox(app, m, "unsent words");
    await signOutAndIn(m);
    app.epic.store.setState({ chatRecordListAuthoritative: true });

    openTask(app, m);
    expect(await released(m)).toHaveLength(1);
    expect(app.draftTabs()).toEqual([]);

    // The task's own tab: here, a new bot's box.
    app.createTaskBot();

    const tabs = await app.draftTabsOpen(2);
    expect(tabs.map((tab) => tab.ref.id)).toContain(id);
  });

  it("comes back behind the tab on screen", async () => {
    const app = await boot();
    const m = await loaded(true);
    const id = await unsentBox(app, m, "unsent words");
    await signOutAndIn(m);
    // What the person opened.
    app.createTaskBot();
    await app.draftTabsOpen(1);
    const onScreen = app.focusedInstanceId();
    answeredEmptyTask(app);

    openTask(app, m);

    const tabs = await app.draftTabsOpen(2);
    expect(tabs.map((tab) => tab.ref.id)).toContain(id);
    expect(app.focusedInstanceId()).toBe(onScreen);
  });

  it("stays closed off the website", async () => {
    const app = await boot();
    const m = await loaded(false);
    await unsentBox(app, m, "unsent words");
    await signOutAndIn(m);
    answeredEmptyTask(app);

    openTask(app, m);

    expect(await released(m)).toHaveLength(1);
    expect(app.draftTabs()).toEqual([]);
  });

  it("is kept for its owner when somebody else signs in first", async () => {
    const app = await boot();
    const m = await loaded(true);
    const id = await unsentBox(app, m, "unsent words");
    // The owner signed out while no page was open to run cleanup.
    localStorage.setItem(m.note.APP_DATA_PERSON_KEY, OWNER_ID);

    await m.cleanup.noteAppDataPerson("somebody-else", m.tokenStore);

    expect(localStorage.getItem(m.note.APP_DATA_PERSON_KEY)).toBe(
      "somebody-else",
    );
    expect(await app.storedDraft(id)).toBeDefined();
    expect(
      await m.drafts.readReleasedChatDrafts("somebody-else", TASK_ID),
    ).toEqual([]);
    expect(await released(m)).toHaveLength(1);
  });
});
