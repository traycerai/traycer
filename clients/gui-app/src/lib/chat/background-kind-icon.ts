import {
  AlarmClock,
  Bot,
  CalendarClock,
  Hourglass,
  Monitor,
  Plug,
  TerminalSquare,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";

/**
 * One glyph per background-item kind, for every surface that lists background
 * work.
 *
 * `Record<BackgroundItem["kind"], LucideIcon>` rather than a switch, so a kind
 * added to the protocol fails to compile here instead of falling through to a
 * default glyph at runtime.
 */
export const BACKGROUND_KIND_ICONS: Readonly<
  Record<BackgroundItem["kind"], LucideIcon>
> = {
  subagent: Bot,
  command: TerminalSquare,
  monitor: Monitor,
  wakeup: AlarmClock,
  workflow: Workflow,
  mcp: Plug,
  // A paused chat waiting out a provider limit: the one kind whose row is a
  // countdown rather than a task, so the glyph is time rather than an actor.
  "fallback-wait": Hourglass,
  // A scheduled Claude job is a calendar event, not a running task.
  cron: CalendarClock,
};
