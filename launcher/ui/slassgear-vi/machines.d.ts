// Generated from slassgear-vi-motion-lab by tools/export-app.mjs. Do not edit by hand.
import type { UnitId } from './mark.js';
/** Draws the 3D machine of any unit into `host`. It stands still until told otherwise. */
export function mountMachine(id: UnitId, host: HTMLElement): {
  /** Plays its own movement once; nothing when the user wants less motion. */
  act(): void;
  /** Breathes at about 20 frames a second while on. */
  idle(on: boolean): void;
  destroy(): void;
};
