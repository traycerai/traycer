import { useMemo, useState } from "react";
import { markdown } from "@codemirror/lang-markdown";
import { StreamLanguage } from "@codemirror/language";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCodeMirrorTheme } from "@/editor-core/use-code-mirror-theme";
import { TraycerMarkdown } from "@/markdown";

type EditorLanguage = "markdown" | "shell" | "powershell";

/**
 * A script's lines are never wrapped: they scroll sideways, under a gutter
 * that takes the editor's own background to hide them. Its editor is as tall
 * as the script, up to this cap, and scrolls inside itself past it.
 */
const SCRIPT_LAYOUT = EditorView.theme({
  "&": { maxHeight: "60dvh" },
  ".cm-scroller, .cm-gutters": { backgroundColor: "inherit" },
  ".cm-content": { minHeight: "10em" },
});

const LANGUAGE_EXTENSIONS: Readonly<
  Record<EditorLanguage, readonly Extension[]>
> = {
  markdown: [markdown(), EditorView.lineWrapping],
  shell: [StreamLanguage.define(shell), SCRIPT_LAYOUT],
  powershell: [StreamLanguage.define(powerShell), SCRIPT_LAYOUT],
};

const EDITOR_THEME = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--foreground)",
  },
  ".cm-scroller": {
    height: "100%",
    backgroundColor: "transparent",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--code-font-size, 0.8rem)",
  },
  ".cm-content": {
    minHeight: "100%",
    caretColor: "var(--foreground)",
  },
  ".cm-gutters": {
    backgroundColor: "color-mix(in oklab, var(--foreground) 5%, transparent)",
    border: "none",
    color: "var(--muted-foreground)",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklab, var(--accent) 55%, transparent)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--foreground)",
  },
});

const EDITOR_BASIC_SETUP = {
  lineNumbers: true,
  foldGutter: false,
  highlightActiveLine: true,
  highlightActiveLineGutter: true,
  autocompletion: false,
};

const READ_ONLY_SCRIPT_BASIC_SETUP = {
  ...EDITOR_BASIC_SETUP,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
};

type MarkdownEditPreviewView = "edit" | "preview";

export type MarkdownEditPreviewProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly language: EditorLanguage;
  readonly readOnly: boolean;
  readonly placeholder: string | undefined;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly showPreview: boolean;
};

export function MarkdownPreview({ value }: { readonly value: string }) {
  return (
    <TraycerMarkdown
      className="px-3 py-2 text-foreground"
      proseSize="compact"
      components={null}
      remarkPlugins={null}
      rehypePlugins={null}
      quotable={false}
      isStreaming={false}
    >
      {value}
    </TraycerMarkdown>
  );
}

export function MarkdownEditPreview({
  value,
  onChange,
  language,
  readOnly,
  placeholder,
  ariaLabel,
  testId,
  showPreview,
}: MarkdownEditPreviewProps) {
  const theme = useCodeMirrorTheme();
  const [view, setView] = useState<MarkdownEditPreviewView>("edit");
  const extensions = useMemo(
    () => [
      ...LANGUAGE_EXTENSIONS[language],
      EDITOR_THEME,
      EditorView.contentAttributes.of({
        "aria-label": ariaLabel,
        "aria-multiline": "true",
        role: "textbox",
        spellcheck: "false",
      }),
    ],
    [ariaLabel, language],
  );

  const editor = (
    <CodeMirror
      value={value}
      onChange={onChange}
      editable={!readOnly}
      readOnly={readOnly}
      height="100%"
      theme={theme}
      placeholder={placeholder}
      basicSetup={
        readOnly && language !== "markdown"
          ? READ_ONLY_SCRIPT_BASIC_SETUP
          : EDITOR_BASIC_SETUP
      }
      extensions={extensions}
      data-testid={testId}
      className="h-full"
    />
  );

  if (!showPreview) return editor;

  return (
    <Tabs
      value={view}
      onValueChange={(next) => {
        if (next === "edit" || next === "preview") setView(next);
      }}
      className="h-full min-h-0"
    >
      <TabsList aria-label="Editor view" className="self-end">
        <TabsTrigger value="edit">Edit</TabsTrigger>
        <TabsTrigger value="preview">Preview</TabsTrigger>
      </TabsList>
      <TabsContent
        value="edit"
        forceMount
        className="min-h-0 overflow-hidden data-[state=inactive]:hidden"
      >
        {editor}
      </TabsContent>
      <TabsContent
        value="preview"
        className="min-h-0 overflow-auto"
        data-testid={`${testId}-preview`}
      >
        <MarkdownPreview value={value} />
      </TabsContent>
    </Tabs>
  );
}
