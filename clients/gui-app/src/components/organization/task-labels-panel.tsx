import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Lock, Pencil, Plus } from "lucide-react";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
import {
  FactoryLabelItem,
  FactoryLabelSheetRow,
} from "@/components/task-bots/factory-label";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import {
  useOrganization,
  useOrganizationTasks,
  useOrganizationView,
} from "@/hooks/organization/organization-context";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWritePress, type WritePress } from "@/hooks/use-write-press";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { cn } from "@/lib/utils";
import { TAB_COLORS } from "@/stores/tabs/tab-groups";
import {
  LABEL_NAME_MAX_LENGTH,
  nextUnusedLabelColor,
  refusesSystemLabelName,
  sendLabelCommandOnPress,
  SYSTEM_LABEL_NAME_REFUSAL,
} from "./label-editing";
import { OrganizationDot } from "./organization-metadata";
import { labelOwnerName } from "./organization-label-owner";

/** The task a Labels panel edits, as the menu or sheet that opens it knows it. */
export interface TaskLabelsTarget {
  readonly taskId: string;
  /** Whether the person may change the task. */
  readonly canEdit: boolean;
  /** A tab's menu: its labels may be changed where the cloud lists them for the task. */
  readonly poolLabelFallback: boolean;
  /** Whether the read that says if the person may change the task failed. */
  readonly rightsUnknown: boolean;
}

/** What the menu or sheet around the panel may ask of it. */
export interface TaskLabelsPanelHandle {
  /**
   * Escape pressed outside the panel (the sheet's header, the menu beside
   * it): one level back, as an Escape inside the panel goes.
   */
  readonly escape: () => void;
}

/**
 * Where the panel is drawn. In a menu, the rows that leave the panel
 * (Factory, copying another person's label) are menu items, so choosing one
 * closes the whole menu; on the phone's sheet they close the sheet.
 */
type TaskLabelsSurface =
  | { readonly kind: "menu"; readonly dropdown: boolean }
  | { readonly kind: "sheet"; readonly onClose: () => void };

type EditorTarget =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly label: LabelDefinition };

/** "kept": the delete question was answered Keep, so Delete takes focus back. */
type DeleteStep = "idle" | "asking" | "kept";

interface OpenEditor {
  readonly target: EditorTarget;
  readonly deleteStep: DeleteStep;
}

/** Where focus goes once the panel has drawn the result of an action. */
type FocusRequest =
  | { readonly kind: "search" }
  | { readonly kind: "new-label" }
  | { readonly kind: "label"; readonly labelId: string };

/** Up and Down walk these, top to bottom, wrapping at either end. */
const ROW_SELECTOR =
  '[data-labels-panel-row], [data-labels-panel-factory] [role="menuitemcheckbox"]';
const UNAVAILABLE_ROW = ':disabled, [data-disabled], [aria-disabled="true"]';
const TABBABLE =
  'input:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Names in the order a person reads a list: ignoring case, by their language. */
const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: "base" });

/**
 * A task's labels, all handled in place: a search field that only searches,
 * the person's own labels to tick, rename, recolour or delete, "New label",
 * then the labels other people put on the task and the system labels, which
 * are read-only. Where the person may not change the task, nothing in it
 * changes the task.
 *
 * It handles its own keys: the menu around it would otherwise read typing as
 * a search for one of its rows, keep Tab, and walk only the rows it owns.
 */
