import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { Check, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  VariableEditSheet,
  VariablePhoneRow,
} from "@/components/settings/variable-edit-sheet";
import { useIsSmallViewport } from "@/hooks/ui/use-small-viewport";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  hasLineBreak,
  useLineBreakField,
} from "@/components/settings/use-line-break-field";

/**
 * Shared inline environment-override editor (Settings → Providers per-provider,
 * and Settings → Shell host-process). One flat, column-aligned table:
 * `Name · Set/Unset value · actions`, with an explicit staged add row; a row
 * on hold reads `NAME · on hold until you choose · Review`. `value:
 * null` is an explicit unset (drop a variable the process would otherwise
 * inherit). The parent owns the mutations.
 */

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Single grid shared by the header, every row, and the add row so the column
// edges line up exactly (the previous header/rows used different padding). The
// last track is fixed so the row delete button and the add button never shift
// the Name/Value boundaries. Below `sm`, preview rows open an edit sheet and
// the table header hides.
const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)_4.75rem]";
const VALUE_FIELD_PLACEMENT =
  "col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto";
const ROW_ACTIONS_PLACEMENT =
  "col-start-2 row-start-1 justify-self-end sm:col-start-auto sm:row-start-auto sm:justify-self-center";

type EnvMode = "set" | "unset";

export interface EnvOverrideValue {
  readonly key: string;
  readonly value: string | null;
  /** Distinguishes rows with the same name in different scopes. */
  readonly identity?: string;
  readonly renderIdentity?: string;
  readonly osLabel?: string | null;
  readonly draft?: {
    readonly key: string;
    readonly value: string | null;
  } | null;
  readonly status?: ReactNode;
  readonly sourceItem?: ConfigurationItem;
  readonly removable?: boolean;
  readonly readOnly?: boolean;
}

export interface EnvOverrideService {
  readonly allowUnset: boolean;
  /** Names where a phone sheet's Save writes, since the sheet covers the page. */
  readonly saveLabel: string;
  readonly canEdit: boolean;
  readonly scopeKey: string;
  readonly newDraft: {
    readonly key: string;
    readonly value: string | null;
  } | null;
  readonly status: ReactNode;
  readonly newStatus: ReactNode;
  readonly renderDetails: (entry: EnvOverrideValue) => ReactNode;
  readonly onCommit: (
    original: EnvOverrideValue | null,
    key: string,
    value: string | null,
  ) => void;
  readonly onDelete: (original: EnvOverrideValue) => void;
  readonly captureOrigin: () => EnvironmentCloud | null;
  readonly onUnmountCommit: (
    original: EnvOverrideValue,
    value: string | null,
    origin: EnvironmentCloud | null,
  ) => void;
  readonly onDraftChange: (
    original: EnvOverrideValue | null,
    value: string | null,
  ) => void;
  readonly onDiscardDraft: (original: EnvOverrideValue | null) => void;
}

interface PendingEnvWrite {
  readonly oldKey: string;
  readonly key: string;
  readonly action: "put" | "remove";
  readonly original: EnvOverrideValue | null;
}

interface SavedEnvRow {
  readonly key: string;
}

function rowIdentity(entry: EnvOverrideValue): string {
  return entry.identity ?? entry.key;
}

function variableRowLabel(entry: EnvOverrideValue): string {
  const name = entry.sourceItem?.key ?? entry.key;
  return entry.osLabel === undefined || entry.osLabel === null
    ? name
    : `${name} · ${entry.osLabel}`;
}

function hasRowDraft(entry: EnvOverrideValue): boolean {
  return entry.draft !== undefined && entry.draft !== null;
}

function isReadOnlyDesktop(
  service: EnvOverrideService | undefined,
  phone: boolean,
  entry: EnvOverrideValue,
): boolean {
  return (service?.canEdit === false || entry.readOnly === true) && !phone;
}

function allowsUnset(service: EnvOverrideService | undefined): boolean {
  return service?.allowUnset ?? true;
}

function canEditVariable(
  service: EnvOverrideService | undefined,
  entry: EnvOverrideValue,
): boolean {
  return service?.canEdit !== false && entry.readOnly !== true;
}

function savesInvalidName(
  service: EnvOverrideService | undefined,
  value: string | null,
  entry: EnvOverrideValue,
): boolean {
  return service !== undefined && value !== entry.value;
}

function OsBadge(props: {
  readonly label: string | null | undefined;
}): ReactNode {
  return props.label === null || props.label === undefined ? null : (
    <Badge variant="secondary" size="xs">
      {props.label}
    </Badge>
  );
}

