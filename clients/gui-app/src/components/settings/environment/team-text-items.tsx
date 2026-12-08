import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import { Check, Plus, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  VariableEditSheet,
  VariablePhoneRow,
} from "@/components/settings/variable-edit-sheet";
import { useIsSmallViewport } from "@/hooks/ui/use-small-viewport";
import { configurationTextValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { cn } from "@/lib/utils";
import {
  hasLineBreak,
  useLineBreakField,
} from "@/components/settings/use-line-break-field";
import { useCanEditConfiguration } from "./configuration-source";

import {
  sameConfigurationItemAddress,
  configurationItemDraft,
  failureInScope,
  pendingWriteInScope,
  renamedRow,
  textWriteScope,
  type ConfigurationItemWrite,
  type ConfigurationItemWriteFailure,
  type ConfigurationItemWrites,
  type ConfigurationWriteTrigger,
  type PendingItemWrite,
} from "./configuration-item-writes";

import {
  ConfigurationItemWriteStatus,
  ConfigurationItemWriteError,
  ConfigurationPendingWriteStatus,
} from "./configuration-item-write-status";

// Name, value, remove. A team value is a string, so there is no Set or Unset.
const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)_4.75rem]";
const VALUE_FIELD_PLACEMENT =
  "col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto";
const ROW_ACTIONS_PLACEMENT =
  "col-start-2 row-start-1 justify-self-end sm:col-start-auto sm:row-start-auto sm:justify-self-center";

const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const OS_LABELS: Readonly<Record<Exclude<EnvironmentOs, "any">, string>> = {
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
};

/**
 * Row addresses and revisions come from the pool, never from a live host.
 *
 * `os` is the scope a new item is written under. Under `any` every item of
 * every scope is listed, each one scoped to a single OS labelled with it;
 * under a single OS only that OS's items are.
 */
