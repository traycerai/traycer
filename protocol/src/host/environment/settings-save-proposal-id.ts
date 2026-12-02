// The one definition of the id a settings save is proposed under. Every save
// method's request carries it through this file, and the host reads it in one
// place, so no method can drop it.
import { z } from "zod";

/**
 * Chosen by the app for one save. The host proposes that save's one item under
 * it, and authn answers a repeat of an id from its record without holding
 * anything again, so the hold carrying it is the one this save made: after a
 * Discard, only a new proposal under a new id holds the change again. Absent
 * from an app that chose none; the host then proposes under an id of its own,
 * which no app applies by itself.
 */
export function settingsSaveProposalIdShape() {
  return { proposalId: z.uuid().optional() };
}

/** A save method's request at its next minor: the same fields, and the id. */
export function withSettingsSaveProposalId<Shape extends z.ZodRawShape>(
  request: z.ZodObject<Shape>,
) {
  return request.extend(settingsSaveProposalIdShape());
}
