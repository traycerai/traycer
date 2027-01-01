import { useMutation } from "@tanstack/react-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWritePress, type WritePress } from "@/hooks/use-write-press";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { TabColorPicker } from "@/components/layout/tabs/tab-appearance-menu";
import { LABEL_COLORS } from "./label-colors";
import {
  useCreatesLabelsIn,
  useOrganization,
  useOrganizationTasks,
  useOrganizationView,
  useTaskCatalogOwnerId,
  type OrganizationCommandAction,
} from "@/hooks/organization/organization-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { OrganizationDot, OrganizationSyncNote } from "./organization-metadata";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { labelCatalogs, type LabelCatalog } from "./label-catalogs";
import { compareLabels } from "./label-order";
import { captureOrganizationDialogOpener } from "./organization-dialog-focus";
import {
  createLabelCommand,
  labelNameTakenRefusal,
  refusesSystemLabelName,
  sendLabelCommandOnPress,
  SYSTEM_LABEL_NAME_REFUSAL,
} from "./label-editing";
import {
  TaskLabelsSheet,
  type TaskLabelsSheetRequest,
} from "./task-labels-sheet";

export type OrganizationDialog =
  | { kind: "labels"; taskId: string; canEdit: boolean }
  | { kind: "manage-labels" }
  | ({ kind: "task-labels-sheet" } & TaskLabelsSheetRequest);

export function OrganizationDialogHost(props: {
  readonly dialog: OrganizationDialog | null;
  readonly onClose: () => void;
  readonly returnFocusTo?: HTMLElement | null;
}) {
  const { dialog, onClose } = props;
  const openerRef = useRef<HTMLElement | null>(null);
  if (dialog === null) return null;
  if (dialog.kind === "task-labels-sheet")
    return (
      <TaskLabelsSheet
        request={dialog}
        onClose={onClose}
        returnFocusTo={props.returnFocusTo ?? null}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={() => {
          openerRef.current =
            props.returnFocusTo ?? captureOrganizationDialogOpener();
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          openerRef.current = null;
          if (!opener?.isConnected) return;
          // This controlled dialog has no DialogTrigger for Radix to restore.
          event.preventDefault();
          opener.focus({ preventScroll: true });
        }}
      >
        <OrganizationDialogBody dialog={dialog} />
      </DialogContent>
    </Dialog>
  );
}

function OrganizationDialogBody({
  dialog,
}: {
  readonly dialog: Exclude<OrganizationDialog, { kind: "task-labels-sheet" }>;
}) {
  switch (dialog.kind) {
    case "labels":
      return (
        <TaskLabelsEditor
          key={dialog.taskId}
          taskId={dialog.taskId}
          canEdit={dialog.canEdit}
        />
      );
    case "manage-labels":
      return <ManageLabels />;
  }
}