export function TeamTextItems(props: {
  readonly items: readonly ConfigurationItem[];
  readonly kind: "variable" | "env_override";
  readonly os: EnvironmentOs;
  readonly providerId: string | null;
  readonly writes: ConfigurationItemWrites;
  readonly renderDetails: (item: ConfigurationItem) => ReactNode;
}): ReactNode {
  const canEdit = useCanEditConfiguration();
  const scope = textWriteScope(props.kind, props.os, props.providerId);
  const shown = pendingWriteInScope(props.writes, scope);
  const pending = shown?.write ?? null;
  const accepted = shown !== null && shown.accepted !== null;
  const busy = props.writes.pending !== null;
  const failure = failureInScope(props.writes, scope);
  const inventory = textInventory(props.items, shown, props.writes.drafts);
  const newDraft = newTextDraft(props);
  const rows = inventory.filter(scope);
  const [adding, setAdding] = useState(false);
  const showAdd = canEdit && (adding || newDraft.visible !== null);
  const fresh = acceptedNewText(accepted ? pending : null, rows);
  const dismissNew = (): void => {
    if (newDraft.held !== null) props.writes.discardDraft(newDraft.held);
    setAdding(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <ConfigurationItemWriteStatus writes={props.writes} scope={scope} />
      <div className="overflow-hidden rounded-lg border border-border/60">
        <TeamTextHeader />
        {rows.length === 0 && fresh === null && !showAdd ? (
          <p className="px-3 py-5 text-center text-ui-sm text-muted-foreground">
            No variables.
          </p>
        ) : null}
        {rows.length === 0 && fresh === null ? null : (
          <ul className="divide-y divide-border/40">
            {fresh === null ? null : (
              <li>
                <AcceptedNewTextItem write={fresh} />
              </li>
            )}
            {rows.map((item) => (
              <SavedTextRow
                key={savedRowKey(item, pending, accepted, props.writes)}
                item={item}
                items={props.items}
                draft={configurationItemDraft(props.writes, item)}
                failure={failure}
                pending={pending}
                accepted={accepted}
                busy={busy}
                kind={props.kind}
                os={props.os}
                providerId={props.providerId}
                writes={props.writes}
                details={props.renderDetails(item)}
              />
            ))}
          </ul>
        )}
        <TeamTextAddFooter
          showAdd={showAdd}
          canEdit={canEdit}
          busy={busy}
          onAdd={() => setAdding(true)}
          addRow={
            <NewTextRow
              key={`new:${props.kind}:${props.os}:${props.providerId}:${newDraft.held?.key ?? "new"}:${newDraft.visible !== null}`}
              draft={newDraft.visible}
              failure={textRowFailure(null, failure)}
              pending={pending}
              busy={busy}
              kind={props.kind}
              os={props.os}
              providerId={props.providerId}
              writes={props.writes}
              onApplied={() => setAdding(false)}
              onDismiss={dismissNew}
            />
          }
        />
      </div>
    </div>
  );
}

/**
 * Revision stays in the key so a quiet row adopts a newer pool value.
 * That remount does not blur the field, so a dirty value is committed
 * from the editor's unmount instead of being dropped with the old row.
 */
function savedRowKey(
  item: ConfigurationItem,
  pending: ConfigurationItemWrite | null,
  accepted: boolean,
  writes: ConfigurationItemWrites,
): string {
  const draft = configurationItemDraft(writes, item);
  const written = textRowWrite(item, pending) !== null;
  return `${item.os}:${item.key}:${item.revision}:${accepted && written}:${draft !== null}`;
}

function TeamTextAddFooter(props: {
  readonly showAdd: boolean;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onAdd: () => void;
  readonly addRow: ReactNode;
}): ReactNode {
  if (props.showAdd) return props.addRow;
  if (!props.canEdit) return null;
  return (
    <div className="border-t border-border/40 px-3 py-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.busy}
        onClick={props.onAdd}
      >
        <Plus className="size-3.5" />
        Add a variable
      </Button>
    </div>
  );
}

function TeamTextHeader(): ReactNode {
  return (
    <div
      className={cn(
        GRID,
        "hidden border-b border-border/40 bg-foreground/5 px-3 py-2 text-ui-xs font-medium text-muted-foreground sm:grid",
      )}
    >
      <span>Name</span>
      <span>Value</span>
      <span className="sr-only">Actions</span>
    </div>
  );
}

function AcceptedNewTextItem(props: {
  readonly write: ConfigurationItemWrite;
}): ReactNode {
  const phone = useIsSmallViewport();
  const value = configurationTextValueSchema.parse(props.write.value).value;
  return (
    <section
      aria-label={props.write.key}
      className="flex flex-col gap-1 px-3 py-2"
    >
      {phone ? (
        <VariablePhoneRow
          name={props.write.key}
          value={value}
          badge={null}
          disabled
          onEdit={null}
        />
      ) : (
        <div className={GRID}>
          <span className="truncate font-mono text-ui-xs text-foreground">
            {props.write.key}
          </span>
          <TextValue value={value} />
        </div>
      )}
    </section>
  );
}

function TextValue(props: { readonly value: string }): ReactNode {
  return (
    <span
      className={cn(
        VALUE_FIELD_PLACEMENT,
        "truncate font-mono text-ui-xs text-foreground",
      )}
    >
      {props.value}
    </span>
  );
}

function acceptedNewText(
  pending: ConfigurationItemWrite | null,
  rows: readonly ConfigurationItem[],
): ConfigurationItemWrite | null {
  if (pending === null || pending.original !== null || pending.action !== "put")
    return null;
  if (rows.some((item) => sameConfigurationItemAddress(item, pending)))
    return null;
  return pending;
}

function newTextDraft(props: {
  readonly items: readonly ConfigurationItem[];
  readonly kind: "variable" | "env_override";
  readonly os: EnvironmentOs;
  readonly providerId: string | null;
  readonly writes: ConfigurationItemWrites;
}): {
  readonly held: ConfigurationItemWrite | null;
  readonly visible: ConfigurationItemWrite | null;
} {
  const held =
    props.writes.drafts.find(
      (draft) =>
        draft.original === null &&
        draft.kind === props.kind &&
        draft.os === props.os &&
        (props.providerId === null ||
          draft.key.startsWith(`${props.providerId}:`)),
    ) ?? null;
  const observed =
    held !== null &&
    props.items.some((item) => sameConfigurationItemAddress(item, held));
  return { held, visible: observed ? null : held };
}

function textInventory(
  items: readonly ConfigurationItem[],
  pending: PendingItemWrite | null,
  drafts: readonly ConfigurationItemWrite[],
): readonly ConfigurationItem[] {
  const inventory = [...items];
  const retained = pending === null ? drafts : [...drafts, pending.write];
  for (const write of retained) {
    const original = write.original;
    if (original === null) continue;
    // A rename's original stays listed at its old address, and is never
    // listed twice, until a read shows the new name its accepted write made.
    // A new name another row already holds is not this rename's: a refused
    // rename keeps its row, even once a teammate removed the original.
    const madeNewName = write === pending?.write && pending.accepted !== null;
    if (
      !inventory.some(
        (item) =>
          sameConfigurationItemAddress(item, original) ||
          (madeNewName && sameConfigurationItemAddress(item, write)),
      )
    )
      inventory.push(original);
  }
  return inventory;
}

/**
 * The key a saved row is being renamed to: by its write in flight, else by
 * its held draft; else its own. Another row's write never renames it.
 */
function renamedKey(
  item: ConfigurationItem,
  pending: ConfigurationItemWrite | null,
  draft: ConfigurationItemWrite | null,
): string {
  for (const write of [pending, draft]) {
    if (write === null) continue;
    const renamed = renamedRow(write);
    if (renamed !== null && sameConfigurationItemAddress(renamed, item))
      return write.key;
  }
  return item.key;
}

function textDraftName(
  draft: ConfigurationItemWrite | null,
  providerId: string | null,
): string {
  if (draft === null) return "";
  return storedName(draft.key, providerId);
}

function storedName(key: string, providerId: string | null): string {
  if (providerId === null) return key;
  const prefix = `${providerId}:`;
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

function shownText(
  item: ConfigurationItem | null,
  pending: ConfigurationItemWrite | null,
  accepted: boolean,
): string {
  if (accepted && pending?.action === "put")
    return configurationTextValueSchema.parse(pending.value).value;
  return item === null
    ? ""
    : configurationTextValueSchema.parse(item.value).value;
}

function SavedTextRow(props: {
  readonly item: ConfigurationItem;
  readonly items: readonly ConfigurationItem[];
  readonly draft: ConfigurationItemWrite | null;
  readonly failure: ConfigurationItemWriteFailure | null;
  readonly pending: ConfigurationItemWrite | null;
  readonly accepted: boolean;
  readonly busy: boolean;
  readonly kind: "variable" | "env_override";
  readonly os: EnvironmentOs;
  readonly providerId: string | null;
  readonly writes: ConfigurationItemWrites;
  readonly details: ReactNode;
}): ReactNode {
  const current =
    props.items.find((item) =>
      sameConfigurationItemAddress(item, props.item),
    ) ?? null;
  const written = textRowWrite(props.item, props.pending) !== null;
  const osLabel =
    props.os === "any" && props.item.os !== null && props.item.os !== "any"
      ? OS_LABELS[props.item.os]
      : null;
  return (
    <li>
      <TeamTextEditor
        item={props.item}
        currentItem={current}
        draft={props.draft}
        failure={textRowFailure(props.item, props.failure)}
        pending={props.pending}
        busy={props.busy}
        onWrite={props.writes.write}
        onUnmountWrite={props.writes.writeOnUnmount}
        onDraftChange={props.writes.updateDraft}
        onDiscardDraft={props.writes.discardDraft}
        saving={!props.accepted && written}
        accepted={props.accepted ? written : false}
        kind={props.kind}
        os={props.os}
        osLabel={osLabel}
        providerId={props.providerId}
        details={props.details}
        onApplied={() => undefined}
        onDismiss={() => undefined}
      />
    </li>
  );
}

function NewTextRow(props: {
  readonly draft: ConfigurationItemWrite | null;
  readonly failure: ConfigurationItemWriteFailure | null;
  readonly pending: ConfigurationItemWrite | null;
  readonly busy: boolean;
  readonly kind: "variable" | "env_override";
  readonly os: EnvironmentOs;
  readonly providerId: string | null;
  readonly writes: ConfigurationItemWrites;
  readonly onApplied: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  const written = textRowWrite(null, props.pending) !== null;
  return (
    <TeamTextEditor
      item={null}
      currentItem={null}
      draft={props.draft}
      failure={props.failure}
      pending={props.pending}
      busy={props.busy}
      onWrite={props.writes.write}
      onUnmountWrite={props.writes.writeOnUnmount}
      onDraftChange={props.writes.updateDraft}
      onDiscardDraft={props.writes.discardDraft}
      saving={written ? props.pending?.original === null : false}
      accepted={false}
      kind={props.kind}
      os={props.os}
      osLabel={null}
      providerId={props.providerId}
      details={null}
      onApplied={props.onApplied}
      onDismiss={props.onDismiss}
    />
  );
}

interface TeamTextEditorProps {
  readonly failure: ConfigurationItemWriteFailure | null;
  readonly item: ConfigurationItem | null;
  readonly currentItem: ConfigurationItem | null;
  readonly draft: ConfigurationItemWrite | null;
  readonly onDraftChange: (draft: ConfigurationItemWrite) => void;
  readonly onDiscardDraft: ConfigurationItemWrites["discardDraft"];
  readonly pending: ConfigurationItemWrite | null;
  readonly busy: boolean;
  readonly onWrite: (write: ConfigurationItemWrite) => Promise<void>;
  readonly onUnmountWrite: ConfigurationItemWrites["writeOnUnmount"];
  readonly saving: boolean;
  readonly accepted: boolean;
  readonly kind: "variable" | "env_override";
  readonly os: EnvironmentOs;
  readonly osLabel: string | null;
  readonly providerId: string | null;
  readonly details: ReactNode;
  readonly onApplied: () => void;
  readonly onDismiss: () => void;
}

function TeamTextEditor(props: TeamTextEditorProps): ReactNode {
  const phone = useIsSmallViewport();
  return phone ? (
    <PhoneTeamTextEditor {...props} />
  ) : (
    <InlineTeamTextEditor {...props} />
  );
}

/** The phone writes only on its Save, the person's own write: no unmount write. */
const PHONE_SAVE_ONLY: RefObject<EnvironmentCloud | null> = { current: null };

function PhoneTeamTextEditor(props: TeamTextEditorProps): ReactNode {
  const canEdit = useCanEditConfiguration();
  const saved = shownText(props.item, props.pending, props.accepted);
  const displayName =
    props.item === null ? "" : storedName(props.item.key, props.providerId);
  const [name, setName] = useState(
    props.item === null
      ? textDraftName(props.draft, props.providerId)
      : storedName(
          renamedKey(props.item, props.pending, props.draft),
          props.providerId,
        ),
  );
  const [value, setValue] = useState(
    props.draft === null
      ? saved
      : configurationTextValueSchema.parse(props.draft.value).value,
  );
  const [open, setOpen] = useState(
    props.item === null || props.draft !== null || props.saving,
  );
  const dismiss = (): void => {
    if (props.busy) return;
    setOpen(false);
    setName(displayName);
    setValue(saved);
    if (props.draft !== null) props.onDiscardDraft(props.draft);
    if (props.item === null) props.onDismiss();
  };
  const save = (): void => {
    if (props.busy) return;
    if (props.item !== null) {
      commitSavedText(
        {
          ...props,
          name,
          displayName,
          onName: setName,
          value,
          saved,
          typedOn: PHONE_SAVE_ONLY,
        },
        "person",
      );
      if (value === saved && name.trim() === displayName) dismiss();
      return;
    }
    if (!NAME_PATTERN.test(name.trim())) return;
    props.onApplied();
    putText({
      ...props,
      key:
        props.providerId === null
          ? name.trim()
          : `${props.providerId}:${name.trim()}`,
      value,
      original: null,
    });
  };
  return (
    <PhoneTeamTextContent
      {...props}
      name={name}
      value={value}
      saved={saved}
      displayName={displayName}
      open={open}
      canEdit={canEdit}
      onSave={save}
      onClose={dismiss}
      onName={setName}
      onOpen={() => setOpen(true)}
      onValue={(next) => {
        setValue(next);
        if (props.draft !== null)
          props.onDraftChange({ ...props.draft, value: { value: next } });
      }}
    />
  );
}

interface PhoneTeamTextContentProps extends TeamTextEditorProps {
  readonly name: string;
  readonly value: string;
  readonly saved: string;
  readonly displayName: string;
  readonly open: boolean;
  readonly canEdit: boolean;
  readonly onSave: () => void;
  readonly onClose: () => void;
  readonly onName: (name: string) => void;
  readonly onValue: (value: string) => void;
  readonly onOpen: () => void;
}

function PhoneTeamTextContent(props: PhoneTeamTextContentProps): ReactNode {
  const { saved, displayName, open, canEdit } = props;
  const title = props.item === null ? "New variable" : props.item.key;
  const label = props.osLabel === null ? title : `${title} · ${props.osLabel}`;
  const feedback = (
    <>
      <ConfigurationPendingWriteStatus
        write={props.saving ? props.pending : null}
      />
      <ConfigurationItemWriteError failure={props.failure} />
    </>
  );
  return (
    <section className="flex min-w-0 flex-col gap-1" aria-label={label}>
      {props.item === null ? null : (
        <VariablePhoneRow
          name={displayName}
          value={saved}
          badge={
            props.osLabel === null ? null : (
              <Badge variant="secondary" size="xs">
                {props.osLabel}
              </Badge>
            )
          }
          disabled={props.busy}
          onEdit={canEdit ? props.onOpen : null}
        />
      )}
      <PhoneTeamTextSheet {...props} feedback={feedback} />
      {open && canEdit ? null : feedback}
      {open || props.details === null ? null : (
        <div className="flex justify-end px-3 pb-2">{props.details}</div>
      )}
    </section>
  );
}

function PhoneTeamTextSheet(
  props: PhoneTeamTextContentProps & { readonly feedback: ReactNode },
): ReactNode {
  if (!props.canEdit) return null;
  return (
    <VariableEditSheet
      open={props.open}
      title={props.item === null ? "Add a variable" : props.displayName}
      busy={props.busy}
      saveDisabled={
        props.item === null ? !NAME_PATTERN.test(props.name.trim()) : false
      }
      removeLabel={`Remove ${props.displayName}`}
      onSave={props.onSave}
      onDismiss={props.onClose}
      onRemove={
        props.currentItem === null
          ? null
          : () => {
              if (props.item === null) return;
              void props.onWrite({
                kind: props.kind,
                key: props.item.key,
                os: props.item.os,
                action: "remove",
                value: { value: props.saved },
                original: props.currentItem,
              });
            }
      }
    >
      <PhoneTeamTextFields
        name={props.name}
        value={props.value}
        busy={props.busy}
        isNew={props.item === null}
        displayName={props.displayName}
        onName={props.onName}
        onValue={props.onValue}
      />
      {props.feedback}
      {props.details}
    </VariableEditSheet>
  );
}

function PhoneTeamTextFields(props: {
  readonly name: string;
  readonly value: string;
  readonly busy: boolean;
  readonly isNew: boolean;
  readonly displayName: string;
  readonly onName: (name: string) => void;
  readonly onValue: (value: string) => void;
}): ReactNode {
  const nameId = useId();
  const valueId = useId();
  return (
    <>
      <label htmlFor={nameId} className="flex flex-col gap-2 text-ui-sm">
        Name
        <Input
          id={nameId}
          value={props.name}
          disabled={props.busy}
          spellCheck={false}
          font="mono"
          aria-label={
            props.isNew ? "New variable name" : `Name for ${props.displayName}`
          }
          placeholder={props.isNew ? "NODE_ENV" : undefined}
          onChange={(event) => props.onName(event.target.value)}
        />
      </label>
      <label htmlFor={valueId} className="flex flex-col gap-2 text-ui-sm">
        Value
        <Textarea
          id={valueId}
          value={props.value}
          disabled={props.busy}
          spellCheck={false}
          font="mono"
          rows={4}
          placeholder="value"
          aria-label={
            props.isNew
              ? "New variable value"
              : `Value for ${props.displayName}`
          }
          onChange={(event) => props.onValue(event.target.value)}
        />
      </label>
    </>
  );
}

function InlineTeamTextEditor(props: TeamTextEditorProps): ReactNode {
  const canEdit = useCanEditConfiguration();
  const saved = shownText(props.item, props.pending, props.accepted);
  const displayName =
    props.item === null ? "" : storedName(props.item.key, props.providerId);
  // A row remounted while its rename is in flight, or held after a refusal,
  // shows the new name.
  const [name, setName] = useState(() =>
    props.item === null
      ? textDraftName(props.draft, props.providerId)
      : storedName(
          renamedKey(props.item, props.pending, props.draft),
          props.providerId,
        ),
  );
  const [value, setValue] = useState(() =>
    props.draft === null
      ? saved
      : configurationTextValueSchema.parse(props.draft.value).value,
  );
  const title = props.item?.key ?? "New variable";
  const label = props.osLabel === null ? title : `${title} · ${props.osLabel}`;
  const removing =
    props.saving && props.pending !== null && props.pending.action === "remove";
  // An unmount's write goes only on the sign-in the text was typed on.
  const cloud = useEnvironmentCloud();
  const typedOn = useRef<EnvironmentCloud | null>(null);
  const changeValue = (next: string): void => {
    if (typedOn.current === null || !typedOn.current.onOriginSignIn())
      typedOn.current = cloud === null ? null : cloud();
    setValue(next);
    if (props.draft !== null)
      props.onDraftChange({ ...props.draft, value: { value: next } });
  };
  const snapshot: SavedTextCommit = {
    item: props.item,
    currentItem: props.currentItem,
    draft: props.draft,
    busy: props.busy,
    name,
    displayName,
    providerId: props.providerId,
    onName: setName,
    value,
    saved,
    kind: props.kind,
    onDiscardDraft: props.onDiscardDraft,
    onWrite: props.onWrite,
    onUnmountWrite: props.onUnmountWrite,
    typedOn,
  };
  const snapRef = useRef(snapshot);
  useEffect(() => {
    snapRef.current = snapshot;
  });
  const commitSaved = (): void => {
    commitSavedText(snapshot, "person");
  };
  useEffect(
    () => () => {
      commitSavedText(snapRef.current, "unmount");
    },
    [],
  );
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-1 px-3 py-2",
        props.item === null && "border-t border-border/40",
      )}
      aria-label={label}
    >
      {canEdit ? (
        <EditableTextRow
          item={props.item}
          name={name}
          value={value}
          displayName={displayName}
          lineBreak={hasLineBreak(saved) || hasLineBreak(value)}
          osLabel={props.osLabel}
          busy={props.busy}
          removing={removing}
          canRemove={props.currentItem !== null || removing}
          onName={setName}
          onValue={changeValue}
          onCommit={props.item === null ? () => undefined : commitSaved}
          onRemove={() => {
            if (props.item === null || props.currentItem === null) return;
            void props.onWrite({
              kind: props.kind,
              key: props.item.key,
              os: props.item.os,
              action: "remove",
              value: { value: saved },
              original: props.currentItem,
            });
          }}
          onApply={() => {
            if (props.busy || !NAME_PATTERN.test(name.trim())) return;
            const key =
              props.providerId === null
                ? name.trim()
                : `${props.providerId}:${name.trim()}`;
            const write: ConfigurationItemWrite = {
              kind: props.kind,
              key,
              os: props.os,
              action: "put",
              value: { value },
              original: null,
            };
            if (
              props.draft !== null &&
              !sameConfigurationItemAddress(props.draft, write)
            )
              props.onDiscardDraft(props.draft);
            props.onApplied();
            void props.onWrite(write);
          }}
          onDismiss={props.onDismiss}
        />
      ) : (
        <ReadOnlyTextRow
          name={displayName}
          value={saved}
          osLabel={props.osLabel}
        />
      )}
      <ConfigurationPendingWriteStatus
        write={props.saving ? props.pending : null}
      />
      <ConfigurationItemWriteError failure={props.failure} />
      {props.details === null ? null : (
        <div className="flex justify-end">{props.details}</div>
      )}
    </section>
  );
}

