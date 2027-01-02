import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useState, type ReactNode } from "react";
import { teamCandidates } from "./team-candidates";
import type { EnvironmentRole } from "./environment-members";
import { Input } from "@/components/ui/input";
import { PeopleDialog, PeopleFailure } from "./people-dialog";
import { RoleSelect } from "./environment-members";
import { teamPath, usePeopleQuery, type PeopleScope } from "./people-service";

export function ChoosePerson(props: {
  scope: PeopleScope;
  name: string;
  exclude: ReadonlySet<string>;
  appointment: boolean;
  busy: boolean;
  onClose: () => void;
  onChoose: (seatId: string, name: string, role: EnvironmentRole) => void;
  failure: ReactNode;
}) {
  const { scope, appointment } = props;
  const [search, setSearch] = useState("");
  const [seat, setSeat] = useState("");
  const [role, setRole] = useState<EnvironmentRole>("Viewer");
  const query = usePeopleQuery(
    scope.identity,
    "scoped.environment.members",
    teamPath(scope.teamId) + "/candidates",
    (cloud) => teamCandidates(cloud, scope.identity, scope.teamId),
  );
  const options =
    (query.isSuccess ? query.data : undefined)?.filter(
      (row) =>
        !props.exclude.has(row.seatId) &&
        row.name.toLowerCase().includes(search.trim().toLowerCase()),
    ) ?? [];
  const selected = options.find((row) => row.seatId === seat);
  const label = "Find someone in " + scope.team;
  return (
    <PeopleDialog
      title={appointment ? "Add an Editor" : "Add people"}
      description={scope.team + " / " + props.name}
      onClose={props.onClose}
      busy={props.busy}
      confirm={appointment ? "Add an Editor" : "Add"}
      onConfirm={
        selected && !query.isError
          ? () =>
              props.onChoose(
                selected.seatId,
                selected.name,
                appointment ? "Editor" : role,
              )
          : null
      }
    >
      <Input
        value={search}
        aria-label={label}
        placeholder={label}
        onChange={(event) => setSearch(event.target.value)}
      />
      {query.isError ? (
        <PeopleFailure retry={() => void query.refetch()} />
      ) : null}
      <RadioGroup
        aria-label={label}
        value={seat}
        onValueChange={setSeat}
        className="grid max-h-[35dvh] overflow-y-auto"
        aria-busy={query.isPending}
      >
        {options.map((row) => (
          <label key={row.seatId} className="flex items-center gap-2 py-1">
            <RadioGroupItem value={row.seatId} />
            {row.name}
          </label>
        ))}
      </RadioGroup>
      {selected && !appointment ? (
        <RoleSelect name={selected.name} role={role} onChange={setRole} />
      ) : null}
      {selected && appointment ? (
        <p className="text-ui-sm">
          <span className="block text-muted-foreground">Access</span>
          {selected.name} becomes {props.name}’s Editor.{" "}
          {selected.seatId !== scope.owner.seatId
            ? "Your own access won’t change."
            : null}
        </p>
      ) : null}
      {props.failure}
    </PeopleDialog>
  );
}
