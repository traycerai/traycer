import { AppState } from "react-native";

/** Runs `listener` each time the app comes back to the front. */
export function onForeground(listener: () => void): () => void {
  let away = AppState.currentState !== "active";
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") away = true;
    if (state !== "active" || !away) return;
    away = false;
    listener();
  });
  return () => subscription.remove();
}

/** Repeats `run` while the app is in front, and once on each return to it. */
export function whileForeground(run: () => void, everyMs: number): () => void {
  const timer = setInterval(() => {
    if (AppState.currentState === "active") run();
  }, everyMs);
  const stop = onForeground(run);
  return () => {
    clearInterval(timer);
    stop();
  };
}