interface SavedTextCommit {
  readonly item: ConfigurationItem | null;
  readonly currentItem: ConfigurationItem | null;
  readonly draft: ConfigurationItemWrite | null;
  readonly busy: boolean;
  /** The name as typed, and the saved one it renames. */
  readonly name: string;
  readonly displayName: string;
  readonly providerId: string | null;
  readonly onName: (name: string) => void;
  readonly value: string;
  readonly saved: string;
  readonly kind: "variable" | "env_override";
  readonly onDiscardDraft: ConfigurationItemWrites["discardDraft"];
  readonly onWrite: (write: ConfigurationItemWrite) => Promise<void>;
  readonly onUnmountWrite: ConfigurationItemWrites["writeOnUnmount"];
  readonly typedOn: RefObject<EnvironmentCloud | null>;
}

/**
 * A saved row's value, written by the person (a blur, the phone's Save) or by
 * the row as it unmounts. A revision change, or leaving the page, unmounts the
 * row without a blur, so the unmount writes a dirty value; the hook decides
 * what an unmount may send (`ConfigurationWriteTrigger`). A new name renames
 * the row in the same save, keeping its value: the write's original is the
 * row at its old key (`configuration-item-writes.ts` sends that as `from`).
 */
function commitSavedText(
  snap: SavedTextCommit,
  trigger: ConfigurationWriteTrigger,
): void {
  if (snap.item === null || snap.busy) return;
  const key = savedTextKey(snap, snap.item, trigger);
  if (key === null) return;
  if (key === snap.item.key && snap.value === snap.saved) {
    // The person put the saved name and value back: a draft held for the row
    // goes, or a remount would type it again. An unmount keeps it.
    if (trigger === "person" && snap.draft !== null)
      snap.onDiscardDraft(snap.draft);
    return;
  }
  putText({
    kind: snap.kind,
    draft: snap.draft,
    onDiscardDraft: snap.onDiscardDraft,
    onWrite:
      trigger === "person"
        ? snap.onWrite
        : (write) => snap.onUnmountWrite(write, snap.typedOn.current),
    key,
    os: snap.item.os,
    value: snap.value,
    original: renameSource(snap),
  });
}

