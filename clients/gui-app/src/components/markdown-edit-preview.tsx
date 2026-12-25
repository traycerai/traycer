import { useState } from "react";
import { markdownEditor } from "@/components/markdown-editor-lazy";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TraycerMarkdown } from "@/markdown";
import type { EditorLanguage } from "./markdown-code-mirror-editor";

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
  const [view, setView] = useState<MarkdownEditPreviewView>("edit");

  const editor = (
    <markdownEditor.Component
      value={value}
      onChange={onChange}
      language={language}
      readOnly={readOnly}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
      testId={testId}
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
