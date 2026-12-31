import { useRef, useState, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  BrowserAnnotationRecord,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import { ChatComposerAttachmentsStrip } from "@/components/chat/composer/chat-composer-attachments-strip";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { buildArtifactQuoteBlocks } from "@/components/chat/quote/append-artifact-quote-to-draft";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { buildTerminalQuoteBlocks } from "@/components/chat/quote/append-terminal-quote-to-draft";
import { ComposerArea } from "@/components/home/composer/composer-shell";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import { SavedConversation } from "./saved-conversation";
import { SAVED_CONVERSATION_VIEWER_ID } from "./saved-conversation-messages";

/**
 * WHAT IS ATTACHED TO A MESSAGE, BEFORE AND AFTER IT IS SENT.
 *
 * `?where=box` is the message box with its real editor, draft store and
 * attachments; `?where=sent` the same attachments in a sent message, drawn by
 * the real transcript (`&chat=bot` for a bot's conversation). `?images=9`,
 * `?comments=12`, `?pages=3`, `?canvas=1` and `?quotes=pr,artifact` choose
 * what is attached, and `?theme=light` the theme. The pictures are painted
 * here and read back from the app's own image store.
 */
const PARAMS = new URLSearchParams(window.location.search);
const count = (name: string): number => Number(PARAMS.get(name) ?? "0");

const COMMENTS = [
  "The petals should fade out softly at the edge, not stop dead",
  "Too much space above this heading",
  "Use the same green as the button",
  "This label is hard to read on the photo",
  "Can the sun be a little lower?",
  "Align these two cards",
  "The stems look cut off here",
  "Make this the first thing people see",
  "Wrong font",
  "Add a caption under the picture",
  "This arrow points the wrong way",
  "Remove the shadow",
];
const PAGES = [
  { title: "Flower field", url: "http://localhost:5173/" },
  { title: "Pricing", url: "http://localhost:5173/pricing" },
  { title: "Contact us", url: "http://localhost:5173/contact" },
];
const HUES = [150, 28, 265, 340, 200, 48, 110, 300, 12];

/** A picture that reads as a piece of a page at any size. */
async function paint(index: number): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 640;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("no 2d context for the fixture");
  const hue = HUES[index % HUES.length];
  const sky = context.createLinearGradient(0, 0, 0, 640);
  sky.addColorStop(0, `hsl(${String(hue)} 60% 72%)`);
  sky.addColorStop(1, `hsl(${String(hue + 40)} 55% 45%)`);
  context.fillStyle = sky;
  context.fillRect(0, 0, 960, 640);
  for (let flower = 0; flower < 9; flower += 1) {
    const x = 90 + flower * 100;
    const y = 420 + ((flower * 67 + index * 31) % 130);
    context.fillStyle = `hsl(${String(hue + 180)} 70% 82%)`;
    for (let petal = 0; petal < 6; petal += 1) {
      const angle = (petal * Math.PI) / 3;
      context.beginPath();
      context.arc(
        x + Math.cos(angle) * 26,
        y + Math.sin(angle) * 26,
        20,
        0,
        Math.PI * 2,
      );
      context.fill();
    }
    context.fillStyle = "#f6c945";
    context.beginPath();
    context.arc(x, y, 16, 0, Math.PI * 2);
    context.fill();
  }
  context.fillStyle = "rgb(255 255 255 / 0.9)";
  context.fillRect(80, 80, 460, 34);
  context.fillRect(80, 134, 320, 22);
  context.strokeStyle = "#e5484d";
  context.lineWidth = 8;
  context.strokeRect(60, 60, 500, 116);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/png");
  });
  if (blob === null) throw new Error("the fixture picture did not encode");
  return new Uint8Array(await blob.arrayBuffer());
}

const write = startImageWrite();
const missing = PARAMS.get("missing") === "1";
async function store(index: number): Promise<string> {
  if (missing) return "0".repeat(63) + String(index % 10);
  return write.put(await paint(index));
}

const imageHashes = await Promise.all(
  Array.from({ length: count("images") }, (_, index) => store(index)),
);
const canvasComments = count("canvas");
const commentCount = count("comments") + canvasComments;
const commentHashes = await Promise.all(
  Array.from({ length: commentCount }, (_, index) => store(index + 3)),
);

const records: ReadonlyArray<BrowserAnnotationRecord> = commentHashes.map(
  (imageHash, index) => {
    const base = {
      kind: "browser-annotation" as const,
      annotationId: `comment-${String(index + 1)}`,
      capturedAt: 1,
      comment:
        PARAMS.get("words") === "none" ? "" : COMMENTS[index % COMMENTS.length],
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: `comment-${String(index + 1)}.png`,
      imageHash,
      droppedElementCount: 0,
    };
    if (index >= count("comments")) {
      return {
        ...base,
        source: {
          kind: "canvas" as const,
          artifactId: "artifact-checkout",
          artifactTitle: "Checkout redesign",
          boardPath: "boards/payment.html",
          canvasPage: null,
        },
      };
    }
    const page = PAGES[index % Math.max(1, count("pages"))];
    const source = {
      tabId: "tab-1",
      sessionId: "session-1",
      origin: "http://localhost:5173",
      pageUrl: page.url,
      pageTitle: page.title,
    };
    return { ...base, ...source, source: { kind: "browser", ...source } };
  },
);

