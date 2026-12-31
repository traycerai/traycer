import type { TurnSelection } from "./turn-records";
import {
  chatViewPersistenceIdentity,
  type ChatTabPersistenceIdentity,
} from "./chat-tab-persistence-key";
import type { HeldRowStart, TranscriptListRow } from "./transcript-list-rows";
import type { TranscriptWindow } from "./transcript-window";

interface Seat {
  readonly id: string;
  readonly ordinal: number;
}
// Link a captured row only to its own immutable selection. A reference to
// the whole publication would pin every offscreen group across a reindex.
interface SelectionPin {
  readonly turnId: string;
  readonly selection: WeakRef<TurnSelection>;
}

const turnOwners = new WeakMap<
  NonNullable<TranscriptWindow["turnLayout"]>["rows"],
  ReadonlyMap<string, string>
>();

export function publishedRowOwners(
  rows: NonNullable<TranscriptWindow["turnLayout"]>["rows"],
) {
  let owners = turnOwners.get(rows);
  if (!owners) {
    owners = new Map(rows.map((row) => [row.rowId, row.turnId]));
    turnOwners.set(rows, owners);
  }
  return owners;
}

function savedSelections(
  window: TranscriptWindow | undefined,
  ids: ReadonlySet<string>,
) {
  if (!window?.turns || !window.turnLayout) return undefined;
  const { rows } = window.turnLayout;
  const owners = publishedRowOwners(rows);
  const result = new Map<string, SelectionPin>();
  for (const id of ids) {
    const turnId = owners.get(id);
    if (!turnId) continue;
    const selection = window.turns.published.get(turnId);
    if (selection)
      result.set(id, { turnId, selection: new WeakRef(selection) });
  }
  return result;
}

export interface DrawnScreen {
  readonly selections?: ReadonlyMap<string, SelectionPin>;

  readonly token: object;
  readonly hasActivity: boolean;
  readonly identity: ChatTabPersistenceIdentity;
  readonly seats: readonly Seat[];
  readonly atEnd: boolean;
  readonly ids: ReadonlySet<string>;
  // Exclude disjoint pins when locating new messages within this screen.
  readonly runIds: ReadonlySet<string>;
  readonly retiredIds: ReadonlySet<string>;
  readonly epoch: number;
  readonly stream: object | undefined;
  readonly rows: readonly Extract<TranscriptListRow, { kind: "hydrated" }>[];
  readonly anchor: string;
  readonly anchorOrdinal: number;
  readonly visibleIds: ReadonlySet<string>;
  readonly atStart: boolean;
  readonly visibleCount: number;
  readonly tailId: string | undefined;
  readonly tailTime: number;
  readonly rowCount: number;
  readonly foldEnd: number;
}

// Each new session gets its own scope, even for a previously opened chat.
// Reference only the rendered parts in the viewport and a small margin.
// They share their models with the list. The ledger charges their records
// and protects them by id until the next picture takes their place.
const screens = new WeakMap<object, Map<string, DrawnScreen>>();
interface ScreenOwner {
  readonly scope: WeakRef<object>;
  readonly identity: ChatTabPersistenceIdentity;
  shownIn?: WeakRef<object>;
}
const owners = new Map<string, ScreenOwner>();

function ownerFor(
  scope: object,
  identity: ChatTabPersistenceIdentity,
): ScreenOwner {
  const key = identity.tileInstanceId;
  const current = owners.get(key);
  if (current?.scope.deref() === scope && sameChat(current.identity, identity))
    return current;
  forgetDrawnScreens([key]);
  const next = { scope: new WeakRef(scope), identity };
  owners.set(key, next);
  return next;
}

function sameChat(
  a: ChatTabPersistenceIdentity,
  b: ChatTabPersistenceIdentity,
): boolean {
  return (
    a.hostId === b.hostId && a.chatId === b.chatId && a.epicId === b.epicId
  );
}

// A measured screen may still be behind the opening cover. Only the visible
// tile records a presentation. A whole transcript (including a published
// copy) lends its actual message array as the scope, without pinning it.
export function noteShownTranscript(
  scope: object,
  identity: ChatTabPersistenceIdentity,
  session: object,
): void {
  const owner = ownerFor(scope, identity);
  if (owner.shownIn?.deref() !== session) owner.shownIn = new WeakRef(session);
}

export function wasTranscriptShown(
  scope: object,
  identity: ChatTabPersistenceIdentity,
  session: object,
): boolean {
  const owner = owners.get(identity.tileInstanceId);
  return (
    owner?.scope.deref() === scope &&
    owner.shownIn?.deref() === session &&
    sameChat(owner.identity, identity)
  );
}

