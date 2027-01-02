import { SandboxRefusalNotice } from "@/components/composer/sandbox-setup-line";
import { use } from "react";
import { User, Users, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { environmentLabel } from "./environment-view";
import {
  CurrentDraftTarget,
  type DraftTarget,
  type DraftDestination,
} from "./draft-destination";

export function TaskDestination(props: { readonly disabled: boolean }) {
  const target = use(CurrentDraftTarget);
  if (!target) return null;
  return (
    <div className="flex max-w-full min-w-0 max-md:basis-full">
      <DestinationMenu
        target={target}
        disabled={props.disabled}
        remedy={false}
      />
    </div>
  );
}

function DestinationMenu(props: {
  readonly target: DraftTarget;
  readonly disabled: boolean;
  readonly remedy: boolean;
}) {
  const { target, remedy } = props;
  const { home } = target.preview;
  const Icon = home.personal ? User : Users;
  const name = target.missingHome
    ? "Choose an environment"
    : environmentLabel(home);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={remedy ? "link" : "ghost"}
          size={remedy ? "xs" : "two-line"}
          className="max-w-full min-w-0"
          disabled={props.disabled}
          data-testid={remedy ? "choose-environment" : "task-destination"}
        >
          {remedy ? (
            "Choose another environment"
          ) : (
            <>
              {!target.missingHome && <Icon />}
              <span className="min-w-0 wrap-anywhere whitespace-normal">
                {name}
              </span>
              <ChevronDown />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {target.choices.map((choice) => (
          <DropdownMenuItem
            key={choice.id}
            onSelect={() => target.choose(choice.id)}
          >
            {environmentLabel(choice)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function audience(preview: DraftDestination) {
  if (preview.readers === "self") return "Only you can read it.";
  if (preview.readers === "everyone")
    return `Everyone in ${preview.home.owner} can read this task.`;
  return `Only the ${preview.readers} members of ${preview.home.name} can read this task.`;
}

export function DestinationReaders({
  target,
}: {
  readonly target: DraftTarget;
}) {
  const { preview } = target;
  const { previous, home, computer, payer, sandbox } = preview;
  if (target.missingHome) return null;
  if (target.waiting)
    return (
      <span className="text-ui-xs text-muted-foreground" role="status">
        {target.failed
          ? "Choose an available computer in this environment."
          : "Checking who can read this task and who pays…"}
      </span>
    );
  const cost = payer === null ? "You pay." : `${payer} pays.`;
  if (preview.refusal)
    return (
      <SandboxRefusalNotice
        name={sandbox?.name ?? computer}
        reason="environment-limit"
        sentence={`${home.name} has reached its spending limit for this month.${preview.refusal.contacts ? ` ${preview.refusal.contacts} can raise it.` : ""}`}
        actions={<DestinationMenu target={target} disabled={false} remedy />}
      />
    );
  if (previous)
    return (
      <div className="flex flex-col items-start gap-0.5 px-1 text-ui-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2 text-foreground">
          This task will be in {environmentLabel(home)} because you chose{" "}
          {computer}.
          <Button
            variant="link"
            size="xs"
            onClick={() => target.choose(previous.id)}
          >
            Switch back to {previous.name}
          </Button>
        </div>
        <span>
          {audience(preview)} It runs on {computer}. {cost}
        </span>
      </div>
    );
  return (
    <div
      data-testid="who-sees"
      className="flex flex-col gap-0.5 px-1 text-ui-sm text-muted-foreground"
    >
      <span>{audience(preview)}</span>
      <span>
        Runs on {sandbox ? "a new sandbox" : computer}. {cost}
      </span>
      {sandbox?.price ? (
        <span>
          {sandbox.price} credits per hour
          {typeof sandbox.remaining !== "number"
            ? ""
            : " · " + sandbox.remaining + " credits left this month"}
        </span>
      ) : null}
    </div>
  );
}
