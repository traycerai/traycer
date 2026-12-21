import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  insertAppMessageDraft,
  useAppMessageDraftName,
} from "../app-message-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyComposerHostDocument,
  useComposerDraftStore,
} from "../composer-draft-store";
import {
  applyInterviewHostDocument,
  useInterviewDraftStore,
} from "../interview-draft-store";

const COMPOSER_ROOT = "traycer-gui-app:composer-drafts-by-task";
function storedComposerBytes(): string {
  return storedKeys()
    .filter((k) => k.startsWith(COMPOSER_ROOT))
    .map((k) => localStorage.getItem(k))
    .join("");
}
const INTERVIEW_PREFIX = "traycer-gui-app:interview-drafts-by-task";
const NO_TASK: ChatDraftAddress = { epicId: "", chatId: "chat-1" };
const NO_CHAT: ChatDraftAddress = { epicId: "task-1", chatId: "" };

const TEXT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "typed" }] }],
};

const ANNOTATION = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-ann",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

function storedKeys(): ReadonlyArray<string> {
  const keys: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function reset(): void {
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
}

beforeEach(() => {
  reset();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: "user-empty-address",
      username: "user-empty-address",
    },
  });
});
afterEach(reset);

describe.each([
  ["an empty task", NO_TASK],
  ["an empty chat", NO_CHAT],
])("a chat draft addressed with %s", (_name, address) => {
  it("is saved by no composer action, in the store or in storage, and throws nothing", () => {
    const composer = useComposerDraftStore.getState();

    expect(() => {
      composer.setSnapshot(address, TEXT, null);
      composer.replaceDraft(address, TEXT, null);
      composer.addBrowserAnnotation(address, ANNOTATION);
    }).not.toThrow();

    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(
      window.localStorage.getItem("traycer-gui-app:composer-drafts-by-task") ??
        "",
    ).not.toContain("typed");
    expect(storedComposerBytes()).not.toContain("typed");
  });

  it("is saved by no interview draft write, in the store or in storage", () => {
    expect(() => {
      useInterviewDraftStore
        .getState()
        .saveDraft(address, "block-1", { pageIndex: 0, answers: [] });
    }).not.toThrow();

    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(
      storedKeys().filter((key) => key.startsWith(INTERVIEW_PREFIX)),
    ).toEqual([]);
  });

  it("is saved by no app message, in the composer or in the app-message record", () => {
    expect(() => {
      insertAppMessageDraft(address, "an app", "hello");
    }).not.toThrow();

    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(
      renderHook(() => useAppMessageDraftName(address)).result.current,
    ).toBeNull();
  });
});

const HOST_DOCUMENT_BASE = {
  revision: 1,
  lastTouchedAt: 1,
  workspace: null,
  ownerHostId: "host-a",
  origin: "own",
  adoption: { state: "adopted", hostId: "host-a" },
  supersedes: null,
  publication: {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
} as const;

function composerHostDocument(address: ChatDraftAddress): DraftDocument {
  return {
    ...HOST_DOCUMENT_BASE,
    draftId: "composer-doc",
    kind: "chat-composer",
    target: { ...address, blockId: null },
    portable: {
      content: TEXT,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function interviewHostDocument(address: ChatDraftAddress): DraftDocument {
  return {
    ...HOST_DOCUMENT_BASE,
    draftId: "interview-doc",
    kind: "interview",
    target: { ...address, blockId: "block-1" },
    portable: { pageIndex: 0, answers: [] },
  };
}

it("keeps mirrored draft IDs and addresses them to the migrated chat", () => {
  const old = {
    epicId: "task-1",
    chatId: "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
  };
  const key = chatDraftKey({
    ...old,
    chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
  });
  expect(applyComposerHostDocument(composerHostDocument(old))).toBe(true);
  expect(applyInterviewHostDocument(interviewHostDocument(old))).toBe(true);
  expect(useComposerDraftStore.getState().drafts[key]?.draftId).toBe(
    "composer-doc",
  );
  expect(
    useInterviewDraftStore.getState().draftsByAddress[key]?.["block-1"]
      ?.draftId,
  ).toBe("interview-doc");
});

describe("a host chat-composer document", () => {
  it("lands under a real task and chat", () => {
    expect(
      applyComposerHostDocument(
        composerHostDocument({ epicId: "task-1", chatId: "chat-1" }),
      ),
    ).toBe(true);

    expect(Object.keys(useComposerDraftStore.getState().drafts)).toHaveLength(
      1,
    );
    expect(
      window.localStorage.getItem(
        phoneDraftRowKey(
          COMPOSER_ROOT,
          "user-empty-address",
          "drafts",
          stampDraftKey(
            "user-empty-address",
            chatDraftKey({ epicId: "task-1", chatId: "chat-1" }),
          ),
        ),
      ),
    ).toContain("composer-doc");
    expect(localStorage.getItem(COMPOSER_ROOT) ?? "").not.toContain(
      "composer-doc",
    );
  });

  it.each([
    ["an empty task", NO_TASK],
    ["an empty chat", NO_CHAT],
  ])("with %s is refused and saves no row", (_name, address) => {
    expect(applyComposerHostDocument(composerHostDocument(address))).toBe(
      false,
    );

    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(
      window.localStorage.getItem("traycer-gui-app:composer-drafts-by-task") ??
        "",
    ).not.toContain("composer-doc");
    expect(storedComposerBytes()).not.toContain("composer-doc");
  });
});

describe("a host interview document", () => {
  it("lands under a real task and chat", () => {
    applyInterviewHostDocument(
      interviewHostDocument({ epicId: "task-1", chatId: "chat-1" }),
    );

    expect(
      Object.keys(useInterviewDraftStore.getState().draftsByAddress),
    ).toHaveLength(1);
    expect(
      storedKeys().filter((key) => key.startsWith(INTERVIEW_PREFIX)),
    ).toHaveLength(1);
  });

  it.each([
    ["an empty task", NO_TASK],
    ["an empty chat", NO_CHAT],
  ])("with %s saves no row", (_name, address) => {
    applyInterviewHostDocument(interviewHostDocument(address));

    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(
      storedKeys().filter((key) => key.startsWith(INTERVIEW_PREFIX)),
    ).toEqual([]);
  });
});
