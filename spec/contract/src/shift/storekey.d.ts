export type StoreKeySource = "operator" | "project";
export declare function ensureStoreKey(stateDir: string, env?: NodeJS.ProcessEnv): StoreKeySource;
