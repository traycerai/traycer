import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useSentMessageSelection } from "@/components/chat/sent-message-selection";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  createSentImageBytes,
  SentImageBytesContext,
} from "@/lib/composer/sent-image-bytes";
import "@/index.css";

const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const FILE_HASH = "ab".repeat(32);
const IMAGE_HASH = "cd".repeat(32);

interface Scene {
  readonly id: number;
  readonly prompt: JsonContent;
  readonly sent: JsonContent | null;
  readonly reply: string | null;
  readonly second: JsonContent | null;
}

interface CopyObservation {
  twins: boolean;
  labelHidden: boolean;
}

interface ChipProbe {
  ready: boolean;
  selection: { from: number; to: number };
  imageFetches: string[];
  copyObservation: CopyObservation | null;
  show: (preset: string) => void;
  retarget: (preset: string) => void;
  promptJSON: () => JsonContent;
  focusPrompt: () => void;
  releaseImageBytes: (result: "png" | "miss") => void;
  releaseNextImageBytes: (result: "png" | "miss") => void;
  reset: () => void;
}

const probe: ChipProbe = {
  ready: false,
  selection: { from: 0, to: 0 },
  imageFetches: [],
  copyObservation: null,
  show: () => undefined,
  retarget: () => undefined,
  promptJSON: () => EMPTY,
  focusPrompt: () => undefined,
  releaseImageBytes: () => undefined,
  releaseNextImageBytes: () => undefined,
  reset: () => undefined,
};

declare global {
  interface Window {
    __chipSelection: ChipProbe;
  }
}

window.__chipSelection = probe;

