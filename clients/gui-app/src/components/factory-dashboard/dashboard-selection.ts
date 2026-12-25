import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  FactoryDashboardRequest,
  FactoryDashboardRequestAbout,
  FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import { useOpenEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";

/** What the open form asks an agent to change, or to add. */
export type DashboardFormAbout =
  /** The open tab, whichever that is by the time it is sent. */
  | { readonly kind: "tab" }
  | {
      readonly kind: "widget";
      readonly tabId: string;
      readonly widgetId: string;
      readonly title: string;
    }
  /** `copyOf` is the tab it starts from; `null` starts empty. */
  | { readonly kind: "newTab"; readonly copyOf: string | null };

export interface DashboardFormStart {
  readonly about: DashboardFormAbout;
  /** What is asked already; `null` keeps the words typed before. */
  readonly note: string | null;
  /** Whom it goes to; `null` offers one. */
  readonly agentId: string | null;
  /** The answered request this one takes the place of, where it shows. */
  readonly replaces: {
    /** `null` for one about a new tab, which is over every tab. */
    readonly tabId: string | null;
    readonly requestId: string;
    readonly action: "cancel" | "discard";
  } | null;
}

/** The form that asks an agent for a change, and the chart picked in it. */
export interface DashboardSelection {
  /** The form is open, and a press on a chart picks it. */
  readonly selecting: boolean;
  readonly form: DashboardFormStart | null;
  /**
   * What the person typed. Kept here and not in the form, so a change of tab
   * and a form closed by Escape take no words with them.
   */
  readonly note: string;
  readonly setNote: (note: string) => void;
  /**
   * Counts the openings and closings, so an answer that comes late can tell
   * whether the form that waits for it is still the one on screen.
   */
  readonly life: RefObject<number>;
  /**
   * The form's text field, which a menu that opens the form gives the focus.
   * Empty while the open tab does not show the form.
   */
  readonly field: RefObject<HTMLTextAreaElement | null>;
  /** "Change dashboard", which gets the focus back unless another began it. */
  readonly tool: RefObject<HTMLButtonElement | null>;
  readonly begin: (start: DashboardFormStart) => void;
  readonly change: (
    patch: Partial<Pick<DashboardFormStart, "about" | "agentId">>,
  ) => void;
  readonly cancel: () => void;
  /** Closes the form once its request is made, and forgets its words. */
  readonly finish: () => void;
}

/** The picked chart while its tab is open; on another tab it is the whole tab. */
export function pickedChart(
  about: DashboardFormAbout,
  openTabId: string,
): Extract<DashboardFormAbout, { readonly kind: "widget" }> | null {
  return about.kind === "widget" && about.tabId === openTabId ? about : null;
}

/** The tab a new one starts from; `null` for none, or for one that is gone. */
export function copiedTab(
  tabs: readonly FactoryDashboardTab[],
  copyOf: string | null,
): FactoryDashboardTab | null {
  return tabs.find((tab) => tab.tabId === copyOf) ?? null;
}

/**
 * What the form takes the place of, were it sent with this tab open: the
 * request it was opened for, on that one's tab and on each its preview covers.
 */
export function replacedRequest(
  form: DashboardFormStart,
  open: DashboardRowTab,
): DashboardFormStart["replaces"] {
  const { about, replaces } = form;
  if (replaces === null) return null;
  const tabId = about.kind === "newTab" ? null : open.tab.tabId;
  return replaces.tabId === tabId ||
    replaces.requestId === open.preview?.requestId
    ? replaces
    : null;
}

export function useDashboardSelection(input: {
  /** The dashboard is there, also behind another tile. */
  readonly open: boolean;
}): DashboardSelection {
  const { open } = input;
  const [form, setForm] = useState<DashboardFormStart | null>(null);
  const [note, setNote] = useState("");
  // A closed dialog stays mounted and starts over at its next open, so what was
  // typed into it is already given up.
  useOpenEpicDraftGuard(open && form !== null && note !== "");
  const tool = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<Element | null>(null);
  const life = useRef(0);
  // Leaving the dashboard cancels a request that is still being made.
  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      life.current += 1;
    };
  }, [open]);
  const begin = useCallback((start: DashboardFormStart) => {
    life.current += 1;
    opener.current = pressedButton();
    setForm(start);
    if (start.note !== null) setNote(start.note);
  }, []);
  const change = useCallback(
    (patch: Partial<Pick<DashboardFormStart, "about" | "agentId">>) =>
      setForm((current) =>
        current === null ? null : { ...current, ...patch },
      ),
    [],
  );
  const cancel = useCallback(() => {
    life.current += 1;
    setForm(null);
    const back = opener.current;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
    else tool.current?.focus();
  }, []);
  const finish = useCallback(() => {
    life.current += 1;
    setForm(null);
    setNote("");
  }, []);
  return useMemo(
    () => ({
      selecting: form !== null,
      form,
      note,
      setNote,
      life,
      field,
      tool,
      begin,
      change,
      cancel,
      finish,
    }),
    [begin, cancel, change, finish, form, note],
  );
}

/** The button that opens the form; `null` for an entry of a closing menu. */
function pressedButton(): Element | null {
  const pressed = document.activeElement;
  return pressed?.closest("button") === pressed ? pressed : null;
}

/** A form with nothing filled in yet. */
export function blankForm(about: DashboardFormAbout): DashboardFormStart {
  return { about, note: null, agentId: null, replaces: null };
}

/**
 * A change to the open tab, or to the preview on it, whose place the new
 * request takes. A tab that is only in a preview is asked for as a new one.
 */
export function formForTab(open: DashboardRowTab): DashboardFormStart {
  const about: DashboardFormAbout = open.saved
    ? { kind: "tab" }
    : { kind: "newTab", copyOf: null };
  if (open.preview === null) return blankForm(about);
  const { agentId, requestId } = open.preview;
  return {
    ...blankForm(about),
    agentId,
    replaces: {
      tabId: open.saved ? open.tab.tabId : null,
      requestId,
      action: "discard",
    },
  };
}

function formAbout(
  about: FactoryDashboardRequestAbout,
  title: string,
): DashboardFormAbout {
  switch (about.kind) {
    case "widget":
      return { ...about, title };
    case "tab":
      return { kind: "tab" };
    case "newTab":
      return about;
  }
}

/** The same request again with other words, over the tab it is about. */
export function formForRequest(
  request: FactoryDashboardRequest,
  note: string,
  title: string,
  openTabId: string,
): DashboardFormStart {
  const { about, agentId, requestId } = request;
  return {
    about: formAbout(about, title),
    note,
    agentId,
    replaces: {
      tabId: about.kind === "newTab" ? null : openTabId,
      requestId,
      action: "cancel",
    },
  };
}
