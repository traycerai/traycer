import { createContext, useContext } from "react";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";

/**
 * The conversation's runs and separators for the transcript below,
 * or `null` in every other transcript. A row reads it rather than carrying the
 * marks on its model, so a row that is reused is still re-rendered when its
 * marks change.
 */
export const CourierThreadContext = createContext<CourierThreadMarks | null>(
  null,
);

export function useCourierThreadMarks(): CourierThreadMarks | null {
  return useContext(CourierThreadContext);
}

/** The bot chat a conversation transcript belongs to, or `null` outside one. */
export const CourierChatIdContext = createContext<string | null>(null);