export function TaskLabelsPanel(props: {
  readonly target: TaskLabelsTarget;
  readonly surface: TaskLabelsSurface;
  /** Focus the search field on open; a phone would raise its keyboard. */
  readonly autoFocusSearch: boolean;
  /** Escape with nothing open inside the panel: back to what opened it. */
  readonly onExit: () => void;
  readonly handleRef: Ref<TaskLabelsPanelHandle>;
}): ReactNode {
  const { taskId } = props.target;
  const labels = useTaskLabels(props.target);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<OpenEditor | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // An editor whose label has gone (deleted here or elsewhere, possibly
  // before its command answered), or that the person may no longer use, is
  // closed, and focus goes back to the search.
  if (editor !== null && !editorStillOpen(editor.target, labels)) {
    setEditor(null);
    setFocusRequest({ kind: "search" });
  }
  useLayoutEffect(() => {
    if (focusRequest !== null) focusRequested(panelRef.current, focusRequest);
  }, [focusRequest]);
  const { autoFocusSearch } = props;
  useEffect(() => {
    if (!autoFocusSearch) return;
    // The menu's focus trap hands over to the submenu only once the
    // submenu's own focus scope has mounted, after this panel's effects:
    // focused any sooner, the field is pulled back to the "Labels" row.
    const timer = window.setTimeout(() => {
      if (panelRef.current?.contains(document.activeElement) === true) return;
      searchRef.current?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [autoFocusSearch]);
  const shown = searchLabels(labels, search, editor?.target ?? null);

  function closeEditor(focus: FocusRequest): void {
    setFocusRequest(focus);
    setEditor(null);
  }
  function setDeleteStep(deleteStep: DeleteStep): void {
    setEditor((open) => (open === null ? null : { ...open, deleteStep }));
  }
  // One level back per Escape, wherever focus is: the delete question, then
  // the editor, then the panel.
  function escape(): void {
    if (editor?.deleteStep === "asking") setDeleteStep("kept");
    else if (editor !== null) closeEditor(focusAfterEditing(editor.target));
    else props.onExit();
  }
  useImperativeHandle(props.handleRef, () => ({ escape }));
  function pressFirstMatch(): void {
    // The first match's own row knows whether its last tick is on its way.
    const row = panelRef.current?.querySelector<HTMLElement>("[data-active]");
    if (row === null || row === undefined || row.matches(UNAVAILABLE_ROW))
      return;
    row.click();
    setSearch("");
  }
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // No key reaches the menu: its typeahead would steal focus from a field.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      escape();
    } else if (event.target === searchRef.current && isPlainEnter(event)) {
      event.preventDefault();
      pressFirstMatch();
    } else if (typesIntoSearch(event)) {
      // Typing on a row goes to the search field, so the list filters.
      searchRef.current?.focus();
    }
  }
  const editorNode = (open: OpenEditor, initialName: string): ReactNode => {
    const { target } = open;
    return (
      <InlineLabelEditor
        key={target.kind === "edit" ? target.label.labelId : "create"}
        taskId={taskId}
        target={target}
        deleteStep={open.deleteStep}
        initialName={initialName}
        ownLabels={labels.own}
        onDeleteStep={setDeleteStep}
        onCancel={() => closeEditor(focusAfterEditing(target))}
        onSaved={() => {
          if (target.kind === "create") setSearch("");
          closeEditor(
            target.kind === "create"
              ? { kind: "search" }
              : focusAfterEditing(target),
          );
        }}
        onDeleted={() => closeEditor({ kind: "search" })}
      />
    );
  };

  return (
    <div
      ref={panelRef}
      role="presentation"
      className="flex min-w-0 flex-col"
      onKeyDownCapture={(event) =>
        handlePanelNavigation(event, panelRef.current, props.surface)
      }
      onKeyDown={handleKeyDown}
    >
      <div className="sticky top-0 z-10 bg-popover pb-1">
        <Input
          ref={searchRef}
          size="sm"
          type="text"
          autoComplete="off"
          aria-label="Search labels"
          placeholder="Search labels…"
          value={search}
          data-labels-panel-row=""
          data-labels-panel-home={editor === null ? "" : undefined}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {shown.own.map((label) =>
        editor !== null && label.labelId === shown.editedLabelId ? (
          editorNode(editor, label.name)
        ) : (
          <OwnLabelLine
            key={label.labelId}
            taskId={taskId}
            label={label}
            surface={props.surface}
            attached={labels.isAttached(label)}
            active={label.labelId === shown.firstMatch?.labelId}
            editable={labels.editable}
            catalogEditable={labels.catalogEditable}
            onEdit={() =>
              setEditor({ target: { kind: "edit", label }, deleteStep: "idle" })
            }
          />
        ),
      )}
      {shown.nothingMatches ? (
        <p role="status" className="px-2 py-1 text-ui-xs text-muted-foreground">
          No labels match.
        </p>
      ) : null}
      {editor?.target.kind === "create"
        ? editorNode(
            editor,
            shown.own.length === 0
              ? search.trim().slice(0, LABEL_NAME_MAX_LENGTH)
              : "",
          )
        : null}
      {labels.catalogEditable && editor?.target.kind !== "create" ? (
        <button
          type="button"
          data-labels-panel-row=""
          data-labels-panel-new=""
          className={PANEL_ROW_CLASS}
          onClick={() =>
            setEditor({ target: { kind: "create" }, deleteStep: "idle" })
          }
        >
          <Plus className="size-4 shrink-0" aria-hidden />
          New label
        </button>
      ) : null}
      <SharedLabels
        taskId={taskId}
        labels={shown.shared}
        surface={props.surface}
        canCopy={labels.canEditOrganization}
      />
      <SystemLabels
        target={props.target}
        surface={props.surface}
        showFactory={shown.factory}
        imported={shown.imported}
      />
    </div>
  );
}

/** The task's labels as the panel reads them, and what the person may do. */
interface TaskLabels {
  /** The person's own labels, by name. */
  readonly own: readonly LabelDefinition[];
  /** Labels other people put on the task. */
  readonly shared: readonly TaskLabel[];
  readonly imported: TaskLabel | undefined;
  readonly canEditOrganization: boolean;
  /** Whether labels may be ticked on or off the task from here. */
  readonly editable: boolean;
  /** Whether the person's own labels may be created, renamed or deleted here. */
  readonly catalogEditable: boolean;
  readonly isAttached: (label: LabelDefinition) => boolean;
}

function useTaskLabels(target: TaskLabelsTarget): TaskLabels {
  const organization = useOrganizationTasks([target.taskId]);
  const servedByCloud = useServedByCloud();
  const userId = organization?.userId ?? null;
  const catalog = useOrganizationView((view) => view?.catalog, Object.is);
  const applied = useOrganizationView(
    (view) => view?.taskLabels[target.taskId]?.labels,
    Object.is,
  );
  const canEditOrganization = organization?.supported === true;
  // The rule the Labels menu has always had: the task's own editors, or on a
  // tab the cloud listing the task's labels, which it does only for a task
  // the person may change.
  const editable =
    canEditOrganization &&
    applied !== undefined &&
    (target.canEdit || (target.poolLabelFallback && servedByCloud));
  return {
    own: (catalog ?? [])
      .filter((label) => label.kind === "custom" && label.ownerId === userId)
      // The host lists them in no particular order, so a new label would
      // jump once the host's copy of it arrived.
      .sort((a, b) => NAME_ORDER.compare(a.name, b.name)),
    shared: (applied ?? []).filter(
      (label) => label.kind === "custom" && label.ownerId !== userId,
    ),
    imported: (applied ?? []).find(
      (label) => label.kind === "system" && label.systemKey === "imported",
    ),
    canEditOrganization,
    editable,
    // Creating or editing one's own labels changes no task, so the task's
    // own editors may before the task has a label entry: a task still on its
    // owner's computer has none, and the host holds a new label's attach
    // until the task reaches the cloud.
    catalogEditable: canEditOrganization && (target.canEdit || editable),
    isAttached: (label) =>
      (applied ?? []).some(
        (entry) =>
          entry.ownerId === label.ownerId && entry.labelId === label.labelId,
      ),
  };
}

function editorStillOpen(target: EditorTarget, labels: TaskLabels): boolean {
  return (
    labels.catalogEditable &&
    (target.kind === "create" ||
      labels.own.some((label) => label.labelId === target.label.labelId))
  );
}

/** What the panel shows for a search. */
interface ShownLabels {
  readonly own: readonly LabelDefinition[];
  readonly shared: readonly TaskLabel[];
  readonly factory: boolean;
  readonly imported: TaskLabel | null;
  readonly editedLabelId: string | null;
  /** The label Enter in the search field ticks; none while an editor is open. */
  readonly firstMatch: LabelDefinition | null;
  readonly nothingMatches: boolean;
}

function searchLabels(
  labels: TaskLabels,
  search: string,
  editor: EditorTarget | null,
): ShownLabels {
  const query = search.trim().toLocaleLowerCase();
  const matches = (name: string): boolean =>
    name.toLocaleLowerCase().includes(query);
  const editedLabelId = editor?.kind === "edit" ? editor.label.labelId : null;
  // The label being edited stays, whatever the search says, or its editor
  // would close under the person typing in it.
  const own = labels.own.filter(
    (label) => label.labelId === editedLabelId || matches(label.name),
  );
  const shared = labels.shared.filter((label) => matches(label.name));
  const factory = matches("Factory");
  const imported =
    labels.imported !== undefined && matches(labels.imported.name)
      ? labels.imported
      : null;
  return {
    own,
    shared,
    factory,
    imported,
    editedLabelId,
    firstMatch: query === "" || editor !== null ? null : (own[0] ?? null),
    nothingMatches:
      query !== "" &&
      editor === null &&
      own.length === 0 &&
      shared.length === 0 &&
      !factory &&
      imported === null,
  };
}

function focusAfterEditing(target: EditorTarget): FocusRequest {
  return target.kind === "edit"
    ? { kind: "label", labelId: target.label.labelId }
    : { kind: "new-label" };
}

function isInEditor(target: EventTarget): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-labels-panel-editor]") !== null
  );
}

