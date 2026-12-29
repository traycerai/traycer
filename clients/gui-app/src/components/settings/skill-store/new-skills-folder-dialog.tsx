import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useNewSkillsStartChange } from "@/hooks/skill-store/use-skill-settings-mutations";
import type { SkillRepository } from "@/lib/skill-store/skill-store-answers";
import { NewSkillsFolderRefusedError } from "@/lib/skill-store/skill-store-call";
import { newSkillsPath, repositoryNameWithFolder } from "./skill-repository";
import { useFocusAfterClose } from "./use-focus-after-close";

const TITLE = "Folder for new skills";

/**
 * Asks where in the repository agents' pull requests put new skills. It is
 * always in the folder followed, since one made elsewhere would never arrive
 * here. So that folder stands before the field, and only what comes after it
 * can be typed.
 */
export function NewSkillsFolderDialog(props: {
  readonly environmentId: string;
  readonly repository: SkillRepository;
  /** Counted from the folder followed. Null until one is chosen: they go where most of its skills lie. */
  readonly chosenFolder: string | null;
  /** The row's menu button, which has the keyboard again once this closes, unless its row went. */
  readonly openedBy: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { repository, onClose } = props;
  const focusAfterClose = useFocusAfterClose(props.openedBy, null);
  // Held, since a later read can bring what somebody else chose meanwhile.
  const [openedWith] = useState(
    props.chosenFolder ?? repository.follow?.newSkillsFolder ?? "",
  );
  const [typed, setTyped] = useState(openedWith);
  const folder = typed.trim().replace(/^\/+|\/+$/g, "");
  const field = useRef<HTMLInputElement>(null);
  // Something else can take the window away while its press is on the way.
  const change = useNewSkillsStartChange(
    props.environmentId,
    () => field.current !== null,
  );
  const { isPending, isError } = change;
  // Apply is off while its press is on the way, which takes the keyboard from it.
  useEffect(() => {
    if (isError) field.current?.focus();
  }, [isError]);
  const refused =
    change.error instanceof NewSkillsFolderRefusedError
      ? `${newSkillsPath(repository, change.error.folder)} can't hold skills. Choose another folder.`
      : null;
  const errorId = useId();
  const apply = (): void => {
    if (isPending) return;
    // Left as it was, it must not undo what somebody else chose meanwhile.
    if (folder === openedWith) onClose();
    else
      change.mutate(
        { as: "pull_request", sourceId: repository.sourceId, folder },
        { onSuccess: onClose },
      );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isPending) onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col sm:max-w-md"
        onCloseAutoFocus={focusAfterClose}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <DialogHeader>
            <DialogTitle>{TITLE}</DialogTitle>
            <DialogDescription>
              Agents' pull requests put new skills there.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 px-5 py-4">
            <InputGroup>
              <InputGroupAddon className="max-w-[60%]">
                <span className="truncate font-mono font-normal">
                  {repositoryNameWithFolder(repository)}/
                </span>
              </InputGroupAddon>
              <InputGroupInput
                ref={field}
                font="mono"
                aria-label={TITLE}
                aria-invalid={refused !== null}
                aria-describedby={refused === null ? undefined : errorId}
                autoComplete="off"
                spellCheck={false}
                // Not disabled while it is sent, so a refusal finds the keyboard still here.
                readOnly={isPending}
                value={typed}
                onChange={(event) => {
                  change.reset();
                  setTyped(event.target.value);
                }}
              />
            </InputGroup>
            {refused === null ? null : (
              <p
                id={errorId}
                role="alert"
                className="text-ui-xs text-destructive wrap-anywhere"
              >
                {refused}
              </p>
            )}
          </div>
          <DialogFooter ref={keepNoticesAbove}>
            <Button
              type="button"
              variant="ghost"
              disabled={isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isPending || refused !== null}>
              {isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                />
              ) : null}
              Apply
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
