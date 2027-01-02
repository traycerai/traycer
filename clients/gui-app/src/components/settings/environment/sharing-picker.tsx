import { useState, type ReactNode } from "react";
import type { ShareScope } from "@traycer/protocol/environment/environment-settings";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { ItemContext } from "./scoped-items";

interface Props {
  ctx: ItemContext;
  initial: ShareScope;
  currentIds: readonly string[];
  busy: boolean;
  futureAllowed: boolean;
  canChoose: (id: string) => boolean;
  onSubmit: (scope: ShareScope) => void;
  onCancel: () => void;
  onOpen?: () => void;
  review: ReactNode;
  detail: { every: ReactNode; limited: ReactNode } | null;
  button: string;
}

export function SharingPicker(props: Props) {
  const { ctx, initial } = props;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(initial.kind);
  const [chosen, select] = useState(() => new Set(props.currentIds));
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (chosen.has(id)) next.delete(id);
    else next.add(id);
    select(next);
  };
  const submit = () => {
    if (kind === "fixed")
      props.onSubmit({ kind, environmentIds: Array.from(chosen) });
    else if (kind === "here")
      props.onSubmit({ kind, environmentId: ctx.home.id });
    else props.onSubmit({ kind });
  };
  const detail =
    (open ? kind : initial.kind) === "includingFuture"
      ? props.detail?.every
      : props.detail?.limited;
  if (!open)
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          className="min-w-0 max-w-full"
          disabled={props.busy}
          onClick={() => {
            props.onOpen?.();
            setOpen(true);
          }}
        >
          Who gets it
          {initial.kind === "includingFuture" ? (
            <span className="min-w-0 truncate text-muted-foreground">
              Every {ctx.home.owner} environment
            </span>
          ) : null}
        </Button>
        {detail}
      </>
    );
  const disabled = props.busy || Boolean(props.review);
  const available = canApply(props, kind, chosen);
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3 rounded-lg border border-border p-3 wrap-anywhere text-ui-sm">
      <h3 className="font-medium">Who gets it</h3>
      <RadioGroup
        aria-label="Who gets it"
        disabled={disabled}
        value={kind}
        onValueChange={(value) => {
          if (
            value === "here" ||
            value === "fixed" ||
            value === "includingFuture"
          )
            setKind(value);
        }}
      >
        <Label variant="option">
          <RadioGroupItem
            value="here"
            disabled={!props.canChoose(ctx.home.id)}
          />
          Only in {ctx.home.name}
        </Label>
        <p className="ms-6 text-ui-xs text-muted-foreground">
          No other {ctx.home.owner} environment gets it.
        </p>
        <Label variant="option">
          <RadioGroupItem value="fixed" />
          Environments I choose
        </Label>
        <p className="ms-6 text-ui-xs text-muted-foreground">
          Choose environments you can edit.
        </p>
        {kind === "fixed" ? (
          <div className="ms-6 grid gap-2">
            {ctx.homes.map((home) => (
              <Label variant="option" key={home.id}>
                <Checkbox
                  checked={chosen.has(home.id)}
                  onCheckedChange={() => toggle(home.id)}
                  disabled={
                    disabled ||
                    !props.canChoose(home.id) ||
                    home.id === ctx.home.id
                  }
                />
                {home.name}
              </Label>
            ))}
          </div>
        ) : null}
        <Label variant="option">
          <RadioGroupItem
            disabled={!props.futureAllowed}
            value="includingFuture"
          />
          Every environment in {ctx.home.owner}
        </Label>
        <p className="ms-6 text-ui-xs text-muted-foreground">
          Includes future ones.
        </p>
      </RadioGroup>
      {detail}
      {props.review}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          disabled={props.busy}
          size="sm"
          variant="outline"
          onClick={() => {
            setKind(initial.kind);
            select(new Set(props.currentIds));
            props.onCancel();
            setOpen(false);
          }}
        >
          Cancel
        </Button>
        <Button disabled={props.busy || !available} size="sm" onClick={submit}>
          {props.button}
        </Button>
      </div>
    </section>
  );
}

function canApply(props: Props, kind: ShareScope["kind"], chosen: Set<string>) {
  if (kind === "includingFuture") return props.futureAllowed;
  if (kind === "here") return props.canChoose(props.ctx.home.id);
  return chosen.size > 0 && Array.from(chosen).every(props.canChoose);
}