/**
 * The row a saved row's write is typed over: the row as read or, once a read
 * no longer lists it, the row its held draft was typed over. A source a
 * teammate removed stays a rename's precondition, so the service refuses the
 * retry rather than the retry recreating it.
 */
function renameSource(snap: SavedTextCommit): ConfigurationItem | null {
  return snap.currentItem ?? snap.draft?.original ?? null;
}

/**
 * Where a saved row's write goes: its own key, or the person's new name. An
 * unmount never renames, so it writes nothing once the name was changed. A
 * name that is not a variable name, or one typed on a row with no source to
 * rename, snaps back to the saved name and the value is written as it stands.
 */
function savedTextKey(
  snap: SavedTextCommit,
  item: ConfigurationItem,
  trigger: ConfigurationWriteTrigger,
): string | null {
  const name = snap.name.trim();
  if (name === snap.displayName) return item.key;
  if (trigger === "unmount") return null;
  if (!NAME_PATTERN.test(name) || renameSource(snap) === null) {
    snap.onName(snap.displayName);
    return item.key;
  }
  return snap.providerId === null ? name : `${snap.providerId}:${name}`;
}

function putText(input: {
  readonly kind: "variable" | "env_override";
  readonly draft: ConfigurationItemWrite | null;
  readonly onDiscardDraft: ConfigurationItemWrites["discardDraft"];
  readonly onWrite: (write: ConfigurationItemWrite) => Promise<void>;
  readonly key: string;
  readonly os: EnvironmentOs | null;
  readonly value: string;
  readonly original: ConfigurationItem | null;
}): void {
  const write: ConfigurationItemWrite = {
    kind: input.kind,
    key: input.key,
    os: input.os,
    action: "put",
    value: { value: input.value },
    original: input.original,
  };
  if (input.draft !== null && !sameConfigurationItemAddress(input.draft, write))
    input.onDiscardDraft(input.draft);
  void input.onWrite(write);
}

