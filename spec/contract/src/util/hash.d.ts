export declare function sha256(text: string): string;
/**
 * JSON with object keys sorted at every level, so equal values always hash the same. Keys are
 * ordered by UTF-16 code unit and never by locale: a ledger written on one machine has to hash
 * the same on a machine set to another language.
 */
export declare function canonicalJson(value: unknown): string;
/** A short, filesystem- and branch-safe id derived from any text. */
export declare function shortId(text: string, length?: number): string;
/** Lowercase slug for branch names: letters, digits and dashes only. */
export declare function slug(text: string, max?: number): string;