function variableNameLayout(phone: boolean, service: boolean): string {
  if (phone) return "flex w-full flex-col gap-2 text-ui-sm";
  return service ? "flex min-w-0 items-center gap-1.5" : "contents";
}

function showVariableAdd(
  adding: boolean,
  service: EnvOverrideService | undefined,
): boolean {
  return (
    service?.canEdit !== false &&
    (adding || (service !== undefined && service.newDraft !== null))
  );
}

interface Draft {
  readonly key: string;
  readonly value: string;
  readonly mode: EnvMode;
  readonly error: string | null;
}

function modeForValue(value: string | null): EnvMode {
  return value === null ? "unset" : "set";
}

function draftOf(entry: EnvOverrideValue): Draft {
  return {
    key: entry.key,
    value: entry.value ?? "",
    mode: modeForValue(entry.value),
    error: null,
  };
}

function draftShowsEntry(draft: Draft, entry: EnvOverrideValue): boolean {
  return (
    draft.key === entry.key &&
    draft.value === (entry.value ?? "") &&
    draft.mode === modeForValue(entry.value) &&
    draft.error === null
  );
}

/**
 * The latest save of the row named `key` that was refused because the
 * setting changed elsewhere first; `seq` counts refusals so a second one
 * for the same row is seen too.
 */
export interface EnvStaleRefusal {
  readonly key: string;
  readonly seq: number;
}

function isEnvMode(value: string): value is EnvMode {
  return value === "set" || value === "unset";
}

/**
 * Whether a SET value carries leading or trailing whitespace.
 *
 * Surfaced rather than stripped, and the distinction is load-bearing. This
 * value is handed to the spawned CLI byte for byte, and the providers each read
 * it their own way: most treat `"   "` as SET and resolve a directory literally
 * named three spaces under their own cwd, while a few (`claude-code`, `hermes`,
 * reasonix's `REASONIX_HOME`) strip it themselves and treat it as unset. The
 * host models each of those individually so a probe looks where the CLI looks.
 * Normalizing here would make this editor disagree with all of them at once and
 * hide the difference from the only person who can say which they meant - a
 * pasted path with a stray space and a deliberately padded value look identical
 * once trimmed. So: say what will happen, and put the fix one click away.
 */
function hasEdgeWhitespace(value: string): boolean {
  return value !== value.trim();
}

/**
 * The one line below a row: a blocking error if there is one, otherwise the
 * whitespace notice. Shared by the edit row and the add row so the precedence
 * is stated once.
 */
function EnvRowFooter(props: {
  readonly draft: Draft;
  readonly disabled: boolean;
  readonly onTrim: () => void;
}) {
  const { draft, disabled, onTrim } = props;
  if (draft.error !== null) {
    return <p className="text-ui-xs text-destructive">{draft.error}</p>;
  }
  if (draft.mode !== "set" || !hasEdgeWhitespace(draft.value)) return null;
  return <EnvValueWhitespaceNotice disabled={disabled} onTrim={onTrim} />;
}

function EnvValueWhitespaceNotice(props: {
  readonly disabled: boolean;
  readonly onTrim: () => void;
}) {
  const { disabled, onTrim } = props;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-xs text-[var(--term-ansi-yellow)]">
      <span>
        Leading or trailing spaces are part of this value — the CLI receives it
        exactly as written.
      </span>
      <button
        type="button"
        disabled={disabled}
        // Keep focus in the field: a blur here would commit the untrimmed value
        // first and this would trim it in a second write.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onTrim}
        className="underline underline-offset-2 hover:no-underline disabled:opacity-50"
      >
        Trim spaces
      </button>
    </p>
  );
}

function draftError(key: string, otherKeys: readonly string[]): string | null {
  if (!ENV_KEY_PATTERN.test(key)) {
    return "Name must match /^[A-Za-z_][A-Za-z0-9_]*$/.";
  }
  if (otherKeys.includes(key)) return `${key} already exists.`;
  return null;
}

/**
 * Retain only the submitted row. A new name, added or renamed to, stays in its
 * draft until the save ends, and the list's own row of that name waits.
 */
function envRowsWithPending(
  overrides: readonly EnvOverrideValue[],
  pending: PendingEnvWrite | null,
): EnvOverrideValue[] {
  if (pending === null) return [...overrides];
  const rows = overrides.filter(
    (entry) =>
      pending.action !== "put" ||
      pending.oldKey === pending.key ||
      entry.key !== pending.key,
  );
  const original = pending.original;
  if (
    original !== null &&
    !rows.some((entry) => rowIdentity(entry) === rowIdentity(original))
  )
    rows.push(original);
  return rows;
}

