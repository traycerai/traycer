import { useId, useState } from "react";
import { toast } from "sonner";
import {
  environmentPath,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { checklistSchema } from "@traycer/protocol/environment/operation-codecs";
import type { Checklist } from "@traycer/protocol/environment/environment-operations";
import {
  sameOwner,
  type EnvironmentCapability,
} from "@traycer/protocol/environment/directory";
import {
  operationIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";
import { openEnvironmentComputerMove } from "@/stores/settings/one-plan-move-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  navigateToSettingsSection,
  closeSystemOverlay,
} from "@/lib/settings-navigation";
import { DirectoryFailure } from "./directory-failure";
import { SettingsPageLoading } from "../settings-page-loading";
import { Label } from "@/components/ui/label";
import {
  negotiated,
  usePeopleRead,
  usePeopleWrite,
  type HomeEntry,
} from "../members/people-service";
import { JoinedActions } from "./directory-people";
import { EnvironmentHistory } from "./environment-history";
import {
  DeleteEnvironmentDialog,
  type EnvironmentDependency,
} from "./delete-environment-dialog";
import type { SettingsDirectory } from "./settings-picker-context";
import { version } from "@/hooks/environment/environment-version";

export interface DirectoryAction {
  kind: "rename" | "history" | "delete";
  id: string;
}
interface RowProps {
  identity: DirectoryIdentity;
  home: JoinedEnvironment;
  picker: SettingsDirectory;
}
function canRemove({ identity, home }: RowProps) {
  return (
    !identity.actingEnvironmentId &&
    home.role === "Editor" &&
    !home.isDefault &&
    home.capabilities.includes("delete") &&
    negotiated(identity, "scoped.environment.previewDelete") &&
    negotiated(identity, "scoped.environment.delete")
  );
}
function canRename({ identity, home }: RowProps) {
  return (
    !identity.actingEnvironmentId &&
    home.capabilities.includes("rename") &&
    negotiated(identity, "scoped.environment.rename")
  );
}
function canReadHistory({ identity, home }: RowProps) {
  return (
    !identity.actingEnvironmentId &&
    home.capabilities.includes("readHistory") &&
    negotiated(identity, "scoped.directory.history")
  );
}
export function DirectoryActions(
  props: RowProps & { onAction: (kind: DirectoryAction["kind"]) => void },
) {
  const { onAction } = props;
  const rename = canRename(props);
  const history = canReadHistory(props);
  const options = (
    <JoinedActions
      {...props}
      onDelete={canRemove(props) ? () => onAction("delete") : null}
    />
  );
  if (!rename && !history) return options;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 @max-[26rem]/env-row:order-last @max-[26rem]/env-row:w-full">
      {rename ? (
        <Button size="sm" variant="outline" onClick={() => onAction("rename")}>
          Rename
        </Button>
      ) : null}
      {history ? (
        <Button size="sm" variant="outline" onClick={() => onAction("history")}>
          History
        </Button>
      ) : null}
      {options}
    </div>
  );
}
interface DetailProps extends RowProps {
  owner: DirectoryIdentity["directory"]["owners"][number];
  entry: HomeEntry;
  close: () => void;
}
export function DirectoryDetail(
  props: RowProps & { kind: DirectoryAction["kind"]; close: () => void },
) {
  const { identity, picker, home, kind } = props;
  if (kind === "history")
    return canReadHistory(props) ? (
      <EnvironmentHistory
        identity={identity}
        picker={picker}
        initial={home.id}
      />
    ) : null;
  const entry = identity.directory.authorized.find(
    (row) =>
      row.environmentId === home.id && row.generation === home.generation,
  );
  if (!entry) return null;
  const owner = identity.directory.owners.find((row) =>
    sameOwner(row.owner, entry.owner),
  );
  if (!owner) return null;
  const key = JSON.stringify([
    owner.seatId,
    entry.generation,
    entry.accessRevision,
    entry.directoryRevision,
  ]);
  const detail = { ...props, entry, owner };
  if (kind === "rename")
    return canRename(props) ? <Rename key={key} {...detail} /> : null;
  return canRemove(props) ? <Delete key={key} {...detail} /> : null;
}
function failure() {
  toast.error(SETTINGS_REFUSED_MESSAGE);
}
function Rename({ identity, owner, entry, close }: DetailProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? entry.name;
  const nameId = useId();
  const write = usePeopleWrite(identity);
  const save = () => {
    const payload = {
      ...operationIdentity(identity, owner),
      target: version(entry),
      name: name.trim(),
    };
    const response = write.retry
      ? write.retry()
      : write.run({
          method: "scoped.environment.rename",
          path: environmentPath(entry.environmentId) + "/rename",
          payload,
        });
    void response.then(close, failure);
  };
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
      <div className="space-y-1">
        <Label htmlFor={nameId}>New name</Label>
        <p id={nameId + "-hint"} className="text-ui-sm text-muted-foreground">
          Links will keep working.
        </p>
      </div>
      <div className="flex min-w-0 flex-col items-end gap-2 max-md:w-full">
        <Input
          id={nameId}
          aria-describedby={nameId + "-hint"}
          disabled={write.busy || !!write.retry}
          value={name}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          size="sm"
          disabled={write.busy || !name.trim() || name.trim() === entry.name}
          onClick={save}
        >
          {write.retry ? "Try again" : "Save"}
        </Button>
      </div>
    </div>
  );
}

