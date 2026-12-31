import { makeLiteralGuard } from "@/lib/type-guard";
const TILE_KIND_CHAT = "chat";
const TILE_KIND_SPEC = "spec";
const TILE_KIND_TICKET = "ticket";
const TILE_KIND_STORY = "story";
const TILE_KIND_REVIEW = "review";
const TILE_KIND_TERMINAL = "terminal";
export const TILE_KIND_BROWSER_SESSION = "browser-session";
const TILE_KIND_WORKSPACE_FILE = "workspace-file";
export const TILE_KIND_GIT_DIFF = "git-diff";
export const TILE_KIND_SNAPSHOT_DIFF = "snapshot-diff";
// A read-only window on one shell's log timeline. Renderer-local like
// `terminal`: the tile points at a shell the host owns, it does not carry one.
export const TILE_KIND_MANAGED_COMMAND_OUTPUT = "managed-command-output";
/**
 * The per-epic communication graph. Epic-scoped rather than host-scoped: the
 * tile itself fans in one `epic.communicationGraph.subscribe` per host the
 * epic's agents live on, so it carries no host binding (see
 * `CommGraphTileRef`).
 */
export const TILE_KIND_COMM_GRAPH = "comm-graph";
/**
 * A task's Bots list with each row's workers behind it. Epic-scoped like
 * `comm-graph`: it reads the open task's chats, so it carries no host binding.
 */
export const TILE_KIND_BOTS_DEPTH = "bots-depth";
export const TILE_KIND_DASHBOARD = "dashboard";
/** Epic-scoped recovery surface for retained artifact deletions. */
export const TILE_KIND_DELETED_ARTIFACTS = "deleted-artifacts";
/**
 * A chat this device can only READ: its owning host is out of reach, so the
 * tile renders the last copy that host published to the cloud.
 *
 * A kind of its own rather than a flag on the chat tile, because the ref names
 * WHICH THING is open - a published copy or a live session - and those are two
 * different things that can carry the SAME chat id. A fork leaves exactly that
 * geometry behind: two lineages under one id, one live here and one owned by
 * another machine. Keeping the kinds distinct also survives the owning host
 * coming back, where the same row becomes openable live and both must be
 * addressable at once.
 */
export const TILE_KIND_PUBLISHED_CHAT = "published-chat";
/**
 * The messages two chats of a task, bots or threads, sent each other, read
 * from the task's communication log. Read-only, and opens no chat session.
 * Epic-scoped like `comm-graph`, so it carries no host binding.
 */
export const TILE_KIND_AGENT_CONVERSATION = "agent-conversation";
export const TILE_KIND_OUTSIDE_ACTIVITY = "outside-activity";
/**
 * A task's first chat before the computer it will run on is known: its first
 * message waits, and the tile draws it from this window's record of it
 * (`opening-send-store`). `id` is the chat's, and the chat's own tile replaces
 * it. Never saved: another window or a reload has no such record.
 */
export const TILE_KIND_CHAT_OPENING = "chat-opening";
export const TILE_KIND_PR_DETAIL = "pr-detail";
export const TILE_KIND_PR_DIFF = "pr-diff";
/**
 * One simulator (an iOS Simulator or an Android Emulator) on one host, viewed
 * live over `simulator.stream`. Renderer-local like `browser-session`: the
 * tile points at a simulator the host supervises, it does not carry one.
 */
export const TILE_KIND_SIMULATOR = "simulator";
// A "blank" tab: a real strip tab whose body renders the inline opener until
// content is picked (which replaces it in place).
export const TILE_KIND_BLANK = "blank";

export type TileKindId =
  | "chat-draft"
  | typeof TILE_KIND_CHAT
  | typeof TILE_KIND_SPEC
  | typeof TILE_KIND_TICKET
  | typeof TILE_KIND_STORY
  | "html"
  | "canvas"
  | "file"
  | typeof TILE_KIND_REVIEW
  | typeof TILE_KIND_TERMINAL
  | typeof TILE_KIND_BROWSER_SESSION
  | typeof TILE_KIND_WORKSPACE_FILE
  | typeof TILE_KIND_GIT_DIFF
  | typeof TILE_KIND_SNAPSHOT_DIFF
  | typeof TILE_KIND_MANAGED_COMMAND_OUTPUT
  | typeof TILE_KIND_COMM_GRAPH
  | typeof TILE_KIND_BOTS_DEPTH
  | typeof TILE_KIND_DASHBOARD
  | typeof TILE_KIND_DELETED_ARTIFACTS
  | typeof TILE_KIND_PUBLISHED_CHAT
  | typeof TILE_KIND_AGENT_CONVERSATION
  | typeof TILE_KIND_OUTSIDE_ACTIVITY
  | typeof TILE_KIND_CHAT_OPENING
  | typeof TILE_KIND_PR_DETAIL
  | typeof TILE_KIND_PR_DIFF
  | typeof TILE_KIND_SIMULATOR
  | typeof TILE_KIND_BLANK;

export const isTileKind = makeLiteralGuard<TileKindId>({
  "chat-draft": true,
  [TILE_KIND_CHAT]: true,
  [TILE_KIND_SPEC]: true,
  [TILE_KIND_TICKET]: true,
  [TILE_KIND_STORY]: true,
  [TILE_KIND_REVIEW]: true,
  html: true,
  canvas: true,
  file: true,
  [TILE_KIND_TERMINAL]: true,
  [TILE_KIND_BROWSER_SESSION]: true,
  [TILE_KIND_WORKSPACE_FILE]: true,
  [TILE_KIND_GIT_DIFF]: true,
  [TILE_KIND_SNAPSHOT_DIFF]: true,
  [TILE_KIND_MANAGED_COMMAND_OUTPUT]: true,
  [TILE_KIND_COMM_GRAPH]: true,
  [TILE_KIND_BOTS_DEPTH]: true,
  [TILE_KIND_DASHBOARD]: true,
  [TILE_KIND_DELETED_ARTIFACTS]: true,
  [TILE_KIND_PUBLISHED_CHAT]: true,
  [TILE_KIND_AGENT_CONVERSATION]: true,
  [TILE_KIND_OUTSIDE_ACTIVITY]: true,
  [TILE_KIND_CHAT_OPENING]: true,
  [TILE_KIND_PR_DETAIL]: true,
  [TILE_KIND_PR_DIFF]: true,
  [TILE_KIND_SIMULATOR]: true,
  [TILE_KIND_BLANK]: true,
});