function textRowFailure(
  item: ConfigurationItem | null,
  failure: ConfigurationItemWriteFailure | null,
): ConfigurationItemWriteFailure | null {
  if (failure === null || textRowWrite(item, failure.write) === null)
    return null;
  return failure;
}

function textRowWrite(
  item: ConfigurationItem | null,
  pending: ConfigurationItemWrite | null,
): ConfigurationItemWrite | null {
  if (pending === null) return null;
  if (item === null) return pending.original === null ? pending : null;
  // A rename's write is the row it renames, never a row its new name names.
  return sameConfigurationItemAddress(renamedRow(pending) ?? pending, item)
    ? pending
    : null;
}

function EditableTextRow(props: {
  readonly item: ConfigurationItem | null;
  readonly name: string;
  readonly value: string;
  readonly displayName: string;
  /**
   * The saved value or the draft has a line break: a field that keeps it,
   * Enter a newline. That field reads every line break as LF, so an edited
   * value is saved with LF; an untouched one is never written.
   */
  readonly lineBreak: boolean;
  readonly osLabel: string | null;
  readonly busy: boolean;
  readonly removing: boolean;
  readonly canRemove: boolean;
  readonly onName: (value: string) => void;
  readonly onValue: (value: string) => void;
  readonly onCommit: () => void;
  readonly onRemove: () => void;
  readonly onApply: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  const isNew = props.item === null;
  const { multiline, onPaste, placeCaret } = useLineBreakField(
    props.lineBreak,
    props.onValue,
  );
  const valueLabel = isNew
    ? "New variable value"
    : `Value for ${props.displayName}`;
  // A new row's Enter is its Apply while the button is enabled, spent on it so
  // nothing around the row acts on the same press; a saved row's Enter
  // commits through the blur.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (!isNew) {
      if (isPlainEnter(event)) event.currentTarget.blur();
      return;
    }
    if (!applyEnabled(props.busy, props.name) || !isPlainEnter(event)) return;
    event.preventDefault();
    event.stopPropagation();
    props.onApply();
  };
  return (
    <div className={GRID}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Input
          value={props.name}
          disabled={props.busy}
          spellCheck={false}
          aria-label={
            isNew ? "New variable name" : `Name for ${props.displayName}`
          }
          placeholder={isNew ? "NODE_ENV" : undefined}
          className="h-8 min-w-0 flex-1"
          onChange={(event) => props.onName(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={props.onCommit}
          font="mono"
          size="xs"
        />
        {props.osLabel === null ? null : (
          <Badge variant="secondary" size="xs">
            {props.osLabel}
          </Badge>
        )}
      </div>
      {multiline ? (
        <Textarea
          ref={placeCaret}
          value={props.value}
          disabled={props.busy}
          spellCheck={false}
          aria-label={valueLabel}
          placeholder="value"
          className={cn("min-w-0", VALUE_FIELD_PLACEMENT)}
          onChange={(event) => props.onValue(event.target.value)}
          onBlur={props.onCommit}
          font="mono"
          size="xs"
          rows={4}
        />
      ) : (
        <Input
          value={props.value}
          disabled={props.busy}
          spellCheck={false}
          aria-label={valueLabel}
          placeholder="value"
          className={cn("h-8 min-w-0", VALUE_FIELD_PLACEMENT)}
          onChange={(event) => props.onValue(event.target.value)}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onBlur={props.onCommit}
          font="mono"
          size="xs"
        />
      )}
      <TextRowActions
        isNew={isNew}
        canRemove={props.canRemove}
        name={props.name}
        displayName={props.displayName}
        busy={props.busy}
        onApply={props.onApply}
        onDismiss={props.onDismiss}
        onRemove={props.onRemove}
      />
    </div>
  );
}

function TextRowActions(props: {
  readonly isNew: boolean;
  readonly canRemove: boolean;
  readonly name: string;
  readonly displayName: string;
  readonly busy: boolean;
  readonly onApply: () => void;
  readonly onDismiss: () => void;
  readonly onRemove: () => void;
}): ReactNode {
  if (props.isNew)
    return (
      <NewTextActions
        name={props.name}
        busy={props.busy}
        onApply={props.onApply}
        onDismiss={props.onDismiss}
      />
    );
  if (!props.canRemove) return <span className={ROW_ACTIONS_PLACEMENT} />;
  return (
    <TeamTextRemoveButton
      name={props.displayName}
      disabled={props.busy}
      onRemove={props.onRemove}
    />
  );
}

/** Whether a new row's Apply, button or Enter, may add it. */
function applyEnabled(busy: boolean, name: string): boolean {
  return !busy && NAME_PATTERN.test(name.trim());
}

function NewTextActions(props: {
  readonly name: string;
  readonly busy: boolean;
  readonly onApply: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  return (
    <div className={cn(ROW_ACTIONS_PLACEMENT, "flex")}>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={!applyEnabled(props.busy, props.name)}
        aria-label="Apply variable"
        onClick={props.onApply}
      >
        <Check className="size-4 text-success-foreground" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={props.busy}
        aria-label="Discard variable"
        onClick={props.onDismiss}
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}

function ReadOnlyTextRow(props: {
  readonly name: string;
  readonly value: string;
  readonly osLabel: string | null;
}): ReactNode {
  return (
    <div className={GRID}>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-mono text-ui-xs text-foreground">
          {props.name}
        </span>
        {props.osLabel === null ? null : (
          <Badge variant="secondary" size="xs">
            {props.osLabel}
          </Badge>
        )}
      </span>
      <TextValue value={props.value} />
    </div>
  );
}

function TeamTextRemoveButton(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onRemove}
      aria-label={`Remove ${props.name}`}
      className={cn(
        ROW_ACTIONS_PLACEMENT,
        "flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-destructive disabled:opacity-50",
      )}
    >
      <Trash2 className="size-4" />
    </button>
  );
}
