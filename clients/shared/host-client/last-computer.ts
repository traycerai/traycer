import { isRecord } from "../auth/refresh-request";

/**
 * The person's own computer that last served the website in this browser, so
 * that the next page can connect to it before the app has loaded. A guess, not
 * a choice: the app decides where it goes. A leaf, for the website's entry.
 */
export const LAST_COMPUTER_KEY = "traycer-web-last-computer";

export function readLastComputer(userId: string): string | null {
  const raw = localStorage.getItem(LAST_COMPUTER_KEY);
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) &&
      value.userId === userId &&
      typeof value.hostId === "string"
      ? value.hostId
      : null;
  } catch {
    return null;
  }
}

export function writeLastComputer(userId: string, hostId: string): void {
  localStorage.setItem(LAST_COMPUTER_KEY, JSON.stringify({ userId, hostId }));
}
