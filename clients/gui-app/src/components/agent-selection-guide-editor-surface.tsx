import type { ReactNode } from "react";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AGENT_SELECTION_GUIDE_REVERT_LABEL } from "@/components/agent-selection-guide-copy";

export const AGENT_SELECTION_GUIDE_TITLE = "Agent selection guide";

/** The guide where nobody can change it: its text alone, with no controls. */
export function AgentSelectionGuideReadOnly(props: {
  readonly value: string;
  readonly testId: string;
}) {
  return (
    <MarkdownEditPreview
      value={props.value}
      onChange={() => {}}
      language="markdown"
      readOnly
      placeholder={undefined}
      ariaLabel={AGENT_SELECTION_GUIDE_TITLE}
      testId={props.testId}
      showPreview={false}
    />
  );
}

type AgentSelectionGuideEditorSurfaceProps = {
  readonly titleId: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onBlur: (() => void) | null;
  readonly disabled: boolean;
  readonly placeholder: string | undefined;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly editorClassName: string;
  readonly className: string;
  readonly revertDisabled: boolean;
  readonly onRevert: () => void;
  readonly revertTestId: string | undefined;
  readonly status: ReactNode;
};

export function AgentSelectionGuideEditorSurface({
  titleId,
  value,
  onValueChange,
  onBlur,
  disabled,
  placeholder,
  ariaLabel,
  testId,
  editorClassName,
  className,
  revertDisabled,
  onRevert,
  revertTestId,
  status,
}: AgentSelectionGuideEditorSurfaceProps) {
  return (
    <section
      aria-labelledby={titleId}
      className={cn("flex min-h-0 flex-col gap-3", className)}
    >
      <div className="min-w-0">
        <h2
          id={titleId}
          className="min-w-0 text-ui-md font-semibold text-foreground"
        >
          {AGENT_SELECTION_GUIDE_TITLE}
        </h2>
      </div>

      <div
        data-agent-selection-guide-editor-shell=""
        aria-disabled={disabled}
        className={cn(
          "relative flex min-h-0 flex-col overflow-hidden rounded-md border border-input bg-background shadow-xs transition-[color,box-shadow]",
          "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
          disabled && "cursor-not-allowed opacity-50",
          editorClassName,
        )}
        onBlur={onBlur ?? undefined}
      >
        <MarkdownEditPreview
          value={value}
          onChange={onValueChange}
          language="markdown"
          readOnly={disabled}
          placeholder={placeholder}
          ariaLabel={ariaLabel}
          testId={testId}
          showPreview
        />
      </div>

      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={revertDisabled}
          onClick={onRevert}
          data-testid={revertTestId}
          className="h-7"
        >
          {AGENT_SELECTION_GUIDE_REVERT_LABEL}
        </Button>
        {status}
      </div>
    </section>
  );
}
