import { chatRunSettingsSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import {
  isFieldRecord,
  type PreferenceFieldRecord as Row,
  type PreferenceFieldValue as Value,
} from "@traycer-clients/shared/preference-field-edits";

type Fields = Record<string, Value>;
const conflict = Symbol("conflict");
type Result = Value | undefined | typeof conflict;

function equal(left: Value | undefined, right: Value | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function put(fields: Fields, key: string, value: Value | undefined): void {
  if (value === undefined) delete fields[key];
  else fields[key] = value;
}

function changedFields(
  base: Row,
  edit: Row,
  latest: Row,
): Row | typeof conflict {
  const next = new Map(Object.entries(latest));
  for (const key of new Set([...Object.keys(base), ...Object.keys(edit)])) {
    if (equal(base[key], edit[key])) continue;
    if (!equal(base[key], latest[key]) && !equal(latest[key], edit[key]))
      return conflict;
    if (Object.hasOwn(edit, key)) next.set(key, edit[key]);
    else next.delete(key);
  }
  return Object.fromEntries(next);
}

function settings(base: Value, edit: Value, latest: Value): Result {
  if (!isFieldRecord(base) || !isFieldRecord(edit) || !isFieldRecord(latest))
    return conflict;
  if (edit.harnessId !== latest.harnessId) return conflict;
  const merged = changedFields(base, edit, latest);
  if (
    merged === conflict ||
    !chatRunSettingsSchemaPreUltracode.safeParse(merged).success
  )
    return conflict;
  return merged;
}

function paths(value: Value): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const path of value) {
    if (typeof path !== "string") return null;
    result.push(path);
  }
  return result;
}

function workspace(base: Value, edit: Value, latest: Value): Result {
  if (!isFieldRecord(base) || !isFieldRecord(edit) || !isFieldRecord(latest))
    return conflict;
  const old = paths(base.folders),
    requested = paths(edit.folders),
    current = paths(latest.folders);
  if (old === null || requested === null || current === null) return conflict;
  const removed = new Set(old);
  const original = new Set(old);
  for (const path of requested) removed.delete(path);
  const included = new Set(current.filter((path) => !removed.has(path)));
  for (const path of requested) if (!original.has(path)) included.add(path);
  const folders = [...included];
  // A merge must never silently evict a folder chosen in another document.
  if (folders.length > 50) return conflict;
  const info = folderInfo(base, edit, latest);
  if (info === conflict) return conflict;
  const primaryPath = equal(edit.primaryPath, base.primaryPath)
    ? latest.primaryPath
    : edit.primaryPath;
  if (
    primaryPath !== null &&
    (typeof primaryPath !== "string" || !folders.includes(primaryPath))
  )
    return conflict;
  return { ...latest, folders, folderInfoByPath: info, primaryPath };
}

function folderInfo(base: Row, edit: Row, latest: Row): Row | typeof conflict {
  const old = base.folderInfoByPath,
    requested = edit.folderInfoByPath,
    current = latest.folderInfoByPath;
  if (
    !isFieldRecord(old) ||
    !isFieldRecord(requested) ||
    !isFieldRecord(current)
  )
    return conflict;
  return changedFields(old, requested, current);
}

function annotationMap(records: Value | undefined): Row | null {
  if (records === undefined) return {};
  if (!Array.isArray(records)) return null;
  const entries = new Map<string, Value>();
  for (const item of records) {
    if (!isFieldRecord(item) || typeof item.annotationId !== "string")
      return null;
    entries.set(item.annotationId, item);
  }
  return Object.fromEntries(entries);
}

function annotations(base: Value, edit: Value, latest: Value): Result {
  const old = annotationMap(base),
    requested = annotationMap(edit),
    current = annotationMap(latest);
  if (!old || !requested || !current) return conflict;
  const merged = changedFields(old, requested, current);
  return merged === conflict ? conflict : Object.values(merged);
}

function captures(
  base: Value | undefined,
  edit: Value | undefined,
  latest: Value | undefined,
  owner: string,
): Result {
  for (const value of [base, edit, latest]) {
    if (
      value !== undefined &&
      (!isFieldRecord(value) || value.userId !== owner)
    )
      return conflict;
  }
  const items = (value: Value | undefined): Value =>
    isFieldRecord(value) ? value.records : [];
  const records = annotations(items(base), items(edit), items(latest));
  if (!Array.isArray(records)) return conflict;
  return records.length === 0 ? undefined : { userId: owner, records };
}

/** The file chips in a document, by id. */
function fileChips(node: Value | undefined): ReadonlyMap<Value, Value> {
  if (!isFieldRecord(node)) return new Map();
  if (node.type === "fileAttachment" && isFieldRecord(node.attrs))
    return new Map([[node.attrs.id, node]]);
  return new Map(
    Array.isArray(node.content)
      ? node.content.flatMap((child: Value) => [...fileChips(child)])
      : [],
  );
}

/** As the editor writes it: the texts on both sides of a removed chip are one. */
function joinedText(nodes: readonly Value[]): Value[] {
  const joined: Value[] = [];
  for (const node of nodes) {
    const last = joined.at(-1);
    if (
      isFieldRecord(last) &&
      isFieldRecord(node) &&
      typeof last.text === "string" &&
      typeof node.text === "string" &&
      equal({ ...last, text: "" }, { ...node, text: "" })
    )
      joined[joined.length - 1] = { ...last, text: last.text + node.text };
    else joined.push(node);
  }
  return joined;
}