// A warm tab can lend its last screen to a remount. When the memory
// accountant asks for space only readers still on screen can pin it.
const readers = new WeakMap<object, Map<string, number>>();

export function showDrawnScreen(owner: object, key: string): () => void {
  const active = readers.get(owner) ?? new Map<string, number>();
  active.set(key, (active.get(key) ?? 0) + 1);
  readers.set(owner, active);
  return () => {
    const remaining = (active.get(key) ?? 1) - 1;
    if (remaining > 0) active.set(key, remaining);
    else active.delete(key);
  };
}

export function releaseHiddenScreens(owner: object | undefined): void {
  if (!owner) return;
  const saved = screens.get(owner);
  if (!saved) return;
  const active = readers.get(owner);
  for (const key of saved.keys()) {
    if (!active?.has(key)) forgetDrawnScreens([key]);
  }
}

// A loaded reply can receive a jump before the final chunk. Don't put
// the old view back over it. Keep the tile's ownership and remount history.
export function releaseScreenForJump(
  owner: object,
  identity: ChatTabPersistenceIdentity,
  window: TranscriptWindow | null,
  rowKey: string,
): void {
  if (!window || window.skeletonComplete || window.invalidated) return;
  const screen = screenFor(owner, identity);
  if (screen && !screen.rows.some((row) => row.key === rowKey))
    screens.get(owner)?.delete(identity.tileInstanceId);
}

export function forgetDrawnScreens(keys: readonly string[]): void {
  for (const key of keys) {
    const owner = owners.get(key)?.scope.deref();
    if (owner) screens.get(owner)?.delete(key);
    owners.delete(key);
  }
}

export function screenFor(
  owner: object,
  identity: ChatTabPersistenceIdentity,
): DrawnScreen | undefined {
  const screen = screens.get(owner)?.get(identity.tileInstanceId);
  return screen && sameChat(screen.identity, identity) ? screen : undefined;
}

/** Each tile may finish a replacement and capture a new picture independently. */
export function activityPictures(
  scope: object | undefined,
): ReadonlySet<object> | null {
  const active = scope && screens.get(scope);
  if (!active) return null;
  let tokens: Set<object> | null = null;
  for (const screen of active.values()) {
    if (screen.hasActivity) (tokens ??= new Set()).add(screen.token);
  }
  return tokens;
}

export function releaseActivityPicture(
  scope: object | undefined,
  token: object,
): boolean {
  const active = scope && screens.get(scope);
  if (!active) return false;
  for (const [key, screen] of active) {
    if (screen.token === token) return active.delete(key);
  }
  return false;
}

// Keep the tile's ownership and shown history across a failed replacement.
export function releaseFailedActivity(scope: object | undefined): boolean {
  const tokens = activityPictures(scope);
  if (!tokens) return false;
  for (const token of tokens) releaseActivityPicture(scope, token);
  return true;
}

export function displayedIds(
  window: TranscriptWindow,
): ReadonlySet<string> | null {
  const active = window.screenScope && screens.get(window.screenScope);
  if (!active?.size) return null;
  if (active.size === 1) return active.values().next().value?.ids ?? null;
  const ids = new Set<string>();
  for (const screen of active.values())
    for (const id of screen.ids) ids.add(id);
  return ids;
}

interface Capture {
  window?: TranscriptWindow;
  rowStart?: ((key: string) => HeldRowStart) | null;
  pinned?: readonly string[];
  stream?: object | undefined;
  owner: object;
  identity: ChatTabPersistenceIdentity;
  rows: readonly TranscriptListRow[];
  first: number;
  last: number;
  epoch: number;
  atEnd: boolean;
  rowCount?: number;
  tail?: { id: string; createdAt: number } | undefined;
  foldEnd?: number;
}

function captureBounds({ rows, first, last }: Capture) {
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 0 ||
    last < first ||
    last >= rows.length
  )
    return;
  let begin = first;
  let end = last;
  // Keep a little scroll room, but no placeholder can enter the picture.
  while (begin > 0 && begin > first - 3 && rows[begin - 1].kind === "hydrated")
    begin--;
  while (
    end + 1 < rows.length &&
    end < last + 3 &&
    rows[end + 1].kind === "hydrated"
  )
    end++;
  return { begin, end };
}