function NameColorFields(props: {
  readonly name: string;
  readonly color: string;
  readonly onName: (name: string) => void;
  readonly onColor: (color: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={id}>Name</Label>
        <Input
          id={id}
          maxLength={80}
          value={props.name}
          onChange={(e) => props.onName(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label>Color</Label>
        <TabColorPicker
          menu={false}
          color={props.color}
          onChange={props.onColor}
        />
      </div>
    </div>
  );
}

function SaveButton(props: {
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Button type="submit" disabled={props.pending || props.disabled}>
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="dots"
        />
      ) : null}
      {props.children}
    </Button>
  );
}

type LabelEditorState =
  | {
      kind: "create";
      /** The catalog the label joins unless another is chosen. */
      ownerId: string;
      /** The catalogs to choose from; no choice is offered for one. */
      catalogs: readonly LabelCatalog[];
    }
  | { kind: "edit"; label: LabelDefinition };
type LabelDialogState =
  | LabelEditorState
  | { kind: "delete"; label: LabelDefinition };

function labelEditorDescription(
  editor: LabelEditorState,
  taskId: string | null,
): string {
  if (editor.kind === "edit")
    return "Changes apply to every task using this label.";
  if (taskId !== null) return "Create a label and apply it to this task.";
  return editor.catalogs.length > 1
    ? "Add a label to your labels or a team's."
    : "Add a label to your labels.";
}

function labelSaveText(
  editor: LabelEditorState,
  taskId: string | null,
): string {
  if (editor.kind === "edit") return "Save";
  return taskId === null ? "Create label" : "Create and apply";
}

function LabelCatalogPicker(props: {
  readonly editor: LabelEditorState;
  readonly ownerId: string;
  readonly onOwnerId: (ownerId: string) => void;
}) {
  const catalogId = useId();
  if (props.editor.kind !== "create" || props.editor.catalogs.length <= 1)
    return null;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={catalogId}>Add to</Label>
      <Select value={props.ownerId} onValueChange={props.onOwnerId}>
        <SelectTrigger id={catalogId} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.editor.catalogs.map((entry) => (
            <SelectItem key={entry.ownerId} value={entry.ownerId}>
              {entry.heading}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function LabelEditor(props: {
  readonly editor: LabelEditorState;
  readonly applyTaskId: string | null;
  readonly onClose: () => void;
}) {
  const organization = useOrganization();
  const editing = props.editor.kind === "edit" ? props.editor.label : null;
  const [name, setName] = useState(editing?.name ?? "");
  const [color, setColor] = useState(editing?.color ?? LABEL_COLORS[1].value);
  const [ownerId, setOwnerId] = useState(
    props.editor.kind === "edit"
      ? props.editor.label.ownerId
      : props.editor.ownerId,
  );
  const key = labelNameKey(name.trim());
  const catalog = useOrganizationView((view) => view?.catalog, Object.is);
  // A name is taken only within the label's own catalog.
  const collision = catalog?.find(
    (l) =>
      l.ownerId === ownerId &&
      labelNameKey(l.name) === key &&
      l.labelId !== editing?.labelId,
  );
  const reserved = refusesSystemLabelName(name, editing?.name ?? null);
  const capturePress = useWritePress();
  const saveLabel = usePressCapturedMutation<void, Error, void, WritePress>(
    capturePress,
    {
      mutationKey: organizationKeys.workflow("save-label"),
      mutationFn: async (_variables, write) => {
        if (organization === null) return;
        const command = (action: OrganizationCommandAction): Promise<void> =>
          sendLabelCommandOnPress(organization, write, action);
        const labelId = editing?.labelId ?? crypto.randomUUID();
        await command({
          kind: "catalog",
          command:
            editing === null
              ? createLabelCommand(
                  { labelId, name: name.trim(), color },
                  ownerId,
                  organization.userId,
                )
              : { operation: "update", labelId, name: name.trim(), color },
        });
        if (props.applyTaskId !== null && editing === null)
          await command({
            kind: "labels",
            taskId: props.applyTaskId,
            operations: [{ operation: "attach", labelId }],
          });
        props.onClose();
      },
    },
  );
  const pending = saveLabel.isPending;
  const saveText = labelSaveText(props.editor, props.applyTaskId);
  function save() {
    if (
      organization === null ||
      pending ||
      !name.trim() ||
      reserved ||
      collision
    )
      return;
    saveLabel.mutate();
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {editing === null ? "Create label" : "Edit label everywhere"}
        </DialogTitle>
        <DialogDescription>
          {labelEditorDescription(props.editor, props.applyTaskId)}
        </DialogDescription>
      </DialogHeader>
      <LabelCatalogPicker
        editor={props.editor}
        ownerId={ownerId}
        onOwnerId={setOwnerId}
      />
      <NameColorFields
        name={name}
        color={color}
        onName={setName}
        onColor={setColor}
      />
      {reserved ? (
        <p className="text-ui-xs text-destructive">
          {SYSTEM_LABEL_NAME_REFUSAL}
        </p>
      ) : null}
      {/* A pending create may already be present in the optimistic catalog. */}
      {collision && !pending ? (
        <p className="text-ui-xs">{labelNameTakenRefusal(collision.name)}</p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          Cancel
        </Button>
        <SaveButton
          pending={pending}
          disabled={!name.trim() || !!collision || reserved}
        >
          {saveText}
        </SaveButton>
      </DialogFooter>
    </form>
  );
}

function TaskLabelsEditor(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
}) {
  const { taskId, canEdit } = props;
  const applied = useOrganizationView(
    (view) => view?.taskLabels[taskId]?.labels,
    Object.is,
  );
  useOrganizationTasks([taskId]);
  const catalogOwnerId = useTaskCatalogOwnerId(taskId);
  const creatable = useCreatesLabelsIn(catalogOwnerId) && canEdit;
  const catalog = useOrganizationView((view) => view?.catalog, Object.is);
  // The task's catalog to tick from, where the person may change the task,
  // and whatever is on the task.
  const labels = [
    ...(canEdit ? (catalog ?? []) : []).filter(
      (label) => label.kind === "custom" && label.ownerId === catalogOwnerId,
    ),
    ...(applied ?? []),
  ]
    .filter(
      (label, index, all) =>
        all.findIndex((entry) => labelKey(entry) === labelKey(label)) === index,
    )
    .sort(compareLabels);
  if (catalogOwnerId === null) return null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Task organization</DialogTitle>
        <DialogDescription>
          {canEdit
            ? "Choose this task's labels."
            : "You can view this task's labels."}
        </DialogDescription>
      </DialogHeader>
      <LabelCatalogList
        task={{ taskId, canEdit, labels: applied }}
        catalogs={[
          { ownerId: catalogOwnerId, heading: null, labels, creatable },
        ]}
      />
    </>
  );
}

function ManageLabels() {
  const organization = useOrganization();
  const teams = useAuthStore((state) => state.shareableTeams);
  const catalog = useOrganizationView((view) => view?.catalog, Object.is);
  const userId = organization?.userId ?? null;
  const catalogs =
    userId === null
      ? []
      : labelCatalogs(
          catalog ?? [],
          userId,
          teams,
          organization?.createsTeamLabels === true,
        );
  return (
    <>
      <DialogHeader>
        <DialogTitle>Manage Labels</DialogTitle>
        <DialogDescription>
          Edits apply everywhere a label is used. Deleting a label removes it
          from every task.
        </DialogDescription>
      </DialogHeader>
      <LabelCatalogList
        task={null}
        catalogs={
          catalogs.length > 1
            ? catalogs
            : catalogs.map((entry) => ({ ...entry, heading: null }))
        }
      />
    </>
  );
}

type LabelListTask = {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly labels: TaskLabel[] | undefined;
};

/** A catalog as the list draws it; one alone needs no heading. */
type ListedLabelCatalog = Omit<LabelCatalog, "heading"> & {
  readonly heading: string | null;
};

function labelKey(label: LabelDefinition): string {
  return `${label.ownerId}:${label.labelId}`;
}

/** Both entry points keep their list mounted while a focused child dialog is open. */
function LabelCatalogList(props: {
  readonly task: LabelListTask | null;
  readonly catalogs: readonly ListedLabelCatalog[];
}) {
  const organization = useOrganization();
  const [search, setSearch] = useState("");
  const [child, setChild] = useState<{
    editor: LabelDialogState;
    opener: HTMLElement | null;
  } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const query = search.toLocaleLowerCase();
  const shown = props.catalogs
    .map((entry) => ({
      ...entry,
      labels: entry.labels.filter((label) =>
        label.name.toLocaleLowerCase().includes(query),
      ),
    }))
    // A search lists only the catalogs it finds a label in.
    .filter((entry) => query === "" || entry.labels.length > 0);
  const labels = shown.flatMap((entry) => entry.labels);
  const creatable = props.catalogs.flatMap((entry) =>
    entry.creatable && entry.heading !== null
      ? [{ ...entry, heading: entry.heading }]
      : [],
  );
  const createIn =
    props.catalogs.find((entry) => entry.creatable)?.ownerId ?? null;
  const taskId = props.task?.taskId ?? null;

  function openEditor(editor: LabelDialogState, opener: HTMLElement | null) {
    setChild({ editor, opener });
  }
  const toggleLabel = useMutation({
    mutationKey: organizationKeys.workflow("toggle-label"),
    mutationFn: async (label: LabelDefinition) => {
      if (!organization || !props.task?.canEdit) return;
      await organization.command({
        kind: "labels",
        taskId: props.task.taskId,
        operations: [
          props.task.labels?.some(
            (applied) => labelKey(applied) === labelKey(label),
          )
            ? {
                operation: "remove",
                ownerId: label.ownerId,
                labelId: label.labelId,
              }
            : { operation: "attach", labelId: label.labelId },
        ],
      });
    },
  });
  const pendingLabel = toggleLabel.isPending
    ? labelKey(toggleLabel.variables)
    : null;
  function toggle(label: LabelDefinition) {
    if (!organization || !props.task?.canEdit || toggleLabel.isPending) return;
    toggleLabel.mutate(label);
  }

  return (
    <>
      <Input
        ref={searchRef}
        type="search"
        aria-label="Search labels"
        placeholder="Search labels…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <section
        aria-label="Labels"
        className="max-h-[45vh] min-h-0 space-y-0.5 overflow-y-auto"
      >
        {shown.map((entry) => (
          <LabelCatalogGroup key={entry.ownerId} heading={entry.heading}>
            {entry.labels.map((label) => (
              <TaskLabelCatalogRow
                key={labelKey(label)}
                label={label}
                task={props.task}
                pendingLabel={pendingLabel}
                onToggle={() => void toggle(label)}
                onOpenEditor={openEditor}
              />
            ))}
            {entry.heading !== null && entry.labels.length === 0 ? (
              <p className="px-2 py-1.5 text-ui-sm text-muted-foreground">
                No labels yet
              </p>
            ) : null}
          </LabelCatalogGroup>
        ))}
        <LabelListEmptyState
          loading={props.task !== null && props.task.labels === undefined}
          empty={
            labels.length === 0 &&
            shown.every((entry) => entry.heading === null)
          }
          search={search}
        />
      </section>
      <DialogFooter>
        {createIn === null ? null : (
          <Button
            variant="outline"
            className="mr-auto"
            onClick={(event) =>
              openEditor(
                { kind: "create", ownerId: createIn, catalogs: creatable },
                event.currentTarget,
              )
            }
          >
            <Plus />
            Create label
          </Button>
        )}
        <OrganizationSyncNote taskId={taskId} labels={labels} />
      </DialogFooter>
      {child ? (
        <LabelDefinitionDialog
          editor={child.editor}
          applyTaskId={taskId}
          opener={child.opener}
          fallbackFocusRef={searchRef}
          onClose={() =>
            setChild((current) => (current === child ? null : current))
          }
        />
      ) : null}
    </>
  );
}

/** One catalog's rows, under its heading where several catalogs are listed. */
function LabelCatalogGroup(props: {
  readonly heading: string | null;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  if (props.heading === null) return props.children;
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="space-y-0.5 border-t border-border pt-1 first:border-t-0 first:pt-0"
    >
      <h3
        id={headingId}
        className="px-2 pt-1 pb-0.5 text-ui-xs font-medium text-muted-foreground"
      >
        {props.heading}
      </h3>
      {props.children}
    </div>
  );
}

function LabelListEmptyState(props: {
  readonly loading: boolean;
  readonly empty: boolean;
  readonly search: string;
}) {
  if (props.loading)
    return (
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant="dots"
      />
    );
  if (!props.empty) return null;
  return (
    <p className="px-2 py-4 text-ui-sm text-muted-foreground">
      {props.search ? "No matching labels" : "No labels yet"}
    </p>
  );
}

function TaskLabelCatalogRow(props: {
  readonly label: LabelDefinition;
  readonly task: LabelListTask | null;
  readonly pendingLabel: string | null;
  readonly onToggle: () => void;
  readonly onOpenEditor: (
    editor: LabelDialogState,
    opener: HTMLElement | null,
  ) => void;
}) {
  const { label, task } = props;
  // Only a label of the person's catalogs, their own or a team's, is theirs
  // to rename or delete.
  const inCatalogs = useOrganizationView(
    (view) =>
      view?.catalog.some((entry) => labelKey(entry) === labelKey(label)) ===
      true,
    Object.is,
  );
  const custom = label.kind === "custom";
  return (
    <LabelCatalogRow
      label={label}
      editable={custom ? inCatalogs : false}
      assignment={
        task?.canEdit === true && custom
          ? {
              checked:
                task.labels?.some(
                  (applied) => labelKey(applied) === labelKey(label),
                ) === true,
              disabled:
                props.pendingLabel !== null || task.labels === undefined,
            }
          : null
      }
      pending={props.pendingLabel === labelKey(label)}
      onToggle={props.onToggle}
      onEdit={(editor) =>
        props.onOpenEditor(editor, captureOrganizationDialogOpener())
      }
    />
  );
}

function LabelCatalogRow(props: {
  readonly label: LabelDefinition;
  /** Whether the label may be renamed, recoloured or deleted from here. */
  readonly editable: boolean;
  readonly assignment: { checked: boolean; disabled: boolean } | null;
  readonly pending: boolean;
  readonly onToggle: () => void;
  readonly onEdit: (editor: LabelDialogState) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/5">
      {props.assignment ? (
        <Checkbox
          id={id}
          aria-label={props.label.name}
          checked={props.assignment.checked}
          aria-disabled={props.assignment.disabled}
          onCheckedChange={
            props.assignment.disabled ? undefined : props.onToggle
          }
        />
      ) : null}
      <OrganizationDot color={props.label.color} />
      <label
        htmlFor={props.assignment ? id : undefined}
        className="min-w-0 flex-1 text-ui-sm"
      >
        <span className="block break-words">{props.label.name}</span>
        {props.label.kind === "system" ? (
          <span className="mt-0.5 block break-words text-ui-xs text-muted-foreground">
            System
          </span>
        ) : null}
      </label>
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="dots"
        />
      ) : null}
      {props.editable ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Options for ${props.label.name}`}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() =>
                props.onEdit({ kind: "edit", label: props.label })
              }
            >
              <Pencil />
              Edit label
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                props.onEdit({ kind: "delete", label: props.label })
              }
            >
              <Trash2 />
              Delete label
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function LabelDefinitionDialog(props: {
  readonly editor: LabelDialogState;
  readonly applyTaskId: string | null;
  readonly opener: HTMLElement | null;
  readonly fallbackFocusRef: RefObject<HTMLInputElement | null>;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          const target = props.opener?.isConnected
            ? props.opener
            : props.fallbackFocusRef.current;
          if (!target?.isConnected) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        {props.editor.kind === "delete" ? (
          <DeleteLabelEditor
            label={props.editor.label}
            onClose={props.onClose}
          />
        ) : (
          <LabelEditor
            editor={props.editor}
            applyTaskId={props.applyTaskId}
            onClose={props.onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeleteLabelEditor(props: {
  readonly label: LabelDefinition;
  readonly onClose: () => void;
}) {
  const organization = useOrganization();
  const deleteLabel = useMutation({
    mutationKey: organizationKeys.workflow("delete-label"),
    mutationFn: async () => {
      if (!organization) return;
      await organization.command({
        kind: "catalog",
        command: { operation: "delete", labelId: props.label.labelId },
      });
      props.onClose();
    },
  });
  const pending = deleteLabel.isPending;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Delete label</DialogTitle>
        <DialogDescription>
          Delete “{props.label.name}” from every task?
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" disabled={pending} onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          disabled={pending}
          onClick={() => {
            if (!organization || pending) return;
            deleteLabel.mutate();
          }}
        >
          {pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant="dots"
            />
          ) : null}
          Delete everywhere
        </Button>
      </DialogFooter>
    </>
  );
}
