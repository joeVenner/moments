import { prefersReducedMotion } from "./motion";

/** What the visitor's device says about moving pictures. */
export interface PlaybackPreferences {
  readonly prefersReducedMotion: boolean;
  /** The browser's data-saver setting (`navigator.connection.saveData`). */
  readonly savesData: boolean;
}

/**
 * Whether a decorative background film may play. Visitors who asked for less
 * motion or less data get its still frame instead.
 */
export function canPlayBackgroundVideo(preferences: PlaybackPreferences): boolean {
  return !preferences.prefersReducedMotion && !preferences.savesData;
}

/** Reads the preferences from the browser. `saveData` is missing in Safari and Firefox. */
export function readPlaybackPreferences(): PlaybackPreferences {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return { prefersReducedMotion: prefersReducedMotion(), savesData: connection?.saveData === true };
}