/** `node` with each chip of `chips` in its new state, or gone when `null`. */
function withChips(node: Value, chips: ReadonlyMap<Value, Value>): Value {
  if (!isFieldRecord(node)) return node;
  if (node.type === "fileAttachment" && isFieldRecord(node.attrs))
    return chips.has(node.attrs.id) ? (chips.get(node.attrs.id) ?? null) : node;
  if (!Array.isArray(node.content)) return node;
  const kept = joinedText(
    node.content
      .map((child: Value) => withChips(child, chips))
      .filter((child) => child !== null),
  );
  // A paragraph with nothing in it is written with no `content` or an empty one.
  const next: Fields = { ...node };
  put(next, "content", kept.length === 0 ? undefined : kept);
  return next;
}

/** An upload that ended is no typing: only its chip changes in the later text. */
function content(base: Value, edit: Value, latest: Value): Result {
  const after = fileChips(edit);
  const chips = new Map(
    [...fileChips(base)]
      .filter(([id, chip]) => !equal(chip, after.get(id)))
      .map(([id]) => [id, after.get(id) ?? null]),
  );
  return equal(withChips(base, chips), withChips(edit, chips))
    ? withChips(latest, chips)
    : conflict;
}

function combine(
  key: string,
  {
    base,
    edit,
    latest,
    owner,
  }: { base: Row; edit: Row; latest: Row; owner: string },
): Result {
  const before = base[key],
    requested = edit[key],
    current = latest[key];
  if (equal(requested, before) || equal(requested, current)) return current;
  if (equal(before, current)) return requested;
  switch (key) {
    case "content":
      // Only the website's rows say who edited them.
      return typeof edit.editedBy === "string"
        ? content(before, requested, current)
        : conflict;
    case "settings":
      return settings(before, requested, current);
    case "workspace":
      return workspace(before, requested, current);
    case "browserAnnotations":
      return annotations(before, requested, current);
    case "captures":
      return captures(before, requested, current, owner);
    default:
      return conflict;
  }
}

function sameFileChips(left: Row, right: Row): boolean {
  const before = fileChips(left.content);
  const after = fileChips(right.content);
  return (
    before.size === after.size &&
    [...before].every(([id, chip]) => equal(chip, after.get(id)))
  );
}

// Ordinary concurrent typing retains last-write semantics. Attachments and
// sidecars require their own recovery when the underlying documents differ.
export function isConcurrentTyping(base: Row, edit: Row, latest: Row): boolean {
  return (
    !equal(base.content, edit.content) &&
    [base, edit, latest].every(
      (row) =>
        equal(row.browserAnnotations, base.browserAnnotations) &&
        sameFileChips(base, row) &&
        !JSON.stringify(row.content ?? null).includes('"imageAttachment"'),
    )
  );
}

function counter(value: Value): number {
  return typeof value === "number" ? value : 0;
}

function editCounts(row: Row): Map<string, number> {
  return new Map(
    Object.entries(isFieldRecord(row.edits) ? row.edits : {}).map(
      ([tab, count]) => [tab, counter(count)],
    ),
  );
}

/**
 * The edits in the merged document. It has those of `latest` too, unless the
 * edit was not made on top of `base`: then it replaced a text it never had.
 */
function mergedEdits(base: Row, edit: Row, latest: Row): Value {
  const merged = editCounts(edit);
  const onTop = [...editCounts(base)].every(
    ([tab, count]) => (merged.get(tab) ?? 0) >= count,
  );
  if (onTop)
    for (const [tab, count] of editCounts(latest))
      merged.set(tab, Math.max(count, merged.get(tab) ?? 0));
  return Object.fromEntries(merged);
}

// Author intent comes from the editor's base, not from the generation counter.
// A null result means the two documents must remain separately recoverable.
export function rebasePhoneDraft(
  base: Row,
  edit: Row,
  latest: Row,
  owner: string,
): Row | null {
  const next: Fields = { ...latest };
  const fields = [
    "content",
    "settings",
    "workspace",
    "browserAnnotations",
    "captures",
    "accountFollowsDefault",
    "returnedSandbox",
    "placedHost",
    "keptWorkspace",
  ];
  let changed = false;
  for (const key of fields) {
    if (equal(base[key], edit[key])) continue;
    const merged = combine(key, { base, edit, latest, owner });
    if (merged === conflict) return null;
    if (!equal(latest[key], merged)) changed = true;
    put(next, key, merged);
  }
  if (changed && typeof edit.editedBy === "string") {
    put(next, "editedBy", edit.editedBy);
    put(next, "edits", mergedEdits(base, edit, latest));
  }
  // Offsets in the old document have no meaning in a different document.
  if (
    equal(next.content, edit.content) &&
    (!equal(edit.content, base.content) ||
      !equal(edit.selection, base.selection))
  )
    next.selection = edit.selection;
  if (!equal(edit.epicTitle, base.epicTitle))
    put(next, "epicTitle", edit.epicTitle);
  if (changed) {
    if (counter(edit.generation) > counter(base.generation))
      next.generation = counter(latest.generation) + 1;
    if (counter(edit.revision) > counter(base.revision))
      next.revision = counter(latest.revision) + 1;
    next.lastTouchedAt = Math.max(
      counter(latest.lastTouchedAt),
      counter(edit.lastTouchedAt),
    );
  }
  return next;
}
