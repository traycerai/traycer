import { chatFindBackgroundCommandUnitId } from "@/components/chat/chat-find";
import { SegmentPanel } from "./segment-panel";

/** The command a background command's card folds away. */
export function ManagedCommandPanel(props: {
  /** The tool_call block id. */
  readonly id: string;
  readonly command: string;
}) {
  const { command } = props;
  return (
    <SegmentPanel
      label="Command"
      copyValue={command}
      tone="default"
      bodyChrome="framed"
      className={undefined}
    >
      <pre
        data-chat-find-unit={chatFindBackgroundCommandUnitId(props.id)}
        className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-foreground/90"
      >
        <span data-find-skip="" className="text-muted-foreground">
          ${" "}
        </span>
        {command}
      </pre>
    </SegmentPanel>
  );
}
