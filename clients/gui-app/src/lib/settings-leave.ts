// Rules survive section changes. Team instructions live only in their editor.
// Register a way to ask, never the fields that made a form dirty.
type Scope = "review" | "rules";
type Ask = (leave: () => void) => void;
const questions = new Map<Scope, Ask>();

export function guardSettingsLeave(scope: Scope, ask: Ask) {
  questions.set(scope, ask);
  return () => {
    if (questions.get(scope) === ask) questions.delete(scope);
  };
}

export function leaveSettings(
  scope: "section" | "settings",
  leave: () => void,
) {
  const ask =
    questions.get("review") ?? (scope === "settings" && questions.get("rules"));
  if (ask) ask(leave);
  else leave();
}

export function pendingReview() {
  return questions.get("review");
}