type EnvOverrideEditorProps = {
  readonly overrides: readonly EnvOverrideValue[];
  readonly disabled: boolean;
  readonly onFreshAddOpenChange: ((open: boolean) => void) | undefined;
  readonly namePlaceholder: string;
  readonly emptyLabel: string;
  /**
   * A short note under a row, by key ("Pending", "dev-box uses: error · Use
   * everywhere"). An empty map for a list with nothing to say.
   */
  readonly rowNotes: ReadonlyMap<string, ReactNode>;
  /** The latest stale refusal of a row's save, or `null` for none. */
  readonly staleRefusal: EnvStaleRefusal | null;
  readonly renderDetails?: (key: string) => ReactNode;
} & (
  | {
      readonly service?: undefined;
      readonly onCommit: (
        oldKey: string,
        newKey: string,
        value: string | null,
      ) => void | Promise<void>;
      readonly onDelete: (key: string) => void | Promise<void>;
    }
  | { readonly service: EnvOverrideService }
);

function sheetSaveLabel(service: EnvOverrideService | undefined): string {
  return service?.saveLabel ?? "Save";
}

function variableDetails(
  props: EnvOverrideEditorProps,
  entry: EnvOverrideValue,
): ReactNode {
  return props.service === undefined
    ? (props.renderDetails?.(entry.key) ?? null)
    : props.service.renderDetails(entry);
}

export function EnvOverrideEditor(props: EnvOverrideEditorProps) {
  const { namePlaceholder, emptyLabel } = props;
  const phone = useIsSmallViewport();
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<PendingEnvWrite | null>(null);
  const [savedRow, setSavedRow] = useState<SavedEnvRow | null>(null);
  const submittingRef = useRef(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const disabled = props.disabled || pending !== null;
  // Retain the submitted row until the caller finishes its post-write read.
  const overrides = envRowsWithPending(props.overrides, pending);
  const keys = overrides.map((entry) => entry.key);
  async function submit(
    write: PendingEnvWrite,
    run: () => void | Promise<void>,
  ): Promise<void> {
    if (pending !== null || submittingRef.current) return;
    submittingRef.current = true;
    setPending(write);
    setWriteError(null);
    try {
      await run();
      submittingRef.current = false;
      if (write.oldKey === "" && write.action === "put") {
        setAdding(false);
        props.onFreshAddOpenChange?.(false);
      }
      setSavedRow({
        key:
          write.original === null ? write.oldKey : rowIdentity(write.original),
      });
      setPending(null);
    } catch (error) {
      submittingRef.current = false;
      setPending(null);
      const failure = reportedSaveFailure(
        error,
        "Couldn't save this variable.",
      );
      if (failure === null) return;
      setWriteError(
        failure instanceof Error
          ? failure.message
          : "Couldn't save this variable.",
      );
    }
  }
  const onCommit = (
    oldKey: string,
    key: string,
    value: string | null,
    original: EnvOverrideValue | null,
  ): void => {
    if (props.service !== undefined) {
      if (!props.service.canEdit) return;
      props.service.onCommit(original, key, value);
      if (original === null) {
        if (adding) props.onFreshAddOpenChange?.(false);
        setAdding(false);
      }
      return;
    }
    void submit(
      {
        oldKey,
        key,
        action: "put",
        original,
      },
      () => props.onCommit(oldKey, key, value),
    );
  };
  const onDelete = (entry: EnvOverrideValue): void => {
    if (props.service !== undefined) {
      if (!props.service.canEdit) return;
      props.service.onDelete(entry);
      return;
    }
    void submit(
      {
        oldKey: entry.key,
        key: entry.key,
        action: "remove",
        original: entry,
      },
      () => props.onDelete(entry.key),
    );
  };
  const feedback = <EnvWriteFeedback writeError={writeError} />;
  // Every phone sheet shows the editor's one write error, so opening or
  // closing a sheet clears it: an error never shows in a sheet it is not from.
  const clearSheetError = (): void => setWriteError(null);
  const showAdd = showVariableAdd(adding, props.service);

  return (
    <div
      className={
        props.service === undefined ? undefined : "flex flex-col gap-3"
      }
    >
      {props.service?.status}
      <div className="overflow-hidden rounded-lg border border-border/60">
        <div
          className={cn(
            GRID,
            // muted-fill-ok: header band inside a border-border/60 container and
            // carrying its own border-b; a collapse loses the tint, not the row
            "hidden border-b border-border/40 bg-muted/30 px-3 py-2 text-ui-xs font-medium text-muted-foreground sm:grid",
          )}
        >
          <span>Name</span>
          <div className="flex items-center gap-2">
            {/* Spacer mirrors the Set/Unset select width (+ gap) so the "Value"
              label sits above the value input, not the action dropdown. */}
            {allowsUnset(props.service) ? (
              <span className="w-[5.25rem] shrink-0" aria-hidden="true" />
            ) : null}
            <span>Value</span>
          </div>
          <span className="sr-only">Actions</span>
        </div>
        {overrides.length === 0 && !showAdd && pending === null ? (
          <div className="px-3 py-5 text-center text-ui-sm text-muted-foreground">
            {emptyLabel}
          </div>
        ) : null}
        {overrides.length > 0 ? (
          <ul className="divide-y divide-border/40">
            {overrides.map((entry) => (
              <EnvOverrideRow
                phone={phone}
                feedback={feedback}
                onSheetToggle={clearSheetError}
                key={entry.renderIdentity ?? rowIdentity(entry)}
                entry={entry}
                otherKeys={
                  props.service === undefined
                    ? keys.filter((k) => k !== entry.key)
                    : []
                }
                disabled={disabled}
                note={props.rowNotes.get(entry.key) ?? null}
                details={variableDetails(props, entry)}
                staleRefusal={props.staleRefusal}
                savedRow={savedRow}
                onCommit={onCommit}
                onDelete={onDelete}
                service={props.service}
              />
            ))}
          </ul>
        ) : null}
        {showAdd ? (
          <EnvOverrideAddRow
            key={props.service?.scopeKey}
            phone={phone}
            feedback={feedback}
            existingKeys={props.service === undefined ? keys : []}
            disabled={disabled}
            namePlaceholder={namePlaceholder}
            onAdd={(key, value) => {
              onCommit("", key, value, null);
            }}
            onCancel={() => {
              setAdding(false);
              if (adding) props.onFreshAddOpenChange?.(false);
              props.service?.onDiscardDraft(null);
              if (phone) clearSheetError();
            }}
            service={props.service}
          />
        ) : null}
        {!showAdd && props.service?.canEdit !== false ? (
          <div className="border-t border-border/40 px-3 py-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                props.onFreshAddOpenChange?.(true);
                setAdding(true);
                if (phone) clearSheetError();
              }}
            >
              <Plus className="size-3.5" />
              Add a variable
            </Button>
          </div>
        ) : null}
        {phone ? null : feedback}
      </div>
    </div>
  );
}

