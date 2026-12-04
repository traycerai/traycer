import type { OpenEpicState } from "./store";

/**
 * Whether `id` is a row a replaced session showed, held until this session's
 * first list answer. No write may act on one: its residency and host are what
 * the replaced session knew, and this session has not answered for it.
 */
export function isProvisionalRecordRow(
  state: OpenEpicState,
  id: string,
): boolean {
  return Object.hasOwn(state.recordStandIns.provisionalChatSourceHosts, id);
}
