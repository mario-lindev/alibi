export declare class Chaos {
    private readonly point;
    private readonly marker;
    constructor(point: string | undefined, marker: string);
    get armed(): boolean;
    /** Called by the crew at every named point. Does nothing unless this is the armed one. */
    reach(point: string): void;
}