function EnvWriteFeedback(props: {
  readonly writeError: string | null;
}): ReactNode {
  return props.writeError === null ? null : (
    <p role="alert" className="px-3 py-2 text-ui-xs text-destructive">
      {props.writeError}
    </p>
  );
}

function EnvOverrideRow(props: {
  readonly phone: boolean;
  readonly feedback: ReactNode;
  readonly onSheetToggle: () => void;
  readonly entry: EnvOverrideValue;
  readonly otherKeys: readonly string[];
  readonly disabled: boolean;
  readonly note: ReactNode;
  readonly details: ReactNode;
  readonly staleRefusal: EnvStaleRefusal | null;
  readonly savedRow: SavedEnvRow | null;
  readonly onCommit: (
    oldKey: string,
    newKey: string,
    value: string | null,
    original: EnvOverrideValue | null,
  ) => void;
  readonly onDelete: (entry: EnvOverrideValue) => void;
  readonly service: EnvOverrideService | undefined;
}) {
  const { entry, otherKeys, disabled, onCommit, onDelete } = props;
  const { open, setOpen, draft, setDraft, setFollowing, editDraft } =
    useEnvRowDraft(entry, props.savedRow, props.staleRefusal, props.phone);
  const recordValue = useVariableUnmountWrite({
    entry,
    draft,
    otherKeys,
    onCommit,
    phone: props.phone,
    service: props.service,
  });

  const commitValue = (nextValue: string | null): void => {
    const nextKey = draft.key.trim();
    const error = draftError(nextKey, otherKeys);
    if (error !== null) {
      setDraft((current) => ({
        ...current,
        key: entry.key,
        error: props.service === undefined ? error : null,
      }));
      if (savesInvalidName(props.service, nextValue, entry)) {
        onCommit(entry.key, entry.key, nextValue, entry);
      }
      return;
    }
    setDraft((current) => ({ ...current, error: null }));
    if (nextKey !== entry.key || nextValue !== entry.value) {
      onCommit(entry.key, nextKey, nextValue, entry);
    } else {
      props.service?.onDiscardDraft(entry);
    }
  };

  const commit = (): void =>
    commitValue(draft.mode === "unset" ? null : draft.value);

  const trimValue = (): void => {
    const nextValue = draft.value.trim();
    editDraft((current) => ({ ...current, value: nextValue }));
    if (!props.phone) commitValue(nextValue);
  };

  const editor = (
    <>
      <div className={props.phone ? "flex flex-col gap-4" : GRID}>
        <EnvDraftFields
          draft={draft}
          disabled={disabled}
          lockName
          phone={props.phone}
          lineBreak={lineBreakIn(entry, draft)}
          nameLabel={`Name for ${entry.key}`}
          valueLabel={`Value for ${entry.key}`}
          onName={(key) => editDraft((current) => ({ ...current, key }))}
          onValue={(value) => {
            recordValue(value);
            editDraft((current) => ({ ...current, value }));
          }}
          onMode={(mode) => {
            recordValue(mode === "unset" ? null : draft.value);
            editDraft((current) => ({ ...current, mode }));
          }}
          onCommit={commit}
          service={props.service}
          osLabel={entry.osLabel}
        />
        {props.phone ? null : (
          <ExistingVariableActions
            entry={entry}
            disabled={disabled}
            onDelete={onDelete}
          />
        )}
      </div>
      <EnvRowNote note={props.note} />
      {props.service === undefined ? (
        <EnvRowFooter draft={draft} disabled={disabled} onTrim={trimValue} />
      ) : null}
      <EnvRowDetails details={props.details} />
      {entry.status}
    </>
  );
  if (isReadOnlyDesktop(props.service, props.phone, entry))
    return (
      <li
        aria-label={variableRowLabel(entry)}
        className="flex flex-col gap-1 px-3 py-2"
      >
        <div className={GRID}>
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono text-ui-xs text-foreground">
              {entry.key}
            </span>
            <OsBadge label={entry.osLabel} />
          </span>
          <span
            className={cn(
              VALUE_FIELD_PLACEMENT,
              "truncate font-mono text-ui-xs text-foreground",
            )}
          >
            {entry.value ?? "Unset"}
          </span>
        </div>
        {entry.status}
        <EnvRowDetails details={props.details} />
      </li>
    );
  if (!props.phone)
    return (
      <li
        aria-label={
          props.service === undefined ? undefined : variableRowLabel(entry)
        }
        className="flex flex-col gap-1 px-3 py-2"
      >
        {editor}
      </li>
    );
  const dismiss = (): void => {
    if (disabled) return;
    setOpen(false);
    setFollowing(false);
    setDraft(draftOf(entry));
    props.service?.onDiscardDraft(entry);
    props.onSheetToggle();
  };
  const canEdit = canEditVariable(props.service, entry);
  const sheetOpen = open && canEdit;
  return (
    <li
      aria-label={
        props.service === undefined ? undefined : variableRowLabel(entry)
      }
      className="flex min-w-0 flex-col gap-1"
    >
      <VariablePhoneRow
        name={entry.key}
        value={entry.value === null ? "Unset" : entry.value}
        badge={<OsBadge label={entry.osLabel} />}
        disabled={disabled}
        onEdit={
          canEdit
            ? () => {
                // Open on the stored value and follow it until the first edit, so
                // Save never writes back a value changed while the sheet was shut.
                setFollowing(true);
                setDraft(draftOf(entry));
                setOpen(true);
                props.onSheetToggle();
              }
            : null
        }
      />
      {sheetOpen ? null : (
        <EnvPhoneRowStatus note={props.note} details={props.details} />
      )}
      {sheetOpen ? null : entry.status}
      <VariableEditSheet
        open={sheetOpen}
        title={entry.key}
        busy={disabled}
        saveDisabled={false}
        saveLabel={sheetSaveLabel(props.service)}
        removeLabel={`Remove ${entry.key}`}
        onSave={() => {
          if (!canEdit) return;
          if (draftShowsEntry(draft, entry)) dismiss();
          else commit();
        }}
        onRemove={
          entry.removable === false || !canEdit ? null : () => onDelete(entry)
        }
        onDismiss={dismiss}
      >
        {editor}
        {props.feedback}
      </VariableEditSheet>
    </li>
  );
}

