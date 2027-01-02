import { queryOptions, useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  creditUnits,
  type NewEnvironment,
  type CreationChoices,
  type PreparedEnvironment,
} from "./environment-creation";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { useState } from "react";
import { MessagesSquare, KeyRound } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupTile,
} from "@/components/ui/radio-group";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import {
  RoleSelect,
  type EnvironmentMember,
  type EnvironmentRole,
} from "@/components/settings/members/environment-members";

function ChooseMembers(props: {
  readonly peopleCount: number | undefined;
  readonly fromDefault: CreationChoices["fromDefault"];
  readonly people: readonly EnvironmentMember[];
  readonly selected: ReadonlyMap<string, EnvironmentRole>;
  readonly update: (next: ReadonlyMap<string, EnvironmentRole>) => void;
}) {
  const [expanded, expand] = useState(false);
  const { selected, people, update } = props;
  const count = props.peopleCount ?? selected.size + 1;
  const shown = expanded ? people : people.slice(0, 4);
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-border/60 p-3">
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        {shown.map((person) => {
          const role = selected.get(person.id);
          return (
            <div
              className="flex min-w-0 items-center justify-between gap-1 [&>button]:w-auto [&>button]:shrink-0"
              key={person.id}
            >
              <Label className="min-w-0">
                <Checkbox
                  checked={role !== undefined}
                  onCheckedChange={(v) => {
                    const next = new Map(selected);
                    if (v === true) next.set(person.id, person.role);
                    else next.delete(person.id);
                    update(next);
                  }}
                />
                <span className="truncate">{person.name}</span>
              </Label>
              {role ? (
                <RoleSelect
                  name={person.name}
                  role={role}
                  onChange={(next) =>
                    update(new Map(selected).set(person.id, next))
                  }
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {shown.length < people.length && (
        <Button
          variant="link"
          size="inline"
          className="justify-self-start"
          onClick={() => expand(true)}
        >
          Choose more people
        </Button>
      )}
      {props.fromDefault ? (
        <Button
          variant="link"
          size="inline"
          className="justify-self-start"
          onClick={() => {
            const next = new Map<string, EnvironmentRole>();
            for (const person of people) {
              const role = props.fromDefault?.get(person.id);
              if (role) next.set(person.id, role);
            }
            update(next);
          }}
        >
          Copy today’s members from Default
        </Button>
      ) : null}
      <Separator />
      <strong>
        {count} {count === 1 ? "person" : "people"} in this environment
      </strong>
    </div>
  );
}

interface CreationSession {
  readonly choices: CreationChoices;
  readonly sessionId: string;
  readonly saving: boolean;
  readonly submit: (prepared: PreparedEnvironment) => void;
}
function useCreationPreview(
  session: CreationSession,
  form: NewEnvironment,
  valid: boolean,
) {
  const key = JSON.stringify({
    ...form,
    audience:
      form.audience === "everyone" ? "everyone" : Array.from(form.audience),
  });
  const settled = useDebouncedValue(key, 250);
  const queryFn = () => session.choices.prepare(form);
  return useQuery(
    queryOptions({
      queryKey: ["environment-creation", session.sessionId, key],
      queryFn,
      enabled: valid && key === settled,
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
    }),
  );
}
function Audience({
  owner,
  who,
  setWho,
  picked,
  setPicked,
  people,
  creator,
  session,
  peopleCount,
}: {
  owner: string;
  who: string;
  setWho: (value: string) => void;
  picked: ReadonlyMap<string, EnvironmentRole>;
  setPicked: (value: ReadonlyMap<string, EnvironmentRole>) => void;
  people: readonly EnvironmentMember[];
  creator: EnvironmentMember;
  session: CreationSession;
  peopleCount: number | undefined;
}) {
  return (
    <div className="grid gap-2">
      <Label>Who’s in it</Label>
      <RadioGroup value={who} onValueChange={setWho}>
        <Label variant="option">
          <RadioGroupItem value="everyone" />
          Everyone in {owner}, also people who join later
        </Label>
        <Label variant="option">
          <RadioGroupItem value="chosen" />
          People I choose
        </Label>
      </RadioGroup>
      {who === "everyone" && (
        <p className="text-ui-xs text-muted-foreground">
          Admins and Editors join as Editors. Viewers stay Viewers. Editors can
          change roles.
        </p>
      )}
      {who === "chosen" && (
        <ChooseMembers
          fromDefault={session.choices.fromDefault}
          peopleCount={peopleCount}
          selected={picked}
          people={people.filter((person) => person.id !== creator.id)}
          update={setPicked}
        />
      )}
      <p className="font-medium wrap-anywhere">
        {creator.name} (you) · Editor and creator
      </p>
      <p className="text-ui-xs text-muted-foreground">
        Editors can add and remove people and answer join requests.
      </p>
    </div>
  );
}
const copiedNames = {
  models: "Models",
  providers: "Providers",
  selectionGuide: "Agent selection guide",
  approval: "Approval rules",
  safety: "Safety rules",
  sandbox: "Sandbox rules",
  shell: "Shell",
  setupScript: "Setup script",
} satisfies Record<PreparedEnvironment["preview"]["copied"][number], string>;

function SharedItems({
  label,
  shared,
}: {
  label: string;
  shared: PreparedEnvironment["preview"]["shared"];
}) {
  if (shared.length === 0) return null;
  return (
    <div className="grid gap-1">
      <Label>{label}</Label>
      <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
        {shared.map((item) => {
          const Icon = item.kind === "connector" ? MessagesSquare : KeyRound;
          return (
            <span
              key={item.kind + ":" + item.name}
              className="inline-flex min-w-0 items-center gap-2 wrap-anywhere"
            >
              <Icon className="size-3.5" />
              {item.name}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function NewEnvironmentDialog(props: {
  readonly owner: string;
  readonly session: CreationSession;
  readonly onClose: () => void;
}) {
  const [who, setWho] = useState("everyone");
  const [picked, setPicked] = useState<ReadonlyMap<string, EnvironmentRole>>(
    new Map(),
  );
  const [name, setName] = useState("");
  const [copy, setCopy] = useState("empty");
  const [limit, setLimit] = useState("");
  const { owner, onClose, session } = props;
  const { creator, people } = session.choices;
  const monthlyLimit = limit === "" ? null : limit;
  const invalidLimit =
    monthlyLimit !== null && creditUnits(monthlyLimit) === null;
  const valid = name.trim() !== "" && !invalidLimit;
  const form: NewEnvironment = {
    name: name.trim(),
    copySettings: copy === "copy",
    monthlyLimit,
    audience: people && who === "everyone" ? "everyone" : picked,
  };
  const preview = useCreationPreview(session, form, valid);
  const prepared =
    valid && preview.isSuccess && !preview.isFetching
      ? preview.data
      : undefined;
  function submit() {
    if (prepared && !session.saving) session.submit(prepared);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(var(--spacing-safe-dvh)-1rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New environment in {owner}</DialogTitle>
        </DialogHeader>
        <fieldset
          disabled={session.saving}
          className="flex min-w-0 flex-col gap-4 text-ui-sm"
        >
          <div className="grid gap-2">
            <Label htmlFor="env-name">Name</Label>
            <Input
              id="env-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Environment name"
            />
          </div>
          {people ? (
            <Audience
              owner={owner}
              who={who}
              setWho={setWho}
              picked={picked}
              setPicked={setPicked}
              people={people}
              creator={creator}
              session={session}
              peopleCount={prepared?.preview.peopleCount}
            />
          ) : null}
          {session.choices.copyFrom !== null && (
            <div className="grid gap-2">
              <Label>Start with</Label>
              <RadioGroup
                value={copy}
                onValueChange={setCopy}
                className="grid-cols-2"
              >
                <RadioGroupTile value="empty">Nothing</RadioGroupTile>
                <RadioGroupTile value="copy">
                  Copy Default’s settings
                </RadioGroupTile>
              </RadioGroup>
            </div>
          )}
          {prepared ? (
            <>
              <SharedItems
                label={`Shared with every environment in ${owner}`}
                shared={prepared.preview.everywhere}
              />
              <SharedItems
                label="Shared with Default"
                shared={prepared.preview.shared}
              />
              {prepared.preview.copied.length > 0 && (
                <div className="grid gap-1">
                  <Label>Copied from Default</Label>
                  <p className="text-ui-xs text-muted-foreground">
                    {prepared.preview.copied
                      .map((kind) => copiedNames[kind])
                      .join(" · ")}
                  </p>
                </div>
              )}
            </>
          ) : null}
          {session.choices.canLimit ? (
            <div className="grid gap-2">
              <Label htmlFor="monthly">
                Monthly spend limit{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="monthly"
                  inputMode="decimal"
                  aria-invalid={invalidLimit}
                  placeholder="No limit"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
                credits
              </div>
            </div>
          ) : null}
          {preview.isError ? (
            <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>
          ) : null}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!prepared}
            aria-disabled={session.saving}
            onClick={submit}
          >
            Create environment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
