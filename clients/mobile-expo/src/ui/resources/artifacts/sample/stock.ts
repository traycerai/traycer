import { encodePdfCommentBox } from "@/components/epic-canvas/pdf-preview/pdf-comment-anchor";
import type { ArtifactVersionObservationEntry } from "@traycer/protocol/host/epic/artifact-versions";
import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import type { HtmlArtifactVersion } from "@traycer/protocol/host/epic/html-artifact-versions";
import type {
  EpicArtifactRecord,
  EpicCommentThreadRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { pdfFile, pictureFile, soundFile, type Box } from "./media";
import { createObjects, type SampleObjects } from "./objects";
import { slideFile, wordFile } from "./office";
import { BOARDS, PAGE, PAGE_BEFORE } from "./pages";
import {
  CHECKS,
  DECK,
  LEDGER,
  LEDGER_BEFORE,
  LETTER,
  PLAN,
  PLAN_BEFORE,
  QUOTED,
  REMOVED,
  REPORT,
  REVIEW,
  STORY,
} from "./words";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Bodies the computer never gives, to see what the app says then. */
export const NEVER_LOADS = "waiting";
export const FAILS = "broken";
export const PLAN_ID = "plan";
/** The page a reply of the sample shows. */
export const PAGE_ID = "results";

export interface MarkdownVersion {
  readonly entry: ArtifactVersionObservationEntry;
  readonly words: string;
}
export interface Removed {
  readonly artifact: EpicArtifactRecord;
  readonly deleteId: string;
  readonly deletedAt: number;
  readonly words: string | null;
}

/** What a sample task holds before anyone changes it. */
export interface Stock {
  readonly artifacts: readonly EpicArtifactRecord[];
  /** The text of each markdown artifact, by its id. */
  readonly words: Readonly<Record<string, string>>;
  readonly picture: ArtifactObjectRef | null;
  readonly threads: readonly EpicCommentThreadRecord[];
  readonly layouts: Readonly<Record<string, CanvasLayoutSnapshot>>;
  /** Newest first. */
  readonly versions: Readonly<Record<string, readonly MarkdownVersion[]>>;
  readonly pages: Readonly<Record<string, readonly HtmlArtifactVersion[]>>;
  readonly files: Readonly<Record<string, readonly FileArtifactVersion[]>>;
  readonly removed: readonly Removed[];
}

function common(
  id: string,
  title: string,
  parentId: string | null,
  age: number,
) {
  const at = Date.now() - age;
  return {
    id,
    title,
    parentId,
    folderName: id,
    createdAt: at - DAY,
    updatedAt: at,
    revision: 1,
    createdManually: false,
    layout: "folder",
  } as const;
}

export function comment(id: string, author: string, words: string, at: number) {
  return {
    commentId: id,
    author: {
      userId: author,
      fallbackHandle: author === "sam" ? "Sam" : "You",
    },
    createdAt: at,
    updatedAt: null,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: words }] },
      ],
    },
  };
}

function thread(
  artifactId: string,
  threadId: string,
  resolved: boolean,
  data: Omit<EpicCommentThreadRecord["data"], "createdByUserId">,
  comments: readonly (readonly [author: string, words: string])[],
): EpicCommentThreadRecord {
  const at = Date.now() - 3 * HOUR;
  return {
    artifactId,
    threadId,
    resolved,
    revision: 1,
    createdAt: at,
    data: { createdByUserId: "sam", ...data },
    comments: comments.map(([author, words], index) =>
      comment(`${threadId}-${index}`, author, words, at + index * 9 * MINUTE),
    ),
  };
}

const phone: readonly Box[] = [
  [0, 0, 600, 400, 0xe8ecf4],
  [200, 20, 200, 360, 0x1f2328],
  [208, 28, 184, 344, 0xffffff],
  [220, 60, 120, 14, 0x1f2328],
  [220, 90, 160, 60, 0xdbe6ff],
  [220, 160, 160, 60, 0xdff5ea],
  [220, 316, 160, 40, 0x2563eb],
];

