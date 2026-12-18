/**
 * Chat notifications: the digest posted to a Slack or Discord incoming webhook.
 *
 * The webhook addresses are secrets. They are read from the environment variables the config
 * names, never written to the config, the ledger or a log; a receipt records only which service
 * was told and the HTTP status it answered with.
 */
import type { ReportConfig } from "../config.ts";
export type Service = "slack" | "discord";
export interface Webhook {
    readonly service: Service;
    readonly url: string;
}
type Fetch = (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body: string;
}) => Promise<{
    status: number;
    ok: boolean;
}>;
/** The webhooks that are configured. Anything that is not an https address is ignored. */
export declare function webhooks(config: ReportConfig, env: Readonly<Record<string, string | undefined>>): Webhook[];
/** Slack reads `text`, Discord reads `content` (2000 characters at most). */
export declare function webhookBody(service: Service, digest: string): string;
export declare function postDigest(webhook: Webhook, digest: string, fetchImpl?: Fetch): Promise<{
    status: number;
}>;
export {};
