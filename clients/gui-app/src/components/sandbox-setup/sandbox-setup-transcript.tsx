import type { SandboxSetupToolSwitch } from "@traycer/protocol/host/sandbox-setup";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { SandboxSetupToolsUpdated } from "./sandbox-setup-cards";

export function SandboxSetupSwitchRows(props: {
  readonly switches: readonly SandboxSetupToolSwitch[];
}) {
  const readingWidth = useReadingWidthStyle();
  if (props.switches.length === 0) return null;
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col gap-2 py-2",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {props.switches.map((update) => (
        <SandboxSetupToolsUpdated key={update.switchId} update={update} />
      ))}
    </div>
  );
}
