import { reportableErrorToast } from "@/lib/reportable-error-toast";

/** A message this device could not save is not sent. */
export function reportMessageNotSaved(): void {
  reportableErrorToast(
    "Couldn't create task.",
    { description: "Your message couldn't be saved. Try again." },
    {
      title: "Could not create task",
      message: "The initial message could not be saved.",
      code: null,
      source: "Task creation",
    },
  );
}