function captureRows({ rows, pinned }: Capture, begin: number, end: number) {
  const picture: Extract<TranscriptListRow, { kind: "hydrated" }>[] = [];
  const seats: Seat[] = [];
  // Keep fullscreen content and anchored drafts mounted without retaining
  // all intervening rows. Pins are rare and can belong to another tile.
  const pins = pinned?.length ? new Set(pinned) : null;
  for (let i = pins ? 0 : begin; i <= (pins ? rows.length - 1 : end); i++) {
    const row = rows[i];
    if ((i < begin || i > end) && !pins?.has(row.key)) continue;
    if (row.kind === "placeholder") return;
    if (row.kind !== "hydrated") continue;
    picture.push({ ...row, ordinal: null });
    if (row.ordinal !== null && row.model.id !== seats.at(-1)?.id)
      seats.push({ id: row.model.id, ordinal: row.ordinal });
  }
  if (!picture.length) return;
  return { picture, seats };
}

export function rememberDrawnScreen(input: Capture): void {
  const bounds = captureBounds(input);
  if (!bounds) return;
  const { begin, end } = bounds;
  const { owner, identity, rows, first, last, epoch, atEnd, tail } = input;
  const captured = captureRows(input, begin, end);
  if (!captured) return;
  const { picture, seats } = captured;
  // Cutting off earlier messages does not start a new day or a new run.
  // Save only this edge, never the marks for the entire conversation.
  if (input.rowStart) {
    const first = picture[0];
    picture[0] = { ...first, heldStart: input.rowStart(first.key) };
  }
  const ids = new Set(picture.map((row) => row.model.id));
  const tailModel = tail ?? picture.at(-1)?.model;
  const key = identity.tileInstanceId;
  ownerFor(owner, identity);
  const map = screens.get(owner) ?? new Map<string, DrawnScreen>();
  map.set(key, {
    selections: savedSelections(input.window, ids),
    token: {},
    hasActivity: picture.some((row) => row.activity),
    identity,
    stream: input.stream,
    rows: picture,
    runIds: input.pinned?.length
      ? new Set(
          rows
            .slice(begin, end + 1)
            .flatMap((row) => (row.kind === "hydrated" ? [row.model.id] : [])),
        )
      : ids,
    retiredIds: new Set(),
    anchor: rows[first].key,
    anchorOrdinal: rows[first].ordinal ?? 0,
    visibleIds: new Set(
      rows
        .slice(first, last + 1)
        .flatMap((row) => (row.kind === "hydrated" ? [row.model.id] : [])),
    ),
    atStart: rows[begin].ordinal === 0,
    visibleCount: last - first + 1,
    tailId: tailModel?.id,
    tailTime: tailModel?.createdAt ?? 0,
    rowCount: input.rowCount ?? rows.length,
    foldEnd: input.foldEnd ?? 0,
    seats,
    atEnd,
    epoch,
    ids,
  });
  screens.set(owner, map);
}

// Forget both presentations on access loss or deletion. The two views use
// different persistence identities, including on a single-index host.
export function forgetChatScreens(epicId: string, chatId: string | null) {
  for (const [key, ref] of owners) {
    const id = ref.scope.deref() && ref.identity;
    if (
      !id ||
      (id.epicId === epicId &&
        (chatId === null ||
          id.chatId === chatId ||
          id.chatId ===
            chatViewPersistenceIdentity(
              { epicId, chatId, tileInstanceId: key },
              true,
            ).chatId))
    )
      forgetDrawnScreens([key]);
  }
}

/**
 * Apply confirmed removals to the fallback too, before another reset can
 * arrive. An unreceived prefix proves nothing about the rows after it.
 */
export function retireDrawnRows(
  scope: object | undefined,
  removed: (id: string) => boolean,
): void {
  const active = scope && screens.get(scope);
  if (!active) return;
  for (const [key, screen] of active) {
    // Only publication can retire a tagged picture. Index completion
    // can precede the body, including on a rekey or deletion.
    if (screen.selections) continue;
    const lost = new Set(
      screen.seats.filter((seat) => removed(seat.id)).map((seat) => seat.id),
    );
    if (!lost.size) continue;
    const rows = screen.rows.filter((row) => !lost.has(row.model.id));
    if (!rows.length) {
      forgetDrawnScreens([key]);
      continue;
    }
    const seats = screen.seats.filter((seat) => !lost.has(seat.id));
    active.set(key, {
      ...screen,
      runIds: new Set([...screen.runIds].filter((id) => !lost.has(id))),
      retiredIds: new Set([...screen.retiredIds, ...lost]),
      visibleIds: new Set([...screen.visibleIds].filter((id) => !lost.has(id))),
      rows,
      seats,
      ids: new Set(rows.map((row) => row.model.id)),
    });
  }
}
