import type { HostNotificationsCloudFeedRowV17 } from "@traycer/protocol/host/notifications/contracts";
import { vi } from "vitest";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import type { SideStripHandlers } from "../side-strip-item-input";
import {
  groupEntriesBySection,
  type StripSection,
  type StripSectionGroup,
} from "../strip-sections";

export const HANDLERS: SideStripHandlers = {
  onClose: vi.fn(),
  onCloseOtherTabs: vi.fn(),
  canCloseOtherTabs: false,
  onDuplicateTab: vi.fn(),
  onOpenInNewWindow: vi.fn(),
  canOpenInNewWindow: false,
  onSplitCommand: vi.fn(),
  taskPinnedStates: new Map(),
  pendingSetPinnedEpicIds: new Set(),
  onTaskPinMenuOpen: vi.fn(),
  onSetTaskPinned: vi.fn(),
};

export function sectionsOf(
  rows: ReadonlyArray<readonly [string, StripSection]>,
): ReadonlyArray<StripSectionGroup> {
  return groupEntriesBySection(
    rows.map(([itemId, section], stripIndex) => ({
      kind: "tabs",
      itemId,
      stripIndex,
      section,
      members: [],
    })),
  );
}

export function epicTab(epicId: string): HeaderTab {
  return {
    kind: "epic",
    id: `tab-${epicId}`,
    epicId,
    hostId: null,
    route: `/epics/${epicId}`,
    name: epicId,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

export function refOf(tab: HeaderTab): TabRef {
  return { kind: tab.kind, id: tab.id };
}

export function tabItem(tab: HeaderTab): StripItem {
  const ref = refOf(tab);
  return { kind: "tab", id: tabItemId(ref), ref };
}

export function cloudRow(input: {
  readonly entryId: string;
  readonly at: number;
  readonly epicId: string;
  readonly entry:
    | {
        readonly kind: "approval.requested" | "interview.requested";
        readonly agentTitle: string;
        /** The bot the asking chat is a worker of, as its row states it. */
        readonly workerBot?: {
          readonly chatId: string;
          readonly title: string;
        };
      }
    | { readonly kind: "agent.stopped"; readonly failed: boolean };
}): HostNotificationsCloudFeedRowV17 {
  const { entryId, at, epicId, entry } = input;
  const chatId = `chat-${entryId}`;
  const base = {
    id: entryId,
    updatedAt: at,
    readAt: null,
    sourceRef: entryId,
    epicId,
    chatId,
  };
  const presentation = { epicTitle: epicId, chatTitle: null };
  if (entry.kind === "agent.stopped") {
    return {
      entryId,
      originHostId: "host-a",
      coalesceKey: `agent.stopped:${chatId}`,
      entry: {
        ...base,
        kind: "agent.stopped",
        severity: entry.failed ? "failure" : "done",
        outcome: entry.failed ? "errored" : "completed",
        payload: {
          kind: "chat",
          epicId,
          chatId,
          agentName: `Agent ${entryId}`,
          taskTitle: epicId,
          outcome: entry.failed ? "errored" : "completed",
        },
      },
      presentation,
    };
  }
  const sender =
    entry.workerBot === undefined
      ? {}
      : {
          sender: {
            chatKind: "agent" as const,
            bot: { ...entry.workerBot, appearance: null },
          },
        };
  return {
    entryId,
    originHostId: "host-a",
    coalesceKey: `${entry.kind}:${chatId}`,
    entry: {
      ...base,
      kind: entry.kind,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload:
        entry.kind === "approval.requested"
          ? {
              kind: "approval",
              epicId,
              chatId,
              chatTitle: entry.agentTitle,
              taskTitle: epicId,
              approvalId: entryId,
              ...sender,
            }
          : {
              kind: "interview",
              epicId,
              chatId,
              chatTitle: entry.agentTitle,
              taskTitle: epicId,
              interviewBlockId: "block-1",
              ...sender,
            },
    },
    presentation: { epicTitle: epicId, chatTitle: entry.agentTitle },
  };
}

export function draftTab(name: string): HeaderTab {
  return {
    kind: "draft",
    id: "draft-1",
    route: "/",
    name,
    icon: null,
    canDuplicate: false,
    canOpenInNewWindow: false,
  };
}
