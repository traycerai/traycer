import { beforeEach, describe, expect, it } from "vitest";
import {
  changeWhatsNewBot,
  giveWhatsNewBotToTask,
  hideWhatsNewOnStartPage,
  leaveWhatsNew,
  startWhatsNewAgain,
  takeWhatsNewBot,
  takeWhatsNewBotTask,
  useWhatsNewProgressStore,
  visitWhatsNewStop,
  whatsNewProgressFor,
  type WhatsNewProgress,
} from "@/stores/onboarding/whats-new-progress-store";

const TASK = { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" };

const progressOf = (userId: string): WhatsNewProgress =>
  whatsNewProgressFor(useWhatsNewProgressStore.getState().progress, userId);

beforeEach(() => {
  window.localStorage.clear();
  useWhatsNewProgressStore.setState(useWhatsNewProgressStore.getInitialState());
});

describe("what's new progress", () => {
  it("comes back after a restart", async () => {
    visitWhatsNewStop("user-1", 0);
    visitWhatsNewStop("user-1", 2);
    leaveWhatsNew("user-1");
    const saved = progressOf("user-1");
    const written = window.localStorage.getItem(
      useWhatsNewProgressStore.persist.getOptions().name ?? "",
    );
    useWhatsNewProgressStore.setState(
      useWhatsNewProgressStore.getInitialState(),
    );
    window.localStorage.setItem(
      useWhatsNewProgressStore.persist.getOptions().name ?? "",
      written ?? "",
    );
    await useWhatsNewProgressStore.persist.rehydrate();
    expect(progressOf("user-1")).toEqual(saved);
    expect(saved).toMatchObject({
      stop: 2,
      onStartPage: true,
    });
  });

  it("is one person's: another account on the device starts from nothing", () => {
    visitWhatsNewStop("user-1", 3);
    takeWhatsNewBot("user-1");
    expect(progressOf("user-2")).toMatchObject({
      stop: null,
      botWaits: false,
    });
    giveWhatsNewBotToTask("user-2", TASK);
    expect(takeWhatsNewBotTask("epic-1", "user-2")).toBeNull();
  });

  it("starts from the street again only once it was finished", () => {
    visitWhatsNewStop("user-1", 4);
    startWhatsNewAgain("user-1");
    expect(progressOf("user-1").stop).toBe(4);
    visitWhatsNewStop("user-1", "end");
    startWhatsNewAgain("user-1");
    expect(progressOf("user-1")).toMatchObject({ stop: null });
  });

  it("gives the bot to one task, and to one screen of it", () => {
    const { look } = progressOf("user-1").bot;
    changeWhatsNewBot("user-1", { name: "Biscuit", look });
    giveWhatsNewBotToTask("user-1", TASK);
    expect(takeWhatsNewBotTask("epic-1", "user-1")).toBeNull();

    takeWhatsNewBot("user-1");
    giveWhatsNewBotToTask("user-1", TASK);
    giveWhatsNewBotToTask("user-1", { ...TASK, epicId: "epic-2" });
    expect(takeWhatsNewBotTask("epic-2", "user-1")).toBeNull();
    expect(takeWhatsNewBotTask("epic-1", "user-2")).toBeNull();
    expect(takeWhatsNewBotTask("epic-1", "user-1")).toEqual({
      ...TASK,
      userId: "user-1",
      name: "Biscuit",
      look,
    });
    expect(takeWhatsNewBotTask("epic-1", "user-1")).toBeNull();
  });

  it("leaves nothing waiting unseen once it is hidden on the start page", () => {
    takeWhatsNewBot("user-1");
    leaveWhatsNew("user-1");
    hideWhatsNewOnStartPage("user-1");
    expect(progressOf("user-1")).toMatchObject({
      onStartPage: false,
      botWaits: false,
    });
  });
});
