import { useMemo, type KeyboardEvent, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { FilePenLine, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  skillReviewFromAttrs,
  type SkillReview,
} from "@/lib/composer/skill-review";
import { skillReviewIn } from "./editor/extensions/skill-review-extension";

/**
 * The skills attached to the message in `editor`, as one card over its text.
 * Pressed, it lists them, and each can be taken out or put back. Its ×, and
 * Delete or Backspace while it has the keyboard, take it off the message.
 * Nothing for a message without them.
 */
export function SkillReviewCard(props: {
  readonly editor: Editor;
  readonly disabled: boolean;
}): ReactNode {
  const { editor, disabled } = props;
  const attrs = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      skillReviewIn(current.state.doc)?.node.attrs ?? null,
    equalityFn: Object.is,
  });
  const review = useMemo(() => skillReviewFromAttrs(attrs), [attrs]);
  if (review === null) return null;
  const included = review.skills.filter((skill) => skill.included);
  const changes = included.reduce((sum, skill) => sum + skill.changes, 0);
  const takeOff = (): void => {
    editor.chain().changeSkillReview(null).focus().run();
  };
  const takeOffByKey = (event: KeyboardEvent): void => {
    if (disabled || !["Backspace", "Delete"].includes(event.key)) return;
    event.preventDefault();
    takeOff();
  };
  return (
    <div className="mb-2 flex w-fit max-w-full items-center gap-1 rounded-lg bg-foreground/5 p-1">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex min-w-0 items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onKeyDown={takeOffByKey}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded bg-foreground/8 text-muted-foreground">
              <FilePenLine aria-hidden className="size-4" />
            </span>
            <span className="flex min-w-0 flex-col pe-1">
              <span className="truncate text-ui-sm font-medium">
                {counted(included.length, "skill")} to review
              </span>
              <span className="truncate text-ui-xs text-muted-foreground">
                {review.environmentName} · {counted(changes, "change")}
              </span>
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label="Skills to review"
          className="max-h-[min(20rem,var(--radix-popover-content-available-height))] w-[min(90vw,22rem)]"
        >
          <PopoverTitle className="ms-2">Skills to review</PopoverTitle>
          <SkillTicks
            review={review}
            lastOne={included.length === 1}
            disabled={disabled}
            onChange={(next) => editor.commands.changeSkillReview(next)}
          />
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        aria-label="Remove the skills to review"
        disabled={disabled}
        onClick={takeOff}
        onKeyDown={takeOffByKey}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}

function SkillTicks(props: {
  readonly review: SkillReview;
  /** Only one is left, which stays: the card's own × takes them all. */
  readonly lastOne: boolean;
  readonly disabled: boolean;
  readonly onChange: (review: SkillReview) => void;
}): ReactNode {
  const { review, lastOne, onChange } = props;
  return (
    <ul className="flex flex-col gap-px">
      {review.skills.map(({ skillId, name, what, included }) => (
        <li key={skillId}>
          <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-ui-sm hover:bg-foreground/5">
            <Checkbox
              checked={included}
              disabled={props.disabled || (lastOne && included)}
              aria-label={name}
              onCheckedChange={() =>
                onChange({
                  ...review,
                  skills: review.skills.map((skill) =>
                    skill.skillId === skillId
                      ? { ...skill, included: !included }
                      : skill,
                  ),
                })
              }
            />
            <span className="max-w-3/4 shrink-0 truncate">{name}</span>
            <span className="ms-auto min-w-0 truncate text-ui-xs text-muted-foreground first-letter:uppercase">
              {what}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function counted(count: number, one: "skill" | "change"): string {
  return `${String(count)} ${count === 1 ? one : `${one}s`}`;
}