function EnvRowNote(props: { readonly note: ReactNode }): ReactNode {
  if (props.note === null) return null;
  return (
    <p data-testid="env-row-note" className="text-ui-xs text-muted-foreground">
      {props.note}
    </p>
  );
}

function EnvRowDetails(props: { readonly details: ReactNode }): ReactNode {
  if (props.details === null) return null;
  return <div className="flex justify-end">{props.details}</div>;
}

/**
 * Under a closed phone row: its note and details, as the desktop row shows
 * them. An open sheet shows them in the sheet instead.
 */
function EnvPhoneRowStatus(props: {
  readonly note: ReactNode;
  readonly details: ReactNode;
}): ReactNode {
  if (props.note === null && props.details === null) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3 pb-2">
      <EnvRowNote note={props.note} />
      <EnvRowDetails details={props.details} />
    </div>
  );
}

function ExistingVariableActions(props: {
  readonly entry: EnvOverrideValue;
  readonly disabled: boolean;
  readonly onDelete: (entry: EnvOverrideValue) => void;
}): ReactNode {
  if (props.entry.removable === false)
    return <span className={ROW_ACTIONS_PLACEMENT} />;
  return (
    <RemoveVariableButton
      name={props.entry.key}
      disabled={props.disabled}
      onDelete={() => props.onDelete(props.entry)}
    />
  );
}

