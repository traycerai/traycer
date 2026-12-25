import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  bindComposerDraftHost,
  bindInterviewDraftHost,
  bindLandingAdoptionHost,
  bindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  composerDocument,
  interviewDocument,
  landingDocument,
  newChatDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

export const RIG_ADDRESS = { epicId: "epic-1", chatId: "chat-1" };
export const RIG_BLOCK_ID = "block-1";

/** What a store holds for the one draft a rig writes. */
export interface HeldRigDraft {
  readonly draftId: string;
  readonly text: string;
  readonly hostRevision: number;
  readonly numberedBy: "cloud" | undefined;
  readonly unsaved: boolean;
  readonly lastTouchedAt: number;
}

/** One of the four kinds of draft, written and read through its real store. */
export interface DraftKindRig {
  readonly name: string;
  /** Types `text` on the surface bound to `hostId`; answers the draft's id. */
  readonly type: (hostId: string, text: string) => string;
  readonly held: () => HeldRigDraft | null;
  /** Another device's copy of the draft, or of a draft for the same place. */
  readonly document: (
    draftId: string,
    revision: number,
    text: string,
  ) => DraftDocument;
  readonly textOf: (write: DraftWrite | DraftDocument) => string;
}

function textOfContent(content: unknown): string {
  return JSON.stringify(content).match(/"text":"([^"]*)"/)?.[1] ?? "";
}

function textOfWrite(write: DraftWrite | DraftDocument): string {
  if (write.kind === "interview")
    return write.portable.answers[0]?.otherText ?? "";
  return textOfContent(write.portable.content);
}

function onComputer(document: DraftDocument, hostId: string): DraftDocument {
  return {
    ...document,
    ownerHostId: hostId,
    adoption: { state: "adopted", hostId },
  };
}

function heldFields(draft: {
  readonly hostRevision: number;
  readonly numberedBy?: "cloud" | undefined;
  readonly generation: number;
  readonly syncedGeneration: number;
  readonly lastTouchedAt: number;
}) {
  return {
    hostRevision: draft.hostRevision,
    numberedBy: draft.numberedBy,
    unsaved: draft.generation > draft.syncedGeneration,
    lastTouchedAt: draft.lastTouchedAt,
  };
}

/** The four rigs for computer `computerId`. */
export function draftKindRigs(computerId: string): readonly DraftKindRig[] {
  const landing: DraftKindRig = {
    name: "a Start page draft",
    type: (hostId, text) => {
      bindLandingAdoptionHost(hostId);
      const id =
        useLandingDraftStore.getState().drafts[0]?.id ??
        useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
      return id;
    },
    held: () => {
      const draft = useLandingDraftStore.getState().drafts.at(0);
      return draft === undefined
        ? null
        : {
            ...heldFields(draft),
            draftId: draft.id,
            text: textOfContent(draft.content),
          };
    },
    document: (draftId, revision, text) =>
      onComputer(landingDocument(draftId, revision, text), computerId),
    textOf: textOfWrite,
  };
  const composer: DraftKindRig = {
    name: "a composer draft",
    type: (hostId, text) => {
      bindComposerDraftHost(RIG_ADDRESS, hostId);
      useComposerDraftStore
        .getState()
        .setSnapshot(RIG_ADDRESS, typed(text), null);
      const id = composer.held()?.draftId;
      if (id === undefined) throw new Error("the composer minted no draft");
      return id;
    },
    held: () => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(RIG_ADDRESS)];
      return draft === undefined || draft.draftId === null
        ? null
        : {
            ...heldFields(draft),
            draftId: draft.draftId,
            text: textOfContent(draft.content),
          };
    },
    document: (draftId, revision, text) => {
      const document = composerDocument(draftId, revision, RIG_ADDRESS);
      if (document.kind !== "chat-composer") throw new Error("fixture kind");
      return onComputer(
        {
          ...document,
          portable: { ...document.portable, content: typed(text) },
        },
        computerId,
      );
    },
    textOf: textOfWrite,
  };
  const question: DraftKindRig = {
    name: "a question's answers",
    type: (hostId, text) => {
      bindInterviewDraftHost(RIG_ADDRESS, RIG_BLOCK_ID, hostId);
      useInterviewDraftStore.getState().saveDraft(RIG_ADDRESS, RIG_BLOCK_ID, {
        pageIndex: 0,
        answers: [
          {
            questionIdentity: "question-1",
            selected: [],
            otherText: text,
            otherSelected: true,
          },
        ],
      });
      const id = question.held()?.draftId;
      if (id === undefined) throw new Error("the question minted no draft");
      return id;
    },
    held: () => {
      const draft = selectInterviewDraft(
        useInterviewDraftStore.getState().draftsByAddress,
        RIG_ADDRESS,
        RIG_BLOCK_ID,
      );
      return draft === null
        ? null
        : {
            ...heldFields(draft),
            draftId: draft.draftId,
            text: draft.answers[0]?.otherText ?? "",
          };
    },
    document: (draftId, revision, text) => {
      const document = interviewDocument(
        draftId,
        revision,
        RIG_ADDRESS,
        RIG_BLOCK_ID,
      );
      if (document.kind !== "interview") throw new Error("fixture kind");
      return onComputer(
        {
          ...document,
          portable: {
            pageIndex: 0,
            answers: [
              {
                questionIdentity: "question-1",
                selected: [],
                otherText: text,
                otherSelected: true,
              },
            ],
          },
        },
        computerId,
      );
    },
    textOf: textOfWrite,
  };
  const newChat: DraftKindRig = {
    name: "a new-chat dialog",
    type: (hostId, text) => {
      bindNewChatDraftHost(RIG_ADDRESS.epicId, hostId);
      useNewConversationModalStore
        .getState()
        .setContent(RIG_ADDRESS.epicId, typed(text));
      const id = newChat.held()?.draftId;
      if (id === undefined) throw new Error("the dialog minted no draft");
      return id;
    },
    held: () => {
      const patch =
        useNewConversationModalStore.getState().draftPatchesByEpicId[
          RIG_ADDRESS.epicId
        ];
      return patch === undefined || patch.draftId === null
        ? null
        : {
            ...heldFields(patch),
            draftId: patch.draftId,
            text: textOfContent(patch.content),
          };
    },
    document: (draftId, revision, text) => {
      const document = newChatDocument(draftId, revision, RIG_ADDRESS.epicId);
      if (document.kind !== "new-chat") throw new Error("fixture kind");
      return onComputer(
        {
          ...document,
          portable: { ...document.portable, content: typed(text) },
        },
        computerId,
      );
    },
    textOf: textOfWrite,
  };
  return [landing, composer, question, newChat];
}
