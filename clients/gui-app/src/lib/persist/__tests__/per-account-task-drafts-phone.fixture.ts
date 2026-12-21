import { installDraftStorageLock } from "../test-support/draft-storage-lock";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished as afterCase,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type {
  AuthContextMetadata,
  AuthProfile,
  useAuthStore as AuthStoreHook,
} from "@/stores/auth/auth-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  recordMapStorageKey,
  composerCanvasAnnotationsKey,
  interviewDraftKeyPrefix,
} from "@/lib/persist/keys";

export const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

export const NEW_CONVERSATION_KEY = "traycer-gui-app:new-conversation-drafts";

export const ACCT_A = "acct-a";

export const ACCT_B = "acct-b";

export const EMAIL_A = "a@example.test";

export const EMAIL_B = "b@example.test";

export const EPIC_ID = "epic-1";

export const CHAT_ID = "chat-1";

export const BLOCK_ID = "block-1";

export const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID } as const;

export const CHAT_KEY = chatDraftKey(ADDRESS);

export function authProfile(userId: string, email: string): AuthProfile {
  return {
    userId,
    userName: userId,
    email,
  };
}

export function authContext(
  userId: string,
  username: string,
): AuthContextMetadata {
  return {
    userId,
    username,
  };
}

export function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export function hashedImageDoc(
  text: string,
  imageId: string,
  hash: string,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "imageAttachment",
            attrs: {
              id: imageId,
              fileName: "capture.png",
              b64content: null,
              hash,
              mimeType: "image/png",
              size: 16,
              byHashEligible: true,
            },
          },
        ],
      },
    ],
  };
}

export function pendingImageDoc(text: string, imageId: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "imageAttachment",
            attrs: {
              id: imageId,
              fileName: "capture.png",
              b64content: "data:image/png;base64,AAAA",
              hash: null,
              mimeType: "image/png",
              size: 16,
              byHashEligible: true,
            },
          },
        ],
      },
    ],
  };
}

export function stampedKey(owner: string, key: string): string {
  return `@${encodeURIComponent(owner)}/${key}`;
}

function readJsonRecord(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : null;
}

export function readZustandMap(
  storageKey: string,
  field: string,
): Record<string, unknown> {
  const root = readJsonRecord(window.localStorage.getItem(storageKey));
  if (root === null || !isRecord(root.state)) return {};
  const map = root.state[field];
  return isRecord(map) ? map : {};
}

export function readComposerOwnerlessClaim(): unknown {
  const root = readJsonRecord(window.localStorage.getItem(COMPOSER_KEY));
  if (root === null || !isRecord(root.state)) return undefined;
  return root.state.ownerlessClaim;
}

export function readSessionCanvasRecord(): Record<string, unknown> {
  const parsed = readJsonRecord(
    window.sessionStorage.getItem(composerCanvasAnnotationsKey("session")),
  );
  return parsed ?? {};
}

export function snapshotStorage(storage: Storage): Record<string, string> {
  const entries: Array<readonly [string, string]> = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key === null) continue;
    const value = storage.getItem(key);
    if (value !== null) entries.push([key, value]);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

export function interviewStorageKeysForOwner(owner: string): string[] {
  const ownerPrefix = `${interviewDraftKeyPrefix()}@${encodeURIComponent(owner)}/`;
  const matched: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key !== null && key.startsWith(ownerPrefix)) matched.push(key);
  }
  return matched.sort();
}

export function rawComposerRow(draftId: string, text: string) {
  return {
    content: typed(text),
    selection: { from: 1, to: 1 },
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
  };
}

export function rawNewChatPatch(draftId: string, text: string) {
  return {
    content: typed(text),
    selection: null,
    settings: null,
    workspace: null,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    epicTitle: null,
    ownerHostId: null,
  };
}

export function rawInterviewDraft(draftId: string, label: string) {
  return {
    pageIndex: 0,
    answers: [{ selected: [label], otherText: "", otherSelected: false }],
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
  };
}