function RemoveVariableButton(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onDelete: (key: string) => void;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() => props.onDelete(props.name)}
      aria-label={`Remove ${props.name}`}
      // muted-fill-ok: hover also swings the icon to text-destructive, so
      // the state keeps a channel that no theme can collapse
      className={cn(
        ROW_ACTIONS_PLACEMENT,
        "flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-destructive disabled:opacity-50",
      )}
    >
      <Trash2 className="size-4" />
    </button>
  );
}

function EnvOverrideAddRow(props: {
  readonly phone: boolean;
  readonly feedback: ReactNode;
  readonly existingKeys: readonly string[];
  readonly disabled: boolean;
  readonly namePlaceholder: string;
  readonly onAdd: (key: string, value: string | null) => void;
  readonly onCancel: () => void;
  readonly service: EnvOverrideService | undefined;
}) {
  const { existingKeys, disabled, namePlaceholder, onAdd, onCancel } = props;
  const [draft, setDraft] = useState<Draft>(() => ({
    key: props.service?.newDraft?.key ?? "",
    value: props.service?.newDraft?.value ?? "",
    mode: props.service?.newDraft?.value === null ? "unset" : "set",
    error: null,
  }));

  const add = (): void => {
    const nextKey = draft.key.trim();
    const nextValue = draft.mode === "unset" ? null : draft.value;
    const error = draftError(nextKey, existingKeys);
    if (error !== null) {
      setDraft((current) => ({ ...current, error }));
      return;
    }
    onAdd(nextKey, nextValue);
  };
  const canAdd =
    !disabled &&
    (props.service === undefined
      ? draft.key.trim().length > 0
      : ENV_KEY_PATTERN.test(draft.key.trim()));
  // Enter does what the check button does, while the button is enabled, and
  // is spent on it: nothing around the row acts on the same press.
  const addOnEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (props.phone || !canAdd || !isPlainEnter(event)) return;
    event.preventDefault();
    event.stopPropagation();
    add();
  };

  const editor = (
    <>
      <div className={props.phone ? "flex flex-col gap-4" : GRID}>
        <label
          className={
            props.phone ? "flex w-full flex-col gap-2 text-ui-sm" : "contents"
          }
        >
          {props.phone ? "Name" : null}
          <Input
            value={draft.key}
            disabled={disabled}
            spellCheck={false}
            placeholder={namePlaceholder}
            aria-label="New variable name"
            className="h-8"
            onChange={(event) =>
              setDraft((current) => ({ ...current, key: event.target.value }))
            }
            onKeyDown={addOnEnter}
            font="mono"
            size="xs"
          />
        </label>
        <EnvValueField
          phone={props.phone}
          lineBreak={props.phone}
          value={draft.value}
          mode={draft.mode}
          disabled={disabled}
          ariaLabel="New variable value"
          className={VALUE_FIELD_PLACEMENT}
          onModeChange={(mode) => {
            props.service?.onDraftChange(
              null,
              mode === "unset" ? null : draft.value,
            );
            setDraft((current) => ({ ...current, mode }));
          }}
          onValueChange={(value) => {
            props.service?.onDraftChange(null, value);
            setDraft((current) => ({ ...current, value }));
          }}
          onBlur={() => undefined}
          onKeyDown={addOnEnter}
          allowUnset={allowsUnset(props.service)}
        />
        {props.phone ? null : (
          <div className={cn(ROW_ACTIONS_PLACEMENT, "flex")}>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={!canAdd}
              aria-label="Apply variable"
              onClick={add}
            >
              <Check className="size-4 text-[var(--term-ansi-green)]" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={disabled}
              aria-label="Discard variable"
              onClick={onCancel}
            >
              <X className="size-4" />
            </Button>
          </div>
        )}
      </div>
      {props.service === undefined ? (
        <EnvRowFooter
          draft={draft}
          disabled={disabled}
          onTrim={() =>
            setDraft((current) => ({ ...current, value: current.value.trim() }))
          }
        />
      ) : null}
      {props.service?.newStatus}
    </>
  );
  if (!props.phone)
    return (
      <div className="flex flex-col gap-1 border-t border-border/40 px-3 py-2">
        {editor}
      </div>
    );
  return (
    <VariableEditSheet
      open
      title="Add a variable"
      busy={disabled}
      saveLabel={sheetSaveLabel(props.service)}
      saveDisabled={
        props.service === undefined
          ? draft.key.trim().length === 0
          : !ENV_KEY_PATTERN.test(draft.key.trim())
      }
      removeLabel="Remove"
      onRemove={null}
      onSave={add}
      onDismiss={onCancel}
    >
      {editor}
      {props.feedback}
    </VariableEditSheet>
  );
}

