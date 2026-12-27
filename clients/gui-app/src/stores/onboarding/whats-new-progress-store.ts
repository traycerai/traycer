import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  chatAppearanceSchema,
  type ChatAppearance,
} from "@traycer/protocol/host/epic/chat-appearance";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/** The bot somebody made on the tour's last screen. */
export interface WhatsNewBot {
  readonly name: string;
  readonly look: ChatAppearance;
}

/** A task that starts with the tour's bot, until its chat is dressed as it. */
export interface WhatsNewBotTask extends WhatsNewBot {
  /** Who started the task: a shared one can be open for others too. */
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

export type WhatsNewStop = 0 | 1 | 2 | 3 | 4 | 5 | "end";

/**
 * How far one person got on this device. Another account on the device starts
 * from nothing (`readFor`).
 */
export interface WhatsNewProgress {
  readonly userId: string | null;
  /** Null until the account's servers have said which opening fits. */
  readonly opening: "from-v1" | "new" | null;
  /** The screen to come back to; null for the start. */
  readonly stop: WhatsNewStop | null;
  readonly finished: boolean;
  readonly bot: WhatsNewBot;
  /** The person took the bot along, so their next task starts with it. */
  readonly botWaits: boolean;
  /** The start page shows the way back to the tour, and the waiting bot. */
  readonly onStartPage: boolean;
}

interface WhatsNewProgressState {
  readonly progress: WhatsNewProgress;
  /** Not persisted: it lives from the task's create to its first screen. */
  readonly botTask: WhatsNewBotTask | null;
}

export const DEFAULT_BOT_NAME = "Pixel";

const FRESH: WhatsNewProgress = {
  userId: null,
  opening: null,
  stop: null,
  finished: false,
  bot: {
    name: DEFAULT_BOT_NAME,
    look: {
      mark: { kind: "mascot", shape: "ghost" },
      color: "#a78bf0",
      eyewear: "none",
      accessory: "antenna",
    },
  },
  botWaits: false,
  onStartPage: false,
};

const persistedProgressSchema = z.object({
  progress: z.object({
    userId: z.string().nullable(),
    opening: z.enum(["from-v1", "new"]).nullable(),
    stop: z
      .union([
        z.literal(0),
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal("end"),
      ])
      .nullable(),
    finished: z.boolean(),
    bot: z.object({ name: z.string().min(1), look: chatAppearanceSchema }),
    botWaits: z.boolean(),
    onStartPage: z.boolean(),
  }),
});

const PERSIST_KEY = persistKey(STORE_KEYS.whatsNewProgress);

export const useWhatsNewProgressStore = create<WhatsNewProgressState>()(
  persist((): WhatsNewProgressState => ({ progress: FRESH, botTask: null }), {
    ...basePersistOptions(PERSIST_KEY),
    storage: createJSONStorage(() => localStorage),
    partialize: (state) => ({ progress: state.progress }),
    merge: (persisted, current) => {
      const read = persistedProgressSchema.safeParse(persisted);
      return read.success
        ? { ...current, progress: read.data.progress }
        : current;
    },
  }),
);

/** Another window's tour moved on. */
installCrossWindowRehydrate(useWhatsNewProgressStore, PERSIST_KEY);

/** `userId`'s own progress: somebody else's reads as nothing done. */
export function whatsNewProgressFor(
  progress: WhatsNewProgress,
  userId: string | null,
): WhatsNewProgress {
  return progress.userId === userId ? progress : { ...FRESH, userId };
}

function change(
  userId: string | null,
  to: (progress: WhatsNewProgress) => Partial<WhatsNewProgress>,
): void {
  useWhatsNewProgressStore.setState((state) => {
    const own = whatsNewProgressFor(state.progress, userId);
    return { progress: { ...own, ...to(own) } };
  });
}

export function recordWhatsNewOpening(
  userId: string,
  opening: "from-v1" | "new",
): void {
  change(userId, () => ({ opening }));
}

export function visitWhatsNewStop(
  userId: string | null,
  stop: WhatsNewStop,
): void {
  change(userId, ({ finished }) => ({
    stop,
    finished: finished || stop === "end",
  }));
}

export function changeWhatsNewBot(
  userId: string | null,
  bot: WhatsNewBot,
): void {
  change(userId, () => ({ bot }));
}

/** The person took the bot along: it waits for their next task. */
export function takeWhatsNewBot(userId: string | null): void {
  change(userId, () => ({ botWaits: true }));
}

/** The tour was left: the start page keeps the way back. */
export function leaveWhatsNew(userId: string | null): void {
  change(userId, ({ finished, botWaits }) => ({
    onStartPage: !finished || botWaits,
  }));
}

/** Hide on the start page: no way back there, and no bot waiting unseen. */
export function hideWhatsNewOnStartPage(userId: string | null): void {
  change(userId, () => ({ onStartPage: false, botWaits: false }));
}

/** Opened again after it was finished, the tour starts from its first screen. */
export function startWhatsNewAgain(userId: string | null): void {
  change(userId, ({ finished, stop }) => ({ stop: finished ? null : stop }));
}

/** The person's new task takes the waiting bot, once. */
export function giveWhatsNewBotToTask(
  userId: string | null,
  task: Pick<WhatsNewBotTask, "epicId" | "chatId" | "hostId">,
): void {
  const { progress } = useWhatsNewProgressStore.getState();
  if (!progress.botWaits || progress.userId !== userId) return;
  useWhatsNewProgressStore.setState({
    botTask: { userId, ...task, ...progress.bot },
  });
  change(userId, ({ finished }) => ({
    botWaits: false,
    onStartPage: !finished,
  }));
}

/** Whether `userId` started `epicId` with the tour's bot, still undressed. */
export function isWhatsNewBotTask(
  task: WhatsNewBotTask | null,
  epicId: string,
  userId: string | null,
): task is WhatsNewBotTask {
  return task !== null && task.epicId === epicId && task.userId === userId;
}

/** Takes the bot meant for `epicId`'s chat, so only one screen dresses it. */
export function takeWhatsNewBotTask(
  epicId: string,
  userId: string | null,
): WhatsNewBotTask | null {
  const { botTask } = useWhatsNewProgressStore.getState();
  if (!isWhatsNewBotTask(botTask, epicId, userId)) return null;
  useWhatsNewProgressStore.setState({ botTask: null });
  return botTask;
}