export function makeAnnotation(
  id: string,
  comment: string,
): CanvasAnnotationRecord {
  const hash = id.padEnd(64, "a").slice(0, 64);
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: id,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1_700_000_000_000,
    comment,
    counts: { elements: 0, regions: 1, strokes: 0 },
    elements: [],
    imageFileName: `${id}.png`,
    imageHash: hash,
  });
}

export async function loadPhoneModules() {
  vi.resetModules();
  const [
    authMod,
    composerMod,
    canvasMod,
    newChatMod,
    interviewMod,
    desktopDraftsMod,
  ] = await Promise.all([
    import("@/stores/auth/auth-store"),
    import("@/stores/composer/composer-draft-store"),
    import("@/stores/composer/composer-canvas-persistence"),
    import("@/stores/epics/new-conversation-modal-store"),
    import("@/stores/composer/interview-draft-store"),
    import("@/lib/persist/desktop-drafts"),
  ]);
  expect(desktopDraftsMod.draftsServedByMainProcess()).toBe(false);
  return {
    useAuthStore: authMod.useAuthStore,
    composerMod,
    canvasMod,
    newChatMod,
    interviewMod,
  };
}

export function signInVerified(
  useAuthStore: typeof AuthStoreHook,
  userId: string,
  email: string,
): void {
  useAuthStore
    .getState()
    .setSignedIn(authProfile(userId, email), authContext(userId, userId), []);
}

// Two tabs of one account share localStorage and keep their own session
// storage. The case runs both in turn, swapping which one is current.
export function enterSession(snapshot: Record<string, string>): void {
  window.sessionStorage.clear();
  for (const [key, value] of Object.entries(snapshot))
    window.sessionStorage.setItem(key, value);
}

export function cardIdsAt(
  drafts: Partial<
    Record<string, { browserAnnotations: readonly { annotationId: string }[] }>
  >,
): string[] {
  return (drafts[CHAT_KEY]?.browserAnnotations ?? []).map(
    (record) => record.annotationId,
  );
}

export async function refuseSecondAppend() {
  const report = vi.spyOn(
    await import("@/lib/reportable-error-toast"),
    "reportableErrorToast",
  );
  afterCase(() => {
    report.mockRestore();
  });
  const pointer = recordMapStorageKey(
    recordMapStorageKey(COMPOSER_KEY, ACCT_A),
    JSON.stringify(["pending", "active"]),
  );
  const local = window.localStorage.setItem.bind(window.localStorage);
  const session = window.sessionStorage.setItem.bind(window.sessionStorage);
  let denials = 0;
  const spy = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (
        this === window.localStorage &&
        key === pointer &&
        value.includes("one two")
      ) {
        denials++;
        throw new DOMException("quota", "QuotaExceededError");
      }
      (this === window.localStorage ? local : session)(key, value);
    });
  afterCase(() => {
    spy.mockRestore();
  });
  return (count: number) => {
    spy.mockRestore();
    expect(denials).toBe(count);
    const action = report.mock.calls.find(
      ([message]) => message === "Your draft hasn't been saved.",
    )?.[1]?.action;
    if (
      typeof action !== "object" ||
      action === null ||
      !("onClick" in action) ||
      typeof action.onClick !== "function"
    )
      throw new Error("Missing retry action");
    const click = action.onClick;
    return () => {
      Reflect.apply(click, action, [
        new MouseEvent("click", { cancelable: true }),
      ]);
    };
  };
}

export function clickSaveRetry(action: unknown): void {
  if (!isRecord(action) || typeof action.onClick !== "function")
    throw new Error("Missing recovery retry");
  Reflect.apply(action.onClick, action, [
    new MouseEvent("click", { cancelable: true }),
  ]);
}

export const saved = () =>
  navigator.locks.request("traycer-account-retirement", () => undefined);

export function installPhoneDraftFixture(): void {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    return installDraftStorageLock();
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
}