/** The saved value or the draft has a line break. */
function lineBreakIn(entry: EnvOverrideValue, draft: Draft): boolean {
  return (
    (entry.value !== null && hasLineBreak(entry.value)) ||
    hasLineBreak(draft.value)
  );
}

function EnvDraftFields(props: {
  readonly draft: Draft;
  readonly disabled: boolean;
  readonly lockName: boolean;
  readonly phone: boolean;
  /**
   * The saved value or the draft has a line break: a field that keeps it,
   * Enter a newline. That field reads every line break as LF, so an edited
   * value is saved with LF; an untouched one is never written.
   */
  readonly lineBreak: boolean;
  readonly nameLabel: string;
  readonly valueLabel: string;
  readonly onName: (name: string) => void;
  readonly onValue: (value: string) => void;
  readonly onMode: (mode: EnvMode) => void;
  readonly onCommit: () => void;
  readonly service: EnvOverrideService | undefined;
  readonly osLabel: string | null | undefined;
}): ReactNode {
  // A phone writes only from the sheet's Save, never on blur.
  const onBlur = props.phone ? () => undefined : props.onCommit;
  return (
    <>
      <label
        className={variableNameLayout(props.phone, props.service !== undefined)}
      >
        {props.phone ? "Name" : null}
        <Input
          value={props.draft.key}
          disabled={props.disabled || props.lockName}
          spellCheck={false}
          aria-label={props.nameLabel}
          className={
            props.service !== undefined && !props.phone
              ? "h-8 min-w-0 flex-1"
              : "h-8"
          }
          font="mono"
          size="xs"
          onChange={(event) => props.onName(event.target.value)}
          onBlur={onBlur}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) event.currentTarget.blur();
          }}
        />
        {props.phone ? null : <OsBadge label={props.osLabel} />}
      </label>
      <EnvValueField
        phone={props.phone}
        lineBreak={props.phone || props.lineBreak}
        value={props.draft.value}
        mode={props.draft.mode}
        disabled={props.disabled}
        ariaLabel={props.valueLabel}
        className={VALUE_FIELD_PLACEMENT}
        onModeChange={props.onMode}
        onValueChange={props.onValue}
        onBlur={onBlur}
        onKeyDown={(event) => {
          if (isPlainEnter(event)) event.currentTarget.blur();
        }}
        allowUnset={allowsUnset(props.service)}
      />
    </>
  );
}