const layout: CanvasLayoutSnapshot = {
  v: 1,
  title: "Checkout screens",
  pages: [
    { id: "phone", name: "Phone", pos: "a0" },
    { id: "wide", name: "Computer", pos: "a1" },
  ],
  boards: {
    "boards/cart.html": {
      x: 0,
      y: 0,
      w: 390,
      h: 700,
      page: "phone",
      pos: "a0",
      title: "1. Cart",
      is_interactive: true,
    },
    "boards/address.html": {
      x: 470,
      y: 0,
      w: 390,
      h: 700,
      page: "phone",
      pos: "a1",
      title: "2. Delivery",
      is_interactive: true,
    },
    "boards/form.html": {
      x: 470,
      y: 800,
      w: 390,
      h: 700,
      page: "phone",
      pos: "a2",
      title: "2b. New address",
      is_interactive: true,
    },
    "boards/payment.html": {
      x: 940,
      y: 0,
      w: 390,
      h: 700,
      page: "phone",
      pos: "a3",
      title: "3. Payment",
      is_interactive: true,
    },
    "boards/wide.html": {
      x: 0,
      y: 0,
      w: 1100,
      h: 700,
      page: "wide",
      pos: "a4",
      title: "All steps",
    },
  },
  notes: {
    heading: {
      type: "title",
      x: 0,
      y: -140,
      page: "phone",
      text: "Checkout in two taps",
      size: 48,
    },
    why: {
      type: "sticky",
      x: 0,
      y: 800,
      w: 260,
      h: 200,
      page: "phone",
      text: "The total stays in view on every screen.",
      color: "#fde68a",
    },
    onward: {
      type: "arrow",
      x: 395,
      y: 350,
      x2: 465,
      y2: 350,
      page: "phone",
    },
  },
  order: [
    "boards/cart.html",
    "boards/address.html",
    "boards/form.html",
    "boards/payment.html",
    "boards/wide.html",
  ],
  extra: {},
};

const phonePicture = (): Uint8Array => pictureFile(600, 400, phone);
const pageFiles = (texts: Readonly<Record<string, string>>) => ({
  ...texts,
  "picture.png": phonePicture(),
});

/** The files of the page as it is now, for a reply that shows it. */
export function samplePage(capturedAt: number) {
  return createObjects().folder(pageFiles(PAGE), capturedAt);
}

/** Artifacts whose bodies stay loading or fail. */
const unread: readonly EpicArtifactRecord[] = [
  {
    ...common(NEVER_LOADS, "A document that does not arrive", null, DAY),
    kind: "spec",
  },
  {
    ...common(FAILS, "A document that fails to load", null, DAY),
    kind: "spec",
  },
];

