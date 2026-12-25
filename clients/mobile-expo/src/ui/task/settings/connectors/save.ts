import {
  HANDLE_FIELD,
  type BotChannelsForm,
  type BotSettingsFieldWrite,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";

export const MASCOT_FIELD = "Mascot";
export const MENTION_NAME_FIELD = "Mention name";

/**
 * Sends one Save in the order the settings service needs, and answers the
 * fields that did not land. A field that waits on one that failed is not sent
 * and is answered with it.
 */
export async function unsavedFields(
  writes: readonly BotSettingsFieldWrite[],
  sendPicture: () => Promise<void>,
): Promise<readonly string[]> {
  const failed = new Set<string>();
  let mayActivate = true;
  for (const phase of [
    "trigger",
    "restriction",
    "mention-name",
    "mentions",
    undefined,
    "install",
  ] as const) {
    const fields = writes.filter((item) => item.phase === phase);
    if (failed.has(MENTION_NAME_FIELD)) {
      for (const { field } of fields) failed.add(field);
      continue;
    }
    // The audience moves the version a picture is sent against, and a look
    // that was not saved has no picture.
    const drawn = !failed.has(MASCOT_FIELD);
    if (phase === "install" && drawn) await sendPicture();
    if (fields.length === 0) continue;
    const results = await Promise.allSettled(
      fields.map((item) =>
        (phase === "install" && !drawn) ||
        (item.activatesDestination && !mayActivate)
          ? Promise.resolve(false)
          : item.write(),
      ),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled" && result.value) return;
      failed.add(fields[index].field);
      if (phase === "restriction") mayActivate = false;
    });
  }
  return [...failed];
}

/** What the last Save could not write, in words. */
export function unsavedNotices(
  fields: readonly string[],
  channels: BotChannelsForm | null,
): readonly string[] {
  const handle = channels?.handleUnsavedNotice ?? null;
  // A Slack row that is off already says to connect, so a rename is offered
  // again only when the next Save can send it.
  const retry = fields.filter(
    (field) =>
      field !== HANDLE_FIELD ||
      channels?.writes.some((write) => write.field === HANDLE_FIELD),
  );
  return [
    ...(handle !== null && fields.includes(HANDLE_FIELD) ? [handle] : []),
    ...(retry.length > 0
      ? [`Couldn’t save ${retry.join(", ")}. Save again to retry.`]
      : []),
  ];
}
