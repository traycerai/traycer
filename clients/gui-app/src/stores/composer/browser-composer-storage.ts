import {
  applyPreferenceFieldEdits,
  isFieldRecord,
  preferenceFieldEdits,
  type PreferenceFieldEdit,
  type PreferenceFieldRecord,
} from "@traycer-clients/shared/preference-field-edits";
import {
  chatDraftRestoreClaimSchema,
  type ChatDraftRestoreClaim,
} from "@traycer-clients/shared/landing-send-operations";
import { preferenceBaseline } from "@/lib/persist/preference-storage";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { initialBrowserComposer } from "./composer-draft-legacy-migration";

// Outside the prefix an older tab sweeps on Clear. Only this writer can
// replace the initialized record, including when it becomes empty.
const KEY = "traycer-composer:v1";
interface BrowserComposer {
  state: PreferenceFieldRecord;
  readonly claims: ChatDraftRestoreClaim[];
  readonly generation: string;
}

function decode(raw: string): BrowserComposer {
  const value: unknown = JSON.parse(raw);
  if (
    !isFieldRecord(value) ||
    value.version !== CURRENT_PERSIST_VERSION ||
    !isFieldRecord(value.state) ||
    !isFieldRecord(value.state.drafts) ||
    (Object.hasOwn(value.state, "pendingSubmittedDraftDeletes") &&
      !isFieldRecord(value.state.pendingSubmittedDraftDeletes))
  ) {
    throw new Error("Unreadable composer record");
  }
  return {
    state: { pendingSubmittedDraftDeletes: {}, ...value.state },
    claims: chatDraftRestoreClaimSchema.array().parse(value.claims ?? []),
    generation: typeof value.generation === "string" ? value.generation : "",
  };
}

function save(record: BrowserComposer): string {
  const raw = JSON.stringify({ ...record, version: CURRENT_PERSIST_VERSION });
  localStorage.setItem(KEY, raw);
  return raw;
}

export async function clearBrowserComposer(): Promise<void> {
  await navigator.locks.request(KEY, () => {
    save({
      state: { drafts: {}, pendingSubmittedDraftDeletes: {} },
      claims: [],
      generation: crypto.randomUUID(),
    });
  });
}

// The bytes this tab actually read or wrote. Hydration normalizes old rows
// and resets local counters, so the in-memory projection isn't a CAS token.
let observed: BrowserComposer | null = null;
// Only the latest save for each row can make that editor current again.
const unsaved = new Map<string, symbol>();
const unsavedDeletes = new Map<string, symbol>();

export function browserDeletePending(id: string): boolean {
  return unsavedDeletes.has(id);
}

// The mirror waits for the write it just made or is about to collect.
export let browserComposerSave: Promise<boolean> | undefined;

function entry(state: PreferenceFieldRecord, edit: PreferenceFieldEdit) {
  const [field, key] = edit.path;
  const rows = state[field];
  return isFieldRecord(rows) ? rows[key] : undefined;
}

export function browserComposerLocked(
  run: (live: BrowserComposer, seen: BrowserComposer) => void,
): Promise<void> {
  const requested = observed;
  return navigator.locks.request(KEY, () => {
    const seen = requested ?? observed;
    const raw = localStorage.getItem(KEY);
    if (raw === null || seen === null || seen !== observed) return;
    const live = decode(raw);
    if (live.generation === seen.generation) run(live, seen);
  });
}

export function commitBrowserComposer(
  live: BrowserComposer,
  seen: BrowserComposer,
  edits: readonly PreferenceFieldEdit[],
): void {
  save({ ...live, state: applyPreferenceFieldEdits(live.state, edits) });
  seen.state = applyPreferenceFieldEdits(seen.state, edits);
}

export function browserComposerPending(key: string): boolean {
  return unsaved.has(key);
}

export function storedBrowserComposerState(): PreferenceFieldRecord | null {
  const raw = localStorage.getItem(KEY);
  return raw === null ? null : decode(raw).state;
}

export const browserComposerStorage = {
  getItem(): string | null | Promise<string | null> {
    const read = (raw: string) => {
      const next = decode(raw);
      if (observed && observed.generation !== next.generation) {
        unsaved.clear();
        unsavedDeletes.clear();
      }
      // An import can finish while an editor is already typing. A re-read
      // likewise cannot authorize a stale editor to replace a sibling edit.
      if (unsaved.size) {
        const previous = observed?.state.drafts;
        const drafts = isFieldRecord(next.state.drafts)
          ? { ...next.state.drafts }
          : {};
        for (const key of unsaved.keys()) {
          if (isFieldRecord(previous) && Object.hasOwn(previous, key))
            drafts[key] = previous[key];
          else delete drafts[key];
        }
        next.state = { ...next.state, drafts };
      }
      if (observed && observed.generation === next.generation)
        observed.state = next.state;
      else observed = next;
      return raw;
    };
    const raw = localStorage.getItem(KEY);
    if (raw !== null) return read(raw);
    const browser: { readonly locks?: LockManager } = navigator;
    if (!browser.locks) return null;
    return navigator.locks.request(KEY, () => {
      const existing = localStorage.getItem(KEY);
      if (existing !== null) return read(existing);
      const previous = initialBrowserComposer(localStorage);
      const state =
        previous === null
          ? { drafts: {}, pendingSubmittedDraftDeletes: {} }
          : decode(previous).state;
      return read(save({ state, claims: [], generation: crypto.randomUUID() }));
    });
  },
  setItem(name: string, raw: string): void {
    const before = preferenceBaseline(name);
    if (before === null) return;
    const edits = preferenceFieldEdits(
      before,
      decode(raw).state,
      (path) => path.length < 2,
    );
    if (edits.length === 0) return;
    const changed = edits.map(({ path: [field, key] }) => ({
      pending: field === "drafts" ? unsaved : unsavedDeletes,
      key,
    }));
    const token = Symbol();
    for (const { pending, key } of changed) pending.set(key, token);
    const browser: { readonly locks?: LockManager } = navigator;
    if (!browser.locks) {
      browserComposerSave = Promise.resolve(false);
      return;
    }
    let saved = false;
    browserComposerSave = browserComposerLocked((live, seen) => {
      if (
        edits.some(
          (edit) =>
            JSON.stringify(entry(live.state, edit)) !==
            JSON.stringify(entry(seen.state, edit)),
        )
      )
        return;
      commitBrowserComposer(live, seen, edits);
      saved = true;
      for (const { pending, key } of changed)
        if (pending.get(key) === token) pending.delete(key);
    }).then(
      () => saved,
      () => false,
    );
  },
  removeItem: clearBrowserComposer,
};