/** A character typed on a row of the list, rather than in a field. */
function typesIntoSearch(event: KeyboardEvent<HTMLElement>): boolean {
  const printable =
    event.key.length === 1 &&
    event.key !== " " &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey;
  return (
    printable &&
    !isInEditor(event.target) &&
    !(event.target instanceof HTMLInputElement)
  );
}

/**
 * Up and Down walk the panel's rows, and in a menu Tab stays in the panel
 * (a sheet traps Tab itself, together with its header). Keys that pick a
 * candidate while an input method composes text are left to it.
 */
function handlePanelNavigation(
  event: KeyboardEvent<HTMLElement>,
  panel: HTMLElement | null,
  surface: TaskLabelsSurface,
): void {
  if (panel === null || event.nativeEvent.isComposing) return;
  if (
    (event.key === "ArrowDown" || event.key === "ArrowUp") &&
    !isInEditor(event.target)
  ) {
    event.preventDefault();
    event.stopPropagation();
    moveRowFocus(panel, event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Tab" && surface.kind === "menu") {
    if (wrapTabFocus(panel, event.shiftKey)) event.preventDefault();
  }
}

/** Factory wherever a task menu has always offered it, and "Imported" on a task that has it. */
function SystemLabels(props: {
  readonly target: TaskLabelsTarget;
  readonly surface: TaskLabelsSurface;
  readonly showFactory: boolean;
  readonly imported: TaskLabel | null;
}) {
  const { target, surface } = props;
  if (!props.showFactory && props.imported === null) return null;
  return (
    <PanelGroup heading="System labels">
      {props.showFactory ? (
        <div data-labels-panel-factory="">
          {surface.kind === "menu" ? (
            <FactoryLabelItem
              taskId={target.taskId}
              canEdit={target.canEdit}
              rightsUnknown={target.rightsUnknown}
              dropdown={surface.dropdown}
            />
          ) : (
            <FactoryLabelSheetRow
              taskId={target.taskId}
              canEdit={target.canEdit}
              rightsUnknown={target.rightsUnknown}
              onPressed={surface.onClose}
            />
          )}
        </div>
      ) : null}
      {props.imported === null ? null : (
        <ImportedLabelRow label={props.imported} surface={surface} />
      )}
    </PanelGroup>
  );
}

/**
 * A row of the panel, drawn as a menu row is (`ui/context-menu.tsx`) but
 * highlighted on hover rather than by taking focus, so pointing at a row
 * never takes focus from a field.
 */
const PANEL_ROW_CLASS =
  "flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-start text-ui-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground data-active:bg-accent data-active:text-accent-foreground disabled:opacity-50 aria-disabled:opacity-50 pointer-coarse:min-h-11";

/** A group of rows under a separator and a heading, as a menu draws one. */
function PanelGroup(props: {
  readonly heading: string;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col">
      <div role="separator" className="-mx-1 my-1 h-px bg-border" />
      <div
        id={headingId}
        className="px-1.5 py-1 text-overline tracking-wide uppercase text-muted-foreground"
      >
        {props.heading}
      </div>
      {props.children}
    </div>
  );
}

function OwnLabelLine(props: {
  readonly taskId: string;
  readonly label: LabelDefinition;
  readonly surface: TaskLabelsSurface;
  readonly attached: boolean;
  /** The first match of a search, which Enter in the field ticks. */
  readonly active: boolean;
  /** Whether the label may be ticked on or off the task. */
  readonly editable: boolean;
  /** Whether the label itself may be renamed, recoloured or deleted. */
  readonly catalogEditable: boolean;
  readonly onEdit: () => void;
}) {
  const toggle = useTaskLabelToggle(props.taskId, props.label);
  // Read from the mutation cache, so a tick still on its way when the row
  // was filtered out and back in keeps it waiting.
  const pending =
    useIsMutatingOf({
      mutationKey: organizationKeys.labelToggle(
        props.taskId,
        props.label.ownerId,
        props.label.labelId,
      ),
    }) > 0;
  return (
    <div
      data-labels-panel-line=""
      className="group/label-line flex min-w-0 items-center gap-0.5"
    >
      <button
        type="button"
        role={props.surface.kind === "menu" ? "menuitemcheckbox" : "checkbox"}
        aria-checked={props.attached}
        disabled={!props.editable}
        // Only this row waits for its own tick: it stays focusable, so the
        // keyboard keeps its place, and other rows can be ticked meanwhile.
        aria-disabled={pending || undefined}
        data-labels-panel-row=""
        data-label-id={props.label.labelId}
        data-active={props.active ? "" : undefined}
        className={PANEL_ROW_CLASS}
        onClick={() => {
          if (!pending) toggle.mutate(props.attached);
        }}
      >
        <OrganizationDot color={props.label.color} />
        <span className="min-w-0 flex-1 truncate">{props.label.name}</span>
        {pending ? (
          <PendingDots />
        ) : (
          <Check
            className={cn("size-4 shrink-0", !props.attached && "invisible")}
            aria-hidden
          />
        )}
      </button>
      {props.catalogEditable ? (
        <Button
          variant="muted"
          size="icon-xs"
          aria-label={`Edit ${props.label.name}`}
          className="opacity-0 group-hover/label-line:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          onClick={props.onEdit}
        >
          <Pencil />
        </Button>
      ) : null}
    </div>
  );
}

/** Ticks one of the person's labels on the task, or takes it off. */
function useTaskLabelToggle(taskId: string, label: LabelDefinition) {
  const organization = useOrganization();
  return useMutation({
    mutationKey: organizationKeys.labelToggle(
      taskId,
      label.ownerId,
      label.labelId,
    ),
    mutationFn: async (attached: boolean) => {
      if (organization === null) return;
      await organization.command({
        kind: "labels",
        taskId,
        operations: [
          attached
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
}

/**
 * Labels other people put on the task: read-only here, with their owner's
 * name, and each a way to copy it into the person's own labels.
 */
function SharedLabels(props: {
  readonly taskId: string;
  readonly labels: readonly TaskLabel[];
  readonly surface: TaskLabelsSurface;
  readonly canCopy: boolean;
}) {
  const organization = useOrganization();
  const userId = organization?.userId ?? null;
  const collaborators = useEpicCollaboratorsQuery(props.taskId, {
    client: organization?.client ?? null,
    enabled: organization?.supported === true && props.labels.length > 0,
    poll: false,
    staleTime: 30000,
  });
  if (props.labels.length === 0) return null;
  const rows = props.labels
    .map((label) => ({
      label,
      owner:
        collaborators.data?.flatRows.find((row) => row.userId === label.ownerId)
          ?.displayName ?? labelOwnerName(label, userId),
    }))
    .sort(
      (a, b) =>
        NAME_ORDER.compare(a.owner, b.owner) ||
        NAME_ORDER.compare(a.label.name, b.label.name),
    );
  const copy = (label: TaskLabel): void =>
    organization?.openDialog({
      kind: "copy-label",
      taskId: props.taskId,
      label,
    });
  return (
    <PanelGroup heading="Labels from others">
      {rows.map(({ label, owner }) => {
        const content = (
          <>
            <OrganizationDot color={label.color} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{label.name}</span>
              <span className="truncate text-ui-xs text-muted-foreground">
                {owner}
              </span>
            </span>
            <Copy className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        );
        // The owner tells apart two people's labels of the same name.
        const name = `Copy ${label.name} from ${owner} to my labels`;
        const key = `${label.ownerId}:${label.labelId}`;
        if (props.surface.kind === "sheet")
          return (
            <button
              key={key}
              type="button"
              aria-label={name}
              disabled={!props.canCopy}
              data-labels-panel-row=""
              className={PANEL_ROW_CLASS}
              onClick={() => copy(label)}
            >
              {content}
            </button>
          );
        const Item = props.surface.dropdown
          ? DropdownMenuItem
          : ContextMenuItem;
        return (
          <Item
            key={key}
            aria-label={name}
            disabled={!props.canCopy}
            data-labels-panel-row=""
            onSelect={() => copy(label)}
          >
            {content}
          </Item>
        );
      })}
    </PanelGroup>
  );
}

/** "Imported" is put on by the system when a task is imported, and stays. */
function ImportedLabelRow(props: {
  readonly label: TaskLabel;
  readonly surface: TaskLabelsSurface;
}) {
  return (
    <div
      role={props.surface.kind === "menu" ? "menuitemcheckbox" : "checkbox"}
      aria-checked
      aria-disabled
      className="flex min-w-0 items-center gap-1.5 px-1.5 py-1 text-ui-sm text-muted-foreground pointer-coarse:min-h-11"
    >
      <OrganizationDot color={props.label.color} />
      <span className="min-w-0 flex-1 truncate">{props.label.name}</span>
      <Lock className="size-3.5 shrink-0" aria-hidden />
    </div>
  );
}

interface LabelDraft {
  /** `null` for a new label, which is put on the task once it exists. */
  readonly labelId: string | null;
  readonly name: string;
  readonly color: string;
}

/**
 * The one editor, shown in place of the label it edits or under the list for
 * a new one: a name, the nine colours, and Save or Create. An existing label
 * can be deleted from here, after one question asked in place. Escape is the
 * panel's, which steps back from wherever focus is.
 */
function InlineLabelEditor(props: {
  readonly taskId: string;
  readonly target: EditorTarget;
  readonly deleteStep: DeleteStep;
  readonly initialName: string;
  readonly ownLabels: readonly LabelDefinition[];
  readonly onDeleteStep: (step: DeleteStep) => void;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
  readonly onDeleted: () => void;
}) {
  const editing = props.target.kind === "edit" ? props.target.label : null;
  const [name, setName] = useState(props.initialName);
  const [color, setColor] = useState(
    editing?.color ?? nextUnusedLabelColor(props.ownLabels),
  );
  const [refusal, setRefusal] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    nameRef.current?.focus({ preventScroll: true });
    nameRef.current?.select();
  }, []);
  const { saveLabel, deleteLabel } = useLabelEditorCommands(props.taskId);
  const pending = saveLabel.isPending || deleteLabel.isPending;
  const asking = props.deleteStep === "asking";

  function save(): void {
    // While the delete question is open, nothing but its answer goes out.
    if (pending || asking) return;
    const trimmed = name.trim();
    const refused = labelNameRefusal(trimmed, props.ownLabels, editing);
    if (refused !== null) {
      setRefusal(refused);
      return;
    }
    if (editing !== null && trimmed === editing.name && color === editing.color)
      return props.onCancel();
    saveLabel.mutate(
      { labelId: editing?.labelId ?? null, name: trimmed, color },
      { onSuccess: props.onSaved },
    );
  }

  return (
    <form
      data-labels-panel-editor=""
      aria-label={editing === null ? "New label" : `Edit ${editing.name}`}
      className="m-1 flex flex-col gap-2 rounded-md border border-border p-2"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Input
        size="sm"
        type="text"
        autoComplete="off"
        maxLength={LABEL_NAME_MAX_LENGTH}
        aria-label={editing === null ? "Name of the new label" : "Label name"}
        aria-invalid={refusal !== null}
        // What is being saved is what the editor shows when it closes.
        readOnly={pending}
        value={name}
        data-labels-panel-home=""
        ref={nameRef}
        onKeyDown={(event) => {
          // An Enter that confirms composed text does not submit the form.
          if (event.key === "Enter" && !isPlainEnter(event))
            event.preventDefault();
        }}
        onChange={(event) => {
          setName(event.target.value);
          setRefusal(null);
        }}
      />
      <LabelColorSwatches
        value={color}
        onChange={(next) => {
          if (!pending) setColor(next);
        }}
        onEnter={save}
      />
      {refusal === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {refusal}
        </p>
      )}
      {asking && editing !== null ? (
        <DeleteQuestion
          label={editing}
          pending={pending}
          deleting={deleteLabel.isPending}
          onKeep={() => props.onDeleteStep("kept")}
          onDelete={() =>
            deleteLabel.mutate(editing.labelId, {
              onSuccess: props.onDeleted,
            })
          }
        />
      ) : (
        <EditorActions
          creating={editing === null}
          pending={pending}
          saving={saveLabel.isPending}
          focusDelete={props.deleteStep === "kept"}
          onAskDelete={() => props.onDeleteStep("asking")}
          onCancel={props.onCancel}
        />
      )}
    </form>
  );
}

/** Saves a label (a new one goes on the task once it exists), and deletes one. */
function useLabelEditorCommands(taskId: string) {
  const organization = useOrganization();
  const queryClient = useQueryClient();
  const capturePress = useWritePress();
  const saveLabel = usePressCapturedMutation<
    void,
    Error,
    LabelDraft,
    WritePress
  >(capturePress, {
    mutationKey: organizationKeys.workflow("save-label"),
    mutationFn: async (draft, write) => {
      if (organization === null) return;
      if (draft.labelId !== null) {
        await sendLabelCommandOnPress(organization, write, {
          kind: "catalog",
          command: {
            operation: "update",
            labelId: draft.labelId,
            name: draft.name,
            color: draft.color,
          },
        });
        return;
      }
      const labelId = crypto.randomUUID();
      await sendLabelCommandOnPress(organization, write, {
        kind: "catalog",
        command: {
          operation: "create",
          labelId,
          name: draft.name,
          color: draft.color,
        },
      });
      // The attach runs under the new row's own tick key, so a row that
      // shows up before it answers waits for it instead of attaching again.
      // Once the label exists the editor is done with: an attach that fails
      // has already said why, and leaves the new label in the list, unticked.
      const ownerId = organization.userId;
      if (ownerId === null) return;
      await queryClient
        .getMutationCache()
        .build(queryClient, {
          mutationKey: organizationKeys.labelToggle(taskId, ownerId, labelId),
          mutationFn: () =>
            sendLabelCommandOnPress(organization, write, {
              kind: "labels",
              taskId,
              operations: [{ operation: "attach", labelId }],
            }),
        })
        .execute(undefined)
        .catch(() => undefined);
    },
  });
  const deleteLabel = useMutation({
    mutationKey: organizationKeys.workflow("delete-label"),
    mutationFn: async (labelId: string) => {
      if (organization === null) return;
      await organization.command({
        kind: "catalog",
        command: { operation: "delete", labelId },
      });
    },
  });
  return { saveLabel, deleteLabel };
}

function EditorActions(props: {
  readonly creating: boolean;
  readonly pending: boolean;
  readonly saving: boolean;
  /** Back from the delete question: Delete takes focus again. */
  readonly focusDelete: boolean;
  readonly onAskDelete: () => void;
  readonly onCancel: () => void;
}) {
  const deleteRef = useRef<HTMLButtonElement>(null);
  const { focusDelete } = props;
  useLayoutEffect(() => {
    if (focusDelete) deleteRef.current?.focus({ preventScroll: true });
  }, [focusDelete]);
  return (
    <div className="flex items-center gap-1.5">
      {props.creating ? null : (
        <Button
          ref={deleteRef}
          type="button"
          size="xs"
          variant="destructive-ghost"
          disabled={props.pending}
          onClick={props.onAskDelete}
        >
          Delete
        </Button>
      )}
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="ms-auto"
        onClick={props.onCancel}
      >
        Cancel
      </Button>
      <Button type="submit" size="xs" disabled={props.pending}>
        {props.saving ? <PendingDots /> : null}
        {props.creating ? "Create" : "Save"}
      </Button>
    </div>
  );
}

/** The one question before a label leaves every task; it takes focus as asked. */
function DeleteQuestion(props: {
  readonly label: LabelDefinition;
  readonly pending: boolean;
  readonly deleting: boolean;
  readonly onKeep: () => void;
  readonly onDelete: () => void;
}) {
  const keepRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    keepRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="min-w-0 flex-1 text-ui-xs">
        Delete “{props.label.name}” from every task?
      </span>
      <Button
        ref={keepRef}
        type="button"
        size="xs"
        variant="outline"
        disabled={props.pending}
        onClick={props.onKeep}
      >
        Keep
      </Button>
      <Button
        type="button"
        size="xs"
        variant="destructive"
        disabled={props.pending}
        onClick={props.onDelete}
      >
        {props.deleting ? <PendingDots /> : null}
        Delete
      </Button>
    </div>
  );
}

/** Why `name` can't be saved, or `null` when it can. */
function labelNameRefusal(
  name: string,
  ownLabels: readonly LabelDefinition[],
  editing: LabelDefinition | null,
): string | null {
  if (name === "") return "Give the label a name.";
  if (refusesSystemLabelName(name, editing?.name ?? null))
    return SYSTEM_LABEL_NAME_REFUSAL;
  const normalized = name.toLocaleLowerCase();
  const taken = ownLabels.find(
    (label) =>
      label.labelId !== editing?.labelId &&
      label.name.trim().toLocaleLowerCase() === normalized,
  );
  return taken === undefined
    ? null
    : `You already have a label named “${taken.name}”.`;
}

/**
 * The nine colours as one radio group: Tab reaches the chosen one, and Left
 * and Right move through them, choosing as they go. On a touch screen each
 * is a finger's size.
 */
function LabelColorSwatches(props: {
  readonly value: string;
  readonly onChange: (color: string) => void;
  readonly onEnter: () => void;
}) {
  const selected = props.value.toLowerCase();
  // A colour from before labels had only these nine leaves none chosen.
  const tabStop = TAB_COLORS.some(({ value }) => value === selected)
    ? selected
    : TAB_COLORS[0].value;
  return (
    <div
      role="radiogroup"
      aria-label="Label color"
      tabIndex={-1}
      className="flex flex-wrap gap-1 pointer-coarse:gap-2"
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          props.onEnter();
          return;
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const swatches = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="radio"]',
          ),
        ];
        const index = swatches.findIndex(
          (swatch) => swatch === document.activeElement,
        );
        const step = event.key === "ArrowRight" ? 1 : -1;
        const next =
          swatches[(index + step + swatches.length) % swatches.length];
        next.focus();
        next.click();
      }}
    >
      {TAB_COLORS.map(({ name, value }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={selected === value}
          aria-label={name}
          tabIndex={value === tabStop ? 0 : -1}
          onClick={() => props.onChange(value)}
          className="flex size-6 items-center justify-center rounded-full bg-[var(--swatch)] text-black ring-offset-2 ring-offset-popover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-checked:ring-2 aria-checked:ring-foreground/60 pointer-coarse:size-10"
          style={{ "--swatch": value } as CSSProperties}
        >
          {selected === value ? (
            <Check className="size-3.5" aria-hidden />
          ) : null}
        </button>
      ))}
    </div>
  );
}

