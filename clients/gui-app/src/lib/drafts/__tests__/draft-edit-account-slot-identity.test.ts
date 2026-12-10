import { expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  BLOCK_ID,
  doc,
  draftSurfaces,
  HOST_ID,
  openBrowserWindow,
  openBrowserWindowWithListing,
  type DraftSurface,
} from "./draft-edit-account.fixture";
import { HASH_A } from "./draft-edit-account.test-helpers";

function documentFields(
  draftId: string,
  target: DraftDocument["target"],
): Omit<Extract<DraftDocument, { kind: "landing" }>, "kind" | "portable"> {
  return {
    draftId,
    target,
    revision: 4,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: HOST_ID,
    origin: "own",
    adoption: { state: "adopted", hostId: HOST_ID },
    publication: {
      status: "current",
      lastPublishedAt: 1,
      publishedRevision: 4,
      halted: null,
    },
  };
}

function listedDocument(
  surface: DraftSurface,
  draftId: string,
  text: string,
): DraftDocument {
  if (surface.name === "interview") {
    return {
      ...documentFields(draftId, {
        epicId: ADDRESS.epicId,
        chatId: ADDRESS.chatId,
        blockId: BLOCK_ID,
      }),
      kind: "interview",
      portable: {
        pageIndex: 0,
        answers: [
          {
            questionIdentity: "q-1",
            selected: [],
            selectedOptionIndices: [],
            otherText: text,
            otherSelected: true,
          },
        ],
      },
    };
  }
  if (surface.name === "new agent") {
    return {
      ...documentFields(draftId, {
        epicId: ADDRESS.epicId,
        chatId: null,
        blockId: null,
      }),
      kind: "new-chat",
      portable: {
        content: doc(text),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
  }
  throw new Error(`unsupported surface: ${surface.name}`);
}

const identitySurfaces = draftSurfaces.filter(
  ({ name }) => name === "interview" || name === "new agent",
);

it.each(identitySurfaces)(
  "keeps A's dirty $name identity when B lists a different id for the same slot",
  async (surface) => {
    const author = await openBrowserWindow(ACCOUNT_A);
    surface.type(author, "unsent answer by A");
    const originalId = surface.row(author).draftId;
    author.close();

    const authorDocument = listedDocument(
      surface,
      originalId,
      "answer saved by A",
    );
    const otherDocument = listedDocument(
      surface,
      `b-${surface.name.replaceAll(" ", "-")}`,
      "different B draft",
    );
    const other = await openBrowserWindowWithListing(ACCOUNT_B, (owner) =>
      owner === ACCOUNT_B ? [otherDocument] : [],
    );
    surface.mount(other);
    await other.connect();

    expect(surface.row(other)).toEqual({
      draftId: originalId,
      dirty: true,
      editAccount: HASH_A,
    });
    expect(other.upserts()).toEqual([]);
    other.close();

    const returning = await openBrowserWindowWithListing(ACCOUNT_A, (owner) =>
      owner === ACCOUNT_A ? [authorDocument] : [],
    );
    surface.mount(returning);
    await returning.connect();

    expect(surface.row(returning).draftId).toBe(originalId);
    expect(returning.upserts()).toEqual([
      { draftId: originalId, owner: ACCOUNT_A },
    ]);
  },
);