type Blocker = Checklist["blockers"][number];
function MoveTargets({
  home,
  picker,
  taskId,
  close,
}: Pick<DetailProps, "home" | "picker" | "close"> & { taskId: string }) {
  const open = useTaskMoveDialogStore((state) => state.openOverview);
  const choices = picker.groups.flatMap((group) =>
    group.choices.filter(
      (row) =>
        (home.personal || !row.personal) &&
        row.role === "Editor" &&
        row.id !== home.id &&
        row.capabilities.includes("moveTaskIn") &&
        row.capabilities.includes("useComputer"),
    ),
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={!choices.length}>
          Move tasks
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {choices.map((choice) => (
          <DropdownMenuItem
            key={choice.id}
            onSelect={() => {
              const target = {
                taskId,
                taskTitle: null,
                sourceEnvironmentId: home.id,
                environmentId: choice.id,
                teamName: choice.owner,
              };
              close();
              closeSystemOverlay();
              open(target);
            }}
          >
            {environmentLabel(choice)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function blockerKind(blocker: Blocker): EnvironmentDependency["kind"] {
  switch (blocker.kind) {
    case "task":
      return "tasks";
    case "keeper":
    case "install":
      return blocker.kind;
    case "pendingWork":
      return "pending";
    case "bot":
    case "automation":
    case "rule":
      return "bot";
    case "computer":
      return "computer";
    case "sandbox":
    case "build":
    case "storage":
      return "sandbox";
    default:
      return "secret";
  }
}
function describe(blocker: Blocker) {
  if (blocker.kind === "pendingWork") return "Pending work · " + blocker.count;
  const noun = blocker.type ?? blocker.kind;
  const plural =
    blocker.count > 1 && ["task", "computer", "sandbox"].includes(noun);
  const label =
    blocker.label ?? blocker.count + " " + noun + (plural ? "s" : "");
  return blocker.destination ? label + " → " + blocker.destination : label;
}
function permittedAction(
  blocker: Blocker,
  rights: ReadonlySet<EnvironmentCapability>,
) {
  const { kind, actions, type } = blocker;
  const allowed = (action: string, right: EnvironmentCapability) =>
    actions.includes(action) && rights.has(right);
  switch (kind) {
    case "task":
      return allowed("moveTask", "moveTaskOut") ? "moveTask" : null;
    case "computer":
      return allowed("moveComputer", "moveComputerOut") ? "moveComputer" : null;
    case "sandbox":
      return allowed("deleteSandbox", "controlSandbox") ? "sandboxes" : null;
    case "install":
    case "keeper":
      if (!allowed("disconnectHere", "disconnectHere")) return null;
      return kind === "install" ? "mcp-servers" : "providers";
    case "item":
      return allowed("removeHere", "changeSettings") ? itemSection(type) : null;
    default:
      return null;
  }
}
function itemSection(type: string | undefined) {
  switch (type) {
    case "secret":
      return "secrets";
    case "env_override":
    case "variable":
      return "shell";
    case "managed_profile":
      return "providers";
    case "mcp_server":
      return "mcp-servers";
    default:
      return null;
  }
}
function matchesEntry(list: Checklist, entry: HomeEntry) {
  const { target } = list;
  return (
    !list.isDefault &&
    target.environmentId === entry.environmentId &&
    target.generation === entry.generation &&
    sameOwner(target.owner, entry.owner) &&
    target.directoryRevision === entry.directoryRevision &&
    target.rosterRevision === entry.rosterRevision &&
    target.audienceRevision === entry.audienceRevision &&
    target.accessRevision === entry.accessRevision
  );
}
function Delete({ identity, home, picker, owner, entry, close }: DetailProps) {
  const base = environmentPath(home.id);
  const read = usePeopleRead(
    identity,
    "scoped.environment.previewDelete",
    base + "/checklist",
    checklistSchema,
  );
  const write = usePeopleWrite(identity);
  const retry = write.retry;
  if (retry)
    return <DirectoryFailure retry={() => void retry().then(close, failure)} />;
  const list = read.data;
  if (read.isError || (list && !matchesEntry(list, entry)))
    return (
      <DirectoryFailure
        retry={read.isFetching ? null : () => void read.refetch()}
      />
    );
  if (!list) return <SettingsPageLoading />;
  const actionable =
    list.state === "occupied" && !read.isFetching && !write.busy;
  const rights = new Set(home.capabilities);
  const dependencies = list.blockers.map((blocker): EnvironmentDependency => {
    const id = blocker.dependencyId;
    const allowed = actionable ? permittedAction(blocker, rights) : null;
    const resolve = () => {
      if (!allowed || allowed === "moveTask") return;
      if (allowed === "moveComputer") {
        close();
        openEnvironmentComputerMove(id, home.id);
      } else if (picker.selected?.id === home.id || picker.onSelect(home.id)) {
        close();
        navigateToSettingsSection(allowed);
      }
    };
    return {
      id,
      kind: blockerKind(blocker),
      summary: describe(blocker),
      onResolve: allowed && allowed !== "moveTask" ? resolve : null,
      action:
        allowed === "moveTask" ? (
          <MoveTargets home={home} picker={picker} taskId={id} close={close} />
        ) : null,
    };
  });
  const ready =
    !read.isFetching && list.state === "ready" && list.blockers.length === 0;
  const remove = () => {
    if (!ready || write.busy) return;
    const payload = {
      ...operationIdentity(identity, owner),
      target: list.target,
      checklistRevision: list.revision,
    };
    void write
      .run({
        method: "scoped.environment.delete",
        path: base + "/delete",
        payload,
      })
      .then(close, failure);
  };
  return (
    <DeleteEnvironmentDialog
      home={home}
      dependencies={dependencies}
      canDelete={ready}
      pending={write.busy}
      onDelete={remove}
      onClose={close}
    />
  );
}
