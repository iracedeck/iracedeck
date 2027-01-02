/**
 * The binding whose default, iRacing's own, named a key iRaceDeck did not know
 * until #2279. Every plugin passes this to `restoreUnreadableBindingDefaults` at
 * startup, so users whose panel stored an empty binding get the default. The
 * value is history: never update it when the default changes.
 */
export const MEDIA_CAPTURE_UNREADABLE_BINDING_DEFAULTS: Readonly<Record<string, string>> = {
  mediaCaptureGiantScreenshot: "Ctrl+Shift+PrintScreen",
};
