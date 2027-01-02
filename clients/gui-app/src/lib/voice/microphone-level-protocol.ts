/**
 * What passes between the microphone's level watch and its worklet. Its own
 * module, so that the page can know it without loading the worklet's code.
 */
export const MICROPHONE_LEVEL_PROCESSOR = "traycer-microphone-level";

/** One level, a number, is posted for each stretch of this length. */
export const LEVEL_EVERY_MS = 100;
