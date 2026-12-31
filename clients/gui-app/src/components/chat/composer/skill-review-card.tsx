import {
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { FilePenLine, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  useRereadSkillStoreOnFocus,
  useSkillListQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  skillReviewFromAttrs,
  type SkillReview,
} from "@/lib/composer/skill-review";
import { attachedSkills, counted } from "./attached-skills";
import { skillReviewIn } from "./editor/extensions/skill-review-extension";
import { SkillReviewList } from "./skill-review-list";

/**
 * The skills attached to the message in `editor`, as one card over its text.
 * Pressed, their list folds out over the message box. Its ×, and Delete or
 * Backspace while it has the keyboard, take it off the message. Nothing for a
 * message without them.
 */
export function SkillReviewCard(props: {
  readonly editor: Editor;
  readonly disabled: boolean;
}): ReactNode {
  const { editor } = props;
  const attrs = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      skillReviewIn(current.state.doc)?.node.attrs ?? null,
    equalityFn: Object.is,
  });
  const review = useMemo(() => skillReviewFromAttrs(attrs), [attrs]);
  return review === null ? null : <AttachedCard {...props} review={review} />;
}

function AttachedCard(props: {
  readonly editor: Editor;
  readonly disabled: boolean;
  readonly review: SkillReview;
}): ReactNode {
  const { editor, disabled, review } = props;
  const { environmentId } = review;
  const list = useSkillListQuery(environmentId);
  useRereadSkillStoreOnFocus(environmentId);
  const card = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<ListPlace | null>(null);
  const skills = attachedSkills(review, list.data);
  const selected = skills.filter((skill) => skill.selected);
  const changes = selected.reduce((sum, skill) => sum + skill.changes, 0);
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
      <Popover
        open={open}
        onOpenChange={(opens) => {
          if (opens && card.current !== null)
            setPlace(listPlaceFor(card.current));
          setOpen(opens);
        }}
      >
        <PopoverAnchor virtualRef={{ current: place?.anchor ?? null }} />
        <PopoverTrigger asChild>
          <button
            ref={card}
            type="button"
            data-skill-review-card=""
            className="flex min-w-0 items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onKeyDown={takeOffByKey}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded bg-foreground/8 text-muted-foreground">
              <FilePenLine aria-hidden className="size-4" />
            </span>
            <span className="flex min-w-0 flex-col pe-1">
              <span className="truncate text-ui-sm font-medium">
                {counted(selected.length, "skill")} to review
              </span>
              <span className="truncate text-ui-xs text-muted-foreground">
                {review.environmentName} · {counted(changes, "change")}
              </span>
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          layout="unfolded"
          align="start"
          {...place?.content}
          aria-label="Skills to review"
          // One height, whatever a search leaves or a row opens: it stands on
          // the box, so any other would move what is over it.
          className="h-96"
          onCloseAutoFocus={() => {
            // A press outside that gave the keyboard to nothing else.
            if (document.activeElement?.contains(card.current) === true)
              card.current?.focus();
          }}
        >
          <SkillReviewList
            environmentId={environmentId}
            skills={skills}
            disabled={disabled}
            onSelect={(skillId, included) => {
              editor.commands.changeSkillReview({
                ...review,
                skills: review.skills.map((skill) =>
                  skill.skillId === skillId ? { ...skill, included } : skill,
                ),
              });
            }}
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

interface ListPlace {
  readonly anchor: { readonly getBoundingClientRect: () => DOMRect };
  readonly content: Pick<
    ComponentProps<typeof PopoverContent>,
    "side" | "sideOffset" | "avoidCollisions"
  >;
}

/** With less room than this over the message box, the list opens under the card. */
const ROOM_OVER_BOX_PX = 240;
/** So far the list reaches over the box, whose round corners would show beside it. */
const OVER_EDGE_PX = 8;

/**
 * Where the list of `card` opens, always as wide as the message box: over the
 * box, so that the card and the text stay where they are, or under the card
 * where the box leaves too little room above it, as the one opened to full
 * height does.
 */
function listPlaceFor(card: HTMLElement): ListPlace {
  // A draft read in the drafts list has no message box, but what holds it.
  const box =
    card.closest<HTMLElement>("[data-composer-shell]") ??
    card.parentElement?.parentElement ??
    card;
  if (box.getBoundingClientRect().top >= ROOM_OVER_BOX_PX)
    return {
      anchor: box,
      content: {
        side: "top",
        sideOffset: -OVER_EDGE_PX,
        avoidCollisions: false,
      },
    };
  const underCard = {
    // What moves or resizes the card moves the list.
    contextElement: card,
    getBoundingClientRect: () => {
      const { x, width } = box.getBoundingClientRect();
      const { y, height } = card.getBoundingClientRect();
      return new DOMRect(x, y, width, height);
    },
  };
  return {
    anchor: underCard,
    content: { side: "bottom", sideOffset: 8, avoidCollisions: true },
  };
}