/** One artifact of every kind. A `full` one has those that never open too. */
export async function fullStock(
  objects: SampleObjects,
  userId: string,
  full: boolean,
): Promise<Stock> {
  const now = Date.now();
  const image = objects.add(phonePicture(), "image/png");
  const page = objects.folder(pageFiles(PAGE), now - HOUR);
  const pageBefore = objects.folder(pageFiles(PAGE_BEFORE), now - 2 * DAY);
  const canvas = objects.folder(
    { ...BOARDS, "canvas.json": JSON.stringify(layout) },
    now - 2 * HOUR,
  );
  const report = objects.add(pdfFile(REPORT), "application/pdf");
  const deck = objects.add(
    await slideFile(DECK),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  const letter = objects.add(
    await wordFile(LETTER),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  const sound = objects.add(soundFile([262, 330, 392, 523]), "audio/wav");
  const code = objects.add(LEDGER, "text/plain");
  const codeBefore = objects.add(LEDGER_BEFORE, "text/plain");
  const planNow = objects.add(PLAN, "text/markdown");
  const planBefore = objects.add(PLAN_BEFORE, "text/markdown");
  const file = (
    id: string,
    name: string,
    object: ArtifactObjectRef,
    age: number,
  ): EpicArtifactRecord => ({
    ...common(id, name, null, age),
    kind: "file",
    layout: "file",
    relativePath: name,
    folderName: name,
    object,
  });
  const markdownVersion = (
    number: number,
    object: ArtifactObjectRef,
    parent: ArtifactObjectRef | null,
    words: string,
    provenance: ArtifactVersionObservationEntry["provenance"],
  ): MarkdownVersion => ({
    entry: {
      observationId: `plan-${number}`,
      contentHash: object.sha256,
      serializerVersion: 1,
      parentContentHash: parent?.sha256 ?? null,
      provenance,
      captureStreamId: "sample",
      localSeq: number,
      capturedAt: now - (3 - number) * DAY,
      available: true,
      degraded: false,
    },
    words,
  });
  return {
    artifacts: [
      { ...common(PLAN_ID, "Checkout plan", null, HOUR), kind: "spec" },
      {
        ...common("small-screen-checks", "Small screen checks", PLAN_ID, HOUR),
        kind: "ticket",
        status: 1,
        assignee: "",
      },
      {
        ...common("saved-card", "Pay with a saved card", PLAN_ID, 2 * HOUR),
        kind: "story",
        status: 0,
        assignee: "",
      },
      {
        ...common(
          "form-review",
          "Review of the address form at the largest text size on a small phone",
          "small-screen-checks",
          3 * HOUR,
        ),
        kind: "review",
      },
      {
        ...common(PAGE_ID, "Checkout results", null, HOUR),
        kind: "html",
        head: page,
      },
      {
        ...common("screens", "Checkout screens", null, 2 * HOUR),
        kind: "canvas",
        head: canvas,
      },
      file("report", "Checkout report.pdf", report, 3 * HOUR),
      file("deck", "Checkout in two taps.pptx", deck, 4 * HOUR),
      file("letter", "Release notes.docx", letter, 5 * HOUR),
      file("phone", "Small phone.png", image, 6 * HOUR),
      file("sound", "Payment sound.wav", sound, 7 * HOUR),
      file("ledger", "total.ts", code, 8 * HOUR),
      ...(full ? unread : []),
    ],
    words: {
      [PLAN_ID]: PLAN,
      "small-screen-checks": CHECKS,
      "saved-card": STORY,
      "form-review": REVIEW,
    },
    picture: image,
    threads: [
      thread(PLAN_ID, "address", false, { quotedText: QUOTED }, [
        ["sam", "Does the apartment number stay visible?"],
        [userId, "Yes, it wraps onto the next line."],
      ]),
      thread(
        PLAN_ID,
        "earlier",
        true,
        { quotedText: "words that were removed since" },
        [["sam", "This sentence was hard to read."]],
      ),
      thread(
        PAGE_ID,
        "seconds",
        false,
        {
          anchorKind: "element",
          artboard: "index.html",
          elementId: "lead",
          quotedText: "Payment took 41 seconds on average.",
          label: "Payment took 41 seconds on average.",
        },
        [["sam", "Is this with a saved address?"]],
      ),
      thread(
        PAGE_ID,
        "step",
        false,
        {
          anchorKind: "element",
          artboard: "details.html",
          elementId: "step-9",
          quotedText: "Step 9",
          label: "Step 9",
        },
        [["sam", "This one is further down the second page."]],
      ),
      thread(
        "screens",
        "button",
        false,
        {
          anchorKind: "element",
          artboard: "boards/address.html",
          elementId: "next",
          quotedText: "Use this address",
          label: "Use this address",
        },
        [
          ["sam", "Can this say where the parcel goes?"],
          [userId, "Yes, I’ll add the street."],
        ],
      ),
      thread(
        "screens",
        "spot",
        false,
        {
          anchorKind: "canvas-point",
          page: "phone",
          x: 200,
          y: 900,
          noteId: "why",
          label: "Note",
        },
        [["sam", "Also when the discount changes it."]],
      ),
      thread(
        "report",
        "number",
        false,
        {
          anchorKind: "element",
          artboard: "Page 3",
          elementId: encodePdfCommentBox(report.sha256, {
            left: 900,
            top: 1180,
            right: 6400,
            bottom: 1420,
          }),
          quotedText: "Nine people had a saved address",
          label: "Page 3",
        },
        [["sam", "Nine of how many?"]],
      ),
      thread(
        "deck",
        "title",
        false,
        {
          anchorKind: "element",
          artboard: "Slide 2",
          elementId: `${deck.sha256}:2`,
          quotedText: "Where people stop",
          label: "Where people stop",
        },
        [["sam", "A shorter title?"]],
      ),
    ],
    layouts: { screens: layout },
    versions: {
      [PLAN_ID]: [
        markdownVersion(2, planNow, planBefore, PLAN, {
          kind: "agent",
          chatId: "check",
          turnId: "check-1",
          harnessId: "claude",
          chatTitle: "Checkout review",
        }),
        markdownVersion(1, planBefore, null, PLAN_BEFORE, {
          kind: "user_session",
          userId,
        }),
      ],
    },
    pages: {
      [PAGE_ID]: [version(2, page), version(1, pageBefore)],
    },
    files: {
      ledger: [
        fileVersion(2, code, now - 8 * HOUR),
        fileVersion(1, codeBefore, now - 2 * DAY),
      ],
    },
    removed: [
      {
        artifact: {
          ...common("old-notes", "Old checkout notes", null, 3 * DAY),
          kind: "spec",
        },
        deleteId: "old-notes-1",
        deletedAt: now - 2 * DAY,
        words: REMOVED,
      },
    ],
  };
}

const idOf = (number: number): string => String(number).padStart(64, "0");

function version(
  versionNumber: number,
  manifest: HtmlArtifactVersion["manifest"],
): HtmlArtifactVersion {
  return {
    id: idOf(versionNumber),
    versionNumber,
    manifest,
    entryPath: "index.html",
  };
}

function fileVersion(
  versionNumber: number,
  object: ArtifactObjectRef,
  capturedAt: number,
): FileArtifactVersion {
  return { id: idOf(versionNumber), versionNumber, object, capturedAt };
}

export const NOTHING: Stock = {
  artifacts: [],
  words: {},
  picture: null,
  threads: [],
  layouts: {},
  versions: {},
  pages: {},
  files: {},
  removed: [],
};
