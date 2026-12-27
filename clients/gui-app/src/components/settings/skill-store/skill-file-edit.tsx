import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  type ReactNode,
} from "react";
import { ExternalLink } from "lucide-react";
import { TeamReadRetry } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenLink } from "@/lib/links/open-link";
import { SkillFilePreview } from "./skill-files-tab";
import { unavailableAria } from "./unavailable-aria";
import type { SkillEditing } from "./use-skill-editing";

/** One file of an opened skill that the person can edit: its text with Edit beside it, or the text as they type it. */
export function EditableSkillFile(props: {
  readonly path: string;
  /** Null for a file that is not text. */
  readonly text: string | null;
  readonly editing: SkillEditing;
}): ReactNode {
  const { path, text, editing } = props;
  const draft = editing.drafts.get(path);
  const place = useRef<HTMLDivElement>(null);
  const focus = (selector: string) =>
    place.current
      ?.querySelector<HTMLElement>(selector)
      ?.focus({ preventScroll: true });
  // The keyboard goes from Edit into the text, and back to Edit once the text
  // is there again, which after a save is another version's.
  const opensNow = useRef(false);
  const returns = draft === undefined && editing.returnsTo === path;
  const moveKeyboard = useEffectEvent(() => {
    if (returns) {
      focus("[data-slot=edit]");
      editing.onReturned();
    } else if (opensNow.current) {
      opensNow.current = false;
      focus("textarea");
    }
  });
  const isOpen = draft !== undefined;
  useEffect(() => {
    moveKeyboard();
  }, [isOpen, returns]);
  return (
    <div ref={place} className="flex min-h-full min-w-0 flex-col">
      {draft === undefined ? (
        <FileWithAction
          path={path}
          text={text}
          action={
            text === null ? null : (
              <TooltipWrapper
                label={editing.locked}
                side="bottom"
                sideOffset={undefined}
                align="end"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-slot="edit"
                  {...unavailableAria(editing.locked)}
                  className="aria-disabled:cursor-default aria-disabled:opacity-50"
                  onClick={() => {
                    if (editing.locked !== null) return;
                    opensNow.current = true;
                    editing.onEdit(path, text);
                  }}
                >
                  Edit
                </Button>
              </TooltipWrapper>
            )
          }
        />
      ) : (
        <FileEditor path={path} draft={draft} editing={editing} />
      )}
    </div>
  );
}

function FileEditor(props: {
  readonly path: string;
  readonly draft: string;
  readonly editing: SkillEditing;
}): ReactNode {
  const { path, draft, editing } = props;
  const { unsavable, saving, busy, onReadAgain } = editing;
  const others = editing.drafts.size - 1;
  const lineId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const line =
    unsavable ??
    (editing.overtaken
      ? "This skill was edited meanwhile. Saving replaces that."
      : null);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-muted-foreground">
          {path}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => editing.onCancel(path)}
        >
          Cancel
        </Button>
        <TooltipWrapper
          label={unsavable}
          side="bottom"
          sideOffset={undefined}
          align="end"
        >
          <Button
            type="button"
            size="sm"
            aria-disabled={busy || undefined}
            {...unavailableAria(unsavable)}
            className="aria-disabled:cursor-default aria-disabled:opacity-50"
            onClick={() => {
              if (unsavable === null && !busy) editing.onSave(path);
            }}
          >
            {saving ? <MutedAgentSpinner /> : null}
            {others === 0 ? "Save" : `Save ${String(others + 1)} files`}
          </Button>
        </TooltipWrapper>
      </div>
      {line === null ? null : (
        <p
          id={lineId}
          role="status"
          className="text-ui-xs text-warning-foreground"
        >
          {line}
          {onReadAgain === null ? null : (
            <>
              {" "}
              <TeamReadRetry
                onRetry={() => {
                  // It goes with its press, and the keyboard with it.
                  box.current?.focus();
                  onReadAgain();
                }}
              />
            </>
          )}
        </p>
      )}
      <Textarea
        ref={box}
        aria-label={`Text of ${path}`}
        aria-describedby={line === null ? undefined : lineId}
        size="code"
        font="mono"
        readOnly={saving}
        spellCheck={false}
        value={draft}
        onChange={(event) => editing.onType(path, event.target.value)}
        className="min-h-64 flex-1"
      />
    </div>
  );
}

/** One file of a followed skill, whose text is edited where it lives. */
export function SkillFileOnGitHub(props: {
  readonly path: string;
  readonly text: string | null;
  readonly url: string;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <FileWithAction
      path={props.path}
      text={props.text}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) => void openLink(props.url, "github", event)}
        >
          <ExternalLink aria-hidden />
          Edit on GitHub
        </Button>
      }
    />
  );
}

/** The text has the width that the action beside it leaves; on a phone the action stands over it. */
function FileWithAction(props: {
  readonly path: string;
  readonly text: string | null;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col-reverse items-start gap-3 sm:flex-row">
      <div className="w-full min-w-0 sm:flex-1">
        <SkillFilePreview path={props.path} text={props.text} />
      </div>
      <span className="ms-auto flex shrink-0">{props.action}</span>
    </div>
  );
}
