export declare function ensureDir(dir: string): void;
export declare function writeAtomic(path: string, content: string): void;
export declare function writeJson(path: string, value: unknown): void;
export declare function readJson<T>(path: string, fallback: T): T;
/** Appends one JSON line and forces it to disk before returning. */
export declare function appendJsonLine(path: string, value: unknown): void;
export declare function appendLine(path: string, line: string): void;
export declare function readText(path: string, fallback?: string): string;