function PendingDots() {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant="dots"
    />
  );
}

function availableRows(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(ROW_SELECTOR)].filter(
    (row) => !row.matches(UNAVAILABLE_ROW),
  );
}

/** Moves focus to the next row from the one holding focus, wrapping. */
function moveRowFocus(panel: HTMLElement, step: 1 | -1): void {
  const rows = availableRows(panel);
  if (rows.length === 0) return;
  const active = document.activeElement;
  // From a pencil, the row it sits beside.
  const line = active?.closest("[data-labels-panel-line]") ?? null;
  const current = rows.findIndex(
    (row) => row === active || line?.contains(row) === true,
  );
  // From outside the rows, Down starts at the top and Up at the bottom.
  const from = current === -1 && step === -1 ? 0 : current;
  rows[(from + step + rows.length) % rows.length].focus();
}

/** Tab from the panel's last control to its first, and back. */
function wrapTabFocus(panel: HTMLElement, backwards: boolean): boolean {
  const stops = [...panel.querySelectorAll<HTMLElement>(TABBABLE)];
  const first = stops.at(0);
  const last = stops.at(-1);
  if (first === undefined || last === undefined) return false;
  if (backwards && document.activeElement === first) {
    last.focus();
    return true;
  }
  if (!backwards && document.activeElement === last) {
    first.focus();
    return true;
  }
  return false;
}

function focusRequested(panel: HTMLElement | null, request: FocusRequest) {
  if (panel === null) return;
  let target: HTMLElement | null | undefined = null;
  if (request.kind === "search")
    target = panel.querySelector<HTMLElement>("input[data-labels-panel-row]");
  else if (request.kind === "new-label")
    target = panel.querySelector<HTMLElement>("[data-labels-panel-new]");
  else {
    const row = [
      ...panel.querySelectorAll<HTMLElement>("[data-label-id]"),
    ].find((candidate) => candidate.dataset.labelId === request.labelId);
    // A row that cannot be ticked yet cannot take focus: its pencil does.
    target = row?.matches(":disabled")
      ? row.parentElement?.querySelector<HTMLElement>("button:not(:disabled)")
      : row;
  }
  // A row that has gone (its label deleted elsewhere) leaves the search.
  (target ?? panel.querySelector<HTMLElement>("input"))?.focus({
    preventScroll: true,
  });
}
