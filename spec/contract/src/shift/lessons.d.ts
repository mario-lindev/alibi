export interface Lesson {
    readonly candidate: string;
    readonly outcome: string;
    readonly reason: string;
    /** ISO time the lesson was learned. */
    readonly at: string;
}
export declare class Lessons {
    private readonly store;
    constructor(path: string);
    learn(lesson: Lesson): Promise<void>;
    all(): Promise<Lesson[]>;
    /** Candidates to leave alone at `now`, with the reason, given a cooldown of `nights`. */
    cooling(now: Date, nights: number): Promise<Map<string, string>>;
}
