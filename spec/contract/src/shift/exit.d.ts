/** Exit codes the crew and its supervisor agree on. */
/** The shift is over and the morning report is written. */
export declare const EXIT_DONE = 0;
/** The crew cannot start as configured (a missing program, a bad config). Restarting will not help. */
export declare const EXIT_CANNOT_START = 2;
/** The crew was asked to stop and stopped cleanly. Start it again to carry on. */
export declare const EXIT_PAUSED = 75;
/** Thrown when the crew cannot start as configured; the message says what to fix. */
export declare class CannotStart extends Error {
}