function EnvValueField(props: {
  /** The sheet's stacked field under a "Value" label, in place of the row's. */
  readonly phone: boolean;
  readonly lineBreak: boolean;
  readonly value: string;
  readonly mode: EnvMode;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly className: string;
  readonly onModeChange: (mode: EnvMode) => void;
  readonly onValueChange: (value: string) => void;
  readonly onBlur: () => void;
  /** Keys in the single-line value; the multi-line one keeps Enter as a newline. */
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly allowUnset: boolean;
}) {
  const {
    value,
    mode,
    disabled,
    ariaLabel,
    className,
    onModeChange,
    onValueChange,
    onBlur,
    onKeyDown,
  } = props;
  const { multiline, onPaste, placeCaret } = useLineBreakField(
    props.lineBreak,
    onValueChange,
  );
  return (
    <div
      className={cn(
        props.phone
          ? "flex w-full flex-col gap-2 text-ui-sm"
          : "flex min-w-0 items-center gap-2",
        className,
      )}
    >
      {props.phone ? "Value" : null}
      {props.allowUnset ? (
        <Select
          value={mode}
          disabled={disabled}
          onValueChange={(next) => {
            if (isEnvMode(next)) onModeChange(next);
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={`${ariaLabel} action`}
            className="h-8 w-[5.25rem] shrink-0"
            onBlur={onBlur}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="set">Set</SelectItem>
            <SelectItem value="unset">Unset</SelectItem>
          </SelectContent>
        </Select>
      ) : null}
      {multiline ? (
        <Textarea
          ref={placeCaret}
          value={mode === "unset" ? "" : value}
          disabled={disabled || mode === "unset"}
          spellCheck={false}
          aria-label={ariaLabel}
          placeholder={mode === "unset" ? "not set" : "value"}
          className={props.phone ? undefined : "min-w-0 flex-1"}
          font="mono"
          rows={4}
          onChange={(event) => onValueChange(event.target.value)}
          onBlur={onBlur}
        />
      ) : (
        <Input
          value={mode === "unset" ? "" : value}
          disabled={disabled || mode === "unset"}
          spellCheck={false}
          aria-label={ariaLabel}
          placeholder={mode === "unset" ? "not set" : "value"}
          className="h-8 min-w-0 flex-1"
          onChange={(event) => onValueChange(event.target.value)}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          font="mono"
          size="xs"
        />
      )}
    </div>
  );
}

function useVariableUnmountWrite(props: {
  readonly entry: EnvOverrideValue;
  readonly draft: Draft;
  readonly otherKeys: readonly string[];
  readonly onCommit: (
    oldKey: string,
    key: string,
    value: string | null,
    original: EnvOverrideValue | null,
  ) => void;
  readonly phone: boolean;
  readonly service: EnvOverrideService | undefined;
}): (value: string | null) => void {
  const { entry, draft, otherKeys, onCommit, phone, service } = props;
  const typedOn = useRef<EnvironmentCloud | null>(null);
  const serviceRef = useRef(service);
  useEffect(() => {
    serviceRef.current = service;
  }, [service]);
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const entryRef = useRef(entry);
  useEffect(() => {
    entryRef.current = entry;
  }, [entry]);
  const otherKeysRef = useRef(otherKeys);
  useEffect(() => {
    otherKeysRef.current = otherKeys;
  }, [otherKeys]);
  const onCommitRef = useRef(onCommit);
  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  const phoneRef = useRef(phone);
  useEffect(() => {
    phoneRef.current = phone;
  }, [phone]);
  useEffect(() => {
    return () => {
      if (phoneRef.current) return;
      const current = draftRef.current;
      const currentEntry = entryRef.current;
      const nextKey = current.key.trim();
      const nextValue = current.mode === "unset" ? null : current.value;
      if (serviceRef.current !== undefined) {
        if (!serviceRef.current.canEdit) return;
        if (nextKey === currentEntry.key && nextValue !== currentEntry.value)
          serviceRef.current.onUnmountCommit(
            currentEntry,
            nextValue,
            typedOn.current,
          );
        return;
      }
      const error = draftError(nextKey, otherKeysRef.current);
      if (error !== null) return;
      if (nextKey !== currentEntry.key || nextValue !== currentEntry.value) {
        onCommitRef.current(currentEntry.key, nextKey, nextValue, currentEntry);
      }
    };
  }, []);

  return (value) => {
    if (service === undefined) return;
    if (typedOn.current === null || !typedOn.current.onOriginSignIn())
      typedOn.current = service.captureOrigin();
    service.onDraftChange(entry, value);
  };
}

function useEnvRowDraft(
  entry: EnvOverrideValue,
  savedRow: SavedEnvRow | null,
  staleRefusal: EnvStaleRefusal | null,
  phone: boolean,
) {
  const [open, setOpen] = useState(phone && hasRowDraft(entry));
  const [draft, setDraft] = useState<Draft>(() =>
    entry.draft === undefined || entry.draft === null
      ? draftOf(entry)
      : draftOf(entry.draft),
  );
  // Until the person edits, and again after a completed save or stale
  // refusal, the draft follows the stored value: an untouched, normalized or
  // superseded draft is never written back over it.
  const [seenSavedRow, setSeenSavedRow] = useState(savedRow);
  const saved =
    savedRow !== seenSavedRow && savedRow?.key === rowIdentity(entry);
  if (savedRow !== seenSavedRow) setSeenSavedRow(savedRow);
  const [following, setFollowing] = useState(
    entry.draft === undefined || entry.draft === null,
  );
  const [seenRefusal, setSeenRefusal] = useState(() => staleRefusal?.seq ?? 0);
  if (saved) {
    setOpen(false);
    setFollowing(true);
    setDraft(draftOf(entry));
  } else if (staleRefusal !== null && staleRefusal.seq !== seenRefusal) {
    setSeenRefusal(staleRefusal.seq);
    if (staleRefusal.key === entry.key) {
      setFollowing(true);
      setDraft(draftOf(entry));
    }
  } else if (following && !draftShowsEntry(draft, entry)) {
    setDraft(draftOf(entry));
  }
  const editDraft = (update: (current: Draft) => Draft): void => {
    setFollowing(false);
    setDraft(update);
  };
  return { open, setOpen, draft, setDraft, setFollowing, editDraft };
}
