import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  FactoryDashboardRequestAbout,
  FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { useState } from "react";
import { appendBlocksToChatDraft } from "@/components/chat/quote/append-quote-to-draft";
import {
  copiedTab,
  pickedChart,
  replacedRequest,
  type DashboardFormAbout,
} from "@/components/factory-dashboard/dashboard-selection";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import {
  dashboardNoteBlocks,
  dashboardRequestBlocks,
} from "@/lib/factory-dashboard/dashboard-request-draft";
import { requestLabel } from "@/lib/factory-dashboard/dashboard-request-state";
import type { Chat } from "../../../../client";
import { toast } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { createBot } from "../../../task/create";
import { failureText } from "../../../task/writes";
import { useTaskScope } from "../scope";
import type { ChangeSurface } from "./surface";
import { CREATE_KEY } from "./writes";

/**
 * Puts what is asked into the draft of the chosen chat and shows that chat,
 * where the person sends it. A computer that keeps requests makes one first,
 * and the draft carries it. `null` starts a new bot with it.
 */
export function useContinueInChat(surface: ChangeSurface): {
  readonly pending: boolean;
  readonly start: (agentId: string | null) => Promise<void>;
} {
  const { computer, task } = useTaskScope();
  const navigator = useNavigator();
  const [creating, setCreating] = useState(false);
  const { dashboard, open, form, writes, asksBy, windowDays } = surface;
  const pending = creating || writes.holder === CREATE_KEY;

  /** The new bot, or `null` when there is none, which a toast has said. */
  const newBot = async (): Promise<Chat | null> => {
    setCreating(true);
    try {
      return await createBot(computer, task, null);
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn’t create the bot. Try again."),
      });
      return null;
    } finally {
      setCreating(false);
    }
  };

  const handOver = (
    to: Chat | string,
    blocks: readonly JsonContent[],
  ): void => {
    const chatId = typeof to === "string" ? to : to.id;
    appendBlocksToChatDraft({ epicId: task.id, chatId }, blocks);
    form.finish();
    if (typeof to === "string") navigator.openChatId(task, to, null);
    else navigator.openChat(task, to, null);
  };

  const start = async (agentId: string | null): Promise<void> => {
    const { start: asked, life } = form;
    if (asked === null || pending) return;
    const note = form.note.current.trim();
    const mine = life.current;
    if (asksBy === "draft") {
      const chart = pickedChart(asked.about, open.tab.tabId);
      const blocks = dashboardNoteBlocks({ chart, windowDays, note });
      const to = agentId ?? (await newBot());
      if (to !== null && life.current === mine) handOver(to, blocks);
      return;
    }
    const about = requestAbout(asked.about, open, dashboard.tabs);
    const request = await writes.create({ about, note, agentId });
    if (request === null) return;
    const to = life.current === mine ? (agentId ?? (await newBot())) : null;
    // The form was closed meanwhile, or there is no bot to ask.
    if (to === null || life.current !== mine) {
      await writes.answer("cancel", request.requestId);
      return;
    }
    handOver(
      to,
      dashboardRequestBlocks({
        epicId: task.id,
        request,
        label: requestLabel(about, dashboard.tabs),
      }),
    );
    const replaced = replacedRequest(asked, open);
    if (replaced !== null)
      await writes.answer(replaced.action, replaced.requestId);
  };
  return { pending, start };
}

function requestAbout(
  about: DashboardFormAbout,
  open: DashboardRowTab,
  tabs: readonly FactoryDashboardTab[],
): FactoryDashboardRequestAbout {
  if (about.kind === "newTab")
    return {
      kind: "newTab",
      copyOf: copiedTab(tabs, about.copyOf)?.tabId ?? null,
    };
  if (!open.saved) return { kind: "newTab", copyOf: null };
  const { tabId } = open.tab;
  const chart = pickedChart(about, tabId);
  return chart === null
    ? { kind: "tab", tabId }
    : { kind: "widget", tabId: chart.tabId, widgetId: chart.widgetId };
}
