/** Clocks: the real one, and helpers for showing times in the shift log. */
import type { Clock } from "../types.ts";
export declare const systemClock: Clock;
/** ISO timestamp with the local UTC offset, e.g. `2026-12-18T02:14:07+05:30`, so a log shows wall-clock time. */
export declare function localIso(date: Date): string;
/** `HH:MM` in local time, for report timelines. */
export declare function clockTime(iso: string): string;
/** A compact duration such as `6h 12m`, `4m 03s` or `850ms`. */
export declare function formatDuration(ms: number): string;
/** A sortable id for a shift, e.g. `2026-12-18-0214`. */
export declare function shiftIdFor(date: Date): string;