function prQuote(line: string, body: string): JsonContent {
  return buildQuoteBlockquote({
    text: `PR acme/garden#482\ninline comment maria\n${line}\n\n${body}`,
    fenceLanguage: null,
  });
}
const BLANK: JsonContent = { type: "paragraph" };
const QUOTES: Readonly<Record<string, ReadonlyArray<JsonContent>>> = {
  pr: [
    prQuote("src/field.tsx:42", "This runs on every frame. Can we memoize it?"),
    BLANK,
  ],
  prs: [
    prQuote("src/field.tsx:42", "This runs on every frame. Can we memoize it?"),
    BLANK,
    prQuote("src/petal.tsx:9", "Name this after what it draws."),
    BLANK,
    prQuote("src/petal.tsx:31", "Dead code since the last change."),
    BLANK,
  ],
  chats: [
    "I moved the sun behind the hill and kept the old colours.",
    "The petals now load with the field.",
    "The build is green.",
  ].flatMap((text) => [
    buildQuoteBlockquote({ text, fenceLanguage: null }),
    BLANK,
  ]),
  artifact: buildArtifactQuoteBlocks({
    artifactKind: "spec",
    artifactId: "artifact-plan",
    artifactTitle: "Garden plan",
    artifactStatus: null,
    epicId: "saved-conversation-epic",
    blocks: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "The field loads the first twenty flowers, then the rest as the reader scrolls.",
          },
        ],
      },
    ],
  }),
  terminal: buildTerminalQuoteBlocks({
    terminalId: "terminal-1",
    terminalTitle: "bun run build",
    terminalCwd: null,
    epicId: "saved-conversation-epic",
    text: "error: Could not resolve './petal'\n  at src/field.tsx:3:22",
  }),
  chat: [
    buildQuoteBlockquote({
      text: "I moved the sun behind the hill and kept the old colours.",
      fenceLanguage: null,
    }),
    BLANK,
  ],
};

const text = PARAMS.get("text") ?? "Fix these, please";
const content: JsonContent = {
  type: "doc",
  content: [
    ...(PARAMS.get("quotes") ?? "")
      .split(",")
      .flatMap((name) => QUOTES[name] ?? []),
    {
      type: "paragraph",
      content: [
        ...(text.length > 0 ? [{ type: "text", text }] : []),
        ...imageHashes.map((hash, index) => ({
          type: "imageAttachment",
          attrs: {
            id: `image-${String(index + 1)}`,
            fileName: `screenshot-${String(index + 1)}.png`,
            mimeType: "image/png",
            size: 1_000,
            hash,
            b64content: null,
          },
        })),
      ],
    },
  ],
};

const ADDRESS = { epicId: "attachments-epic", chatId: "attachments-chat" };
useComposerDraftStore.getState().replaceDraft(ADDRESS, content, null);
useComposerDraftStore.getState().restoreBrowserAnnotations(ADDRESS, records);

function Box(): ReactNode {
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [current, setCurrent] = useState(content);
  return (
    <div className="flex min-h-safe-dvh w-full flex-col justify-end bg-canvas p-4 text-canvas-foreground">
      <div className="mx-auto w-full max-w-3xl">
        <ComposerArea
          pickerStore={pickerStore}
          overlay={null}
          utilityRail={null}
          attachmentsStrip={
            <ChatComposerAttachmentsStrip
              content={current}
              draftAddress={ADDRESS}
              hostId={null}
              editingQueueItemId={null}
              onCancelQueueEdit={null}
              queueEditNote={null}
              onRemoveImage={(id) =>
                editorRef.current?.removeImageAttachmentById(id)
              }
              onRestoreContent={(before) =>
                editorRef.current?.setContent(before, null)
              }
            />
          }
          editor={
            <ComposerPromptEditor
              ref={editorRef}
              initialContent={content}
              initialSelection={null}
              pickerStore={pickerStore}
              placeholder="Ask anything"
              editorClassName="min-h-16 w-full text-ui"
              isActive
              disabled={false}
              slashProviderId="claude"
              hasPastedImageBytes={null}
              ingestPastedComposerImages={null}
              stabilizeImageAttachmentCaret={false}
              onDocumentChange={setCurrent}
              onSelectionChange={() => undefined}
              onSubmit={() => undefined}
              onPaste={() => undefined}
              onDragOver={() => undefined}
              onDrop={() => undefined}
              onKeyDown={undefined}
              onFocus={() => undefined}
              onBlur={() => undefined}
              onEditorReady={null}
            />
          }
          toolbar={null}
          expansion={null}
        />
      </div>
    </div>
  );
}

const SENT: Message = {
  role: "user",
  messageId: "message-1",
  sender: { type: "user", userId: SAVED_CONVERSATION_VIEWER_ID },
  message: { kind: "user", content, browserAnnotations: [...records] },
  timestamp: 1_000,
  sessionAnchor: null,
};

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "message-attachments",
  extra: {},
});

export function Fixture(): ReactNode {
  return PARAMS.get("where") === "sent" ? (
    <SavedConversation
      botName="Garden helper"
      kind={PARAMS.get("chat") === "bot" ? "bot" : "agent"}
      messages={[SENT]}
      hidden={null}
    />
  ) : (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <Box />
    </FixtureProviders>
  );
}

mountFixturePage(() => <Fixture />);