const EMPTY: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function tinyPngBytes(): Uint8Array {
  const binary = atob(TINY_PNG);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

// The prompt handle and the scene setter live here, not on the component, so
// the probe the page reads stays a stable object and the image resolver keeps
// one identity. A new resolver identity would drop bytes already fetched.
let editorHandle: ComposerPromptEditorHandle | null = null;
let publishScene: (scene: Scene) => void = () => undefined;
let sceneGeneration = 0;
const imageWaiters: Array<(bytes: Uint8Array | null) => void> = [];

function resolveImageBytes(hash: string): Promise<Uint8Array | null> {
  probe.imageFetches.push(hash);
  return new Promise((resolve) => {
    imageWaiters.push(resolve);
  });
}

function releaseImageBytes(result: "png" | "miss"): void {
  const bytes = result === "png" ? tinyPngBytes() : null;
  const pending = imageWaiters.splice(0);
  for (const resolve of pending) resolve(bytes);
}

function releaseNextImageBytes(result: "png" | "miss"): void {
  const resolve = imageWaiters.shift();
  if (resolve === undefined) throw new Error("no image fetch waiting");
  resolve(result === "png" ? tinyPngBytes() : null);
}

function showPreset(name: string): void {
  if (!Object.hasOwn(PRESETS, name)) {
    throw new Error(`unknown preset ${name}`);
  }
  const preset = PRESETS[name];
  sceneGeneration += 1;
  imageWaiters.splice(0);
  probe.imageFetches = [];
  probe.copyObservation = null;
  editorHandle?.setContent(preset.prompt, null);
  publishScene({ id: sceneGeneration, ...preset });
}

// The sent message stays mounted, so its byte store and any fetch already in
// flight stay too. A completion for twins that have gone must not land on the
// twins drawn since.
function retargetPreset(name: string): void {
  if (!Object.hasOwn(PRESETS, name)) {
    throw new Error(`unknown preset ${name}`);
  }
  const preset = PRESETS[name];
  editorHandle?.setContent(preset.prompt, null);
  publishScene({ id: sceneGeneration, ...preset });
}

probe.promptJSON = () => editorHandle?.getJSON() ?? EMPTY;
probe.focusPrompt = () => {
  editorHandle?.focusAtEnd("hold-view");
};
probe.releaseImageBytes = releaseImageBytes;
probe.releaseNextImageBytes = releaseNextImageBytes;
probe.show = showPreset;
probe.retarget = retargetPreset;
probe.reset = () => {
  document.getSelection()?.removeAllRanges();
  showPreset("empty");
};

// Exported so a file that renders components has a component export.
// Nothing imports it; the page mounts it below.
export function Fixture() {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [scene, setScene] = useState<Scene>({
    id: 0,
    prompt: EMPTY,
    sent: null,
    reply: null,
    second: null,
  });

  useLayoutEffect(() => {
    publishScene = setScene;
    return () => {
      publishScene = () => undefined;
    };
  }, [setScene]);

  useEffect(() => {
    let frame = 0;
    const tick = (): void => {
      if (editorHandle?.isReady() === true) {
        probe.ready = true;
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <TooltipProvider>
      <div className="mb-6">
        <ComposerPromptEditor
          ref={(handle) => {
            editorHandle = handle;
          }}
          initialContent={EMPTY}
          initialSelection={null}
          pickerStore={pickerStore}
          placeholder="Message"
          editorClassName="min-h-16 w-full"
          isActive
          disabled={false}
          slashProviderId="claude"
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={() => undefined}
          onSelectionChange={(selection) => {
            probe.selection = selection;
          }}
          onSubmit={() => undefined}
          onPaste={() => undefined}
          onDragOver={() => undefined}
          onDrop={() => undefined}
          onKeyDown={undefined}
          interceptKeyDown={null}
          onFocus={() => undefined}
          onBlur={() => undefined}
          onEditorReady={null}
        />
      </div>
      <div id="transcript" className="flex flex-col gap-4">
        {scene.sent !== null ? (
          <SentMessage
            key={`${scene.id}-a`}
            label="a"
            content={scene.sent}
            resolveImageBytes={resolveImageBytes}
          />
        ) : null}
        {scene.reply !== null ? <p data-agent-reply>{scene.reply}</p> : null}
        {scene.second !== null ? (
          <SentMessage
            key={`${scene.id}-b`}
            label="b"
            content={scene.second}
            resolveImageBytes={resolveImageBytes}
          />
        ) : null}
      </div>
    </TooltipProvider>
  );
}

export function SentMessage(props: {
  readonly label: string;
  readonly content: JsonContent;
  readonly resolveImageBytes: (hash: string) => Promise<Uint8Array | null>;
}) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  // One store per message, as a sent message has: bytes fetched for one
  // message do not fill another message's twin of the same image.
  const [imageBytes] = useState(createSentImageBytes);
  useSentMessageSelection(contentRef, props.resolveImageBytes, imageBytes);
  return (
    <article data-sent={props.label}>
      <div ref={contentRef} data-sent-content="" tabIndex={-1}>
        <SentImageBytesContext.Provider value={imageBytes}>
          <ComposerContentRenderer
            content={props.content}
            variant="message"
            className={undefined}
            testId={undefined}
          />
        </SentImageBytesContext.Provider>
      </div>
    </article>
  );
}

function paragraph(content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function text(value: string): JsonContent {
  return { type: "text", text: value };
}

function markedText(value: string, mark: "bold" | "code"): JsonContent {
  return { type: "text", text: value, marks: [{ type: mark }] };
}

function mention(path: string): JsonContent {
  return {
    type: "mention",
    attrs: {
      contextType: "file",
      id: path,
      path,
      relPath: path,
      pathKind: "file",
    },
  };
}

function slash(commandName: string): JsonContent {
  return {
    type: "slashCommand",
    attrs: { commandName },
  };
}

function image(id: string, hash: string | null): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName: `${id}.png`,
      hash,
      b64content: hash === null ? TINY_PNG : null,
      mimeType: "image/png",
      size: 68,
    },
  };
}

function file(fileName: string): JsonContent {
  return {
    type: "fileAttachment",
    attrs: {
      id: fileName,
      hash: FILE_HASH,
      fileName,
      mediaType: "application/pdf",
      size: 48213,
    },
  };
}

function doc(content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}

const EXAMPLE = doc([
  paragraph([
    slash("review"),
    text(" Compare "),
    image("img-1", IMAGE_HASH),
    text(" with "),
    mention("src/app.tsx"),
    text(" and attach "),
    file("notes.pdf"),
    text(" for the reviewer."),
  ]),
]);

const PRESETS: Record<
  string,
  Pick<Scene, "prompt" | "sent" | "reply" | "second">
> = {
  empty: { prompt: EMPTY, sent: null, reply: null, second: null },
  promptExample: { prompt: EXAMPLE, sent: null, reply: null, second: null },
  promptTwoImages: {
    prompt: doc([
      paragraph([
        text("before "),
        image("img-1", null),
        text(" mid "),
        image("img-2", null),
        text(" after"),
      ]),
    ]),
    sent: null,
    reply: null,
    second: null,
  },
  promptMention: {
    prompt: doc([
      paragraph([text("before "), mention("src/app.tsx"), text(" after")]),
    ]),
    sent: null,
    reply: null,
    second: null,
  },
  promptImage: {
    prompt: doc([paragraph([image("img-1", null)])]),
    sent: null,
    reply: null,
    second: null,
  },
  promptFile: {
    prompt: doc([paragraph([file("notes.pdf")])]),
    sent: null,
    reply: null,
    second: null,
  },
  promptFileText: {
    prompt: doc([paragraph([text("keep "), file("notes.pdf"), text(" this")])]),
    sent: null,
    reply: null,
    second: null,
  },
  promptSlash: {
    prompt: doc([paragraph([slash("review")])]),
    sent: null,
    reply: null,
    second: null,
  },
  promptBot: {
    prompt: doc([
      paragraph([
        {
          type: "mention",
          attrs: { contextType: "bot-token", id: "bot-1", label: "Ada" },
        },
      ]),
    ]),
    sent: null,
    reply: null,
    second: null,
  },
  promptMentionOnly: {
    prompt: doc([paragraph([mention("src/app.tsx")])]),
    sent: null,
    reply: null,
    second: null,
  },
  promptAround: {
    prompt: doc([
      paragraph([
        text("hello "),
        image("img-1", null),
        text(" and "),
        mention("src/app.tsx"),
        text(" world"),
      ]),
    ]),
    sent: null,
    reply: null,
    second: null,
  },
  promptList: {
    prompt: doc([
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [paragraph([text("first")])],
          },
          {
            type: "listItem",
            content: [paragraph([mention("src/app.tsx"), text(" kept")])],
          },
        ],
      },
    ]),
    sent: null,
    reply: null,
    second: null,
  },
  sentExample: { prompt: EMPTY, sent: EXAMPLE, reply: null, second: null },
  sentTint: {
    prompt: EMPTY,
    sent: doc([
      paragraph([text("hello "), image("img-1", IMAGE_HASH), text(" world")]),
    ]),
    reply: null,
    second: null,
  },
  sentChipOnly: {
    prompt: EMPTY,
    sent: doc([paragraph([image("img-1", IMAGE_HASH)])]),
    reply: null,
    second: null,
  },
  sentLeading: {
    prompt: EMPTY,
    sent: doc([
      paragraph([slash("review"), text(" and the rest of the line")]),
    ]),
    reply: null,
    second: null,
  },
  sentRich: {
    prompt: EMPTY,
    sent: doc([
      paragraph([
        markedText("See ", "bold"),
        mention("src/app.tsx"),
        text(" and "),
        image("img-1", IMAGE_HASH),
        text(" "),
        markedText("snippet", "code"),
      ]),
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [paragraph([text("item")])] }],
      },
    ]),
    reply: null,
    second: null,
  },
  sentPair: {
    prompt: EMPTY,
    sent: EXAMPLE,
    reply: "agent says hello",
    second: doc([
      paragraph([text("Second note "), mention("src/app.tsx"), text(" here")]),
    ]),
  },
  sentOrdered: {
    prompt: EMPTY,
    sent: doc([
      {
        type: "orderedList",
        attrs: { start: 5 },
        content: [
          {
            type: "listItem",
            content: [paragraph([text("alpha "), mention("src/app.tsx")])],
          },
          {
            type: "listItem",
            content: [paragraph([text("beta "), file("notes.pdf")])],
          },
        ],
      },
    ]),
    reply: null,
    second: null,
  },
  sentKinds: {
    prompt: EMPTY,
    sent: doc([
      paragraph([
        image("img-1", null),
        text(" "),
        file("notes.pdf"),
        text(" "),
        mention("src/app.tsx"),
        text(" "),
        slash("review"),
      ]),
    ]),
    reply: null,
    second: null,
  },
  sentDoubleSpace: {
    prompt: EMPTY,
    sent: doc([paragraph([text("Attach "), file("Q1  report.pdf")])]),
    reply: null,
    second: null,
  },
  sentCode: {
    prompt: EMPTY,
    sent: doc([
      {
        type: "codeBlock",
        content: [{ type: "text", text: "  indented\n    more" }],
      },
    ]),
    reply: null,
    second: null,
  },
  sentSeeFile: {
    prompt: EMPTY,
    sent: doc([paragraph([text("see "), file("notes.pdf")])]),
    reply: null,
    second: null,
  },
  sentWords: {
    prompt: EMPTY,
    sent: doc([paragraph([text("only words")])]),
    reply: null,
    second: null,
  },
  sentSameImage: {
    prompt: EMPTY,
    sent: doc([
      paragraph([text("before "), image("img-1", IMAGE_HASH), text(" after")]),
    ]),
    reply: null,
    second: doc([
      paragraph([text("other "), image("img-1", IMAGE_HASH), text(" side")]),
    ]),
  },
  sentImagePair: {
    prompt: EMPTY,
    sent: doc([
      paragraph([text("Left "), image("img-1", IMAGE_HASH), text(" side")]),
    ]),
    reply: "agent says hello",
    second: doc([
      paragraph([text("Right "), image("img-2", IMAGE_HASH), text(" far")]),
    ]),
  },
};

const container = document.getElementById("root");
if (container !== null) createRoot(container).render(<Fixture />);
