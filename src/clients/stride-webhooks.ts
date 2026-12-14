import { logApiCall } from '../utils/logger.js';
import { STRIDE_API_BASE } from './stride-oauth.js';

const TIMEOUT_MS = 30_000;

/** The events Domestique subscribes to. */
export const STRIDE_WEBHOOK_EVENTS = ['activity.created', 'activity.updated', 'metric.created'] as const;

/** One of the app's webhook subscriptions. */
export interface StrideWebhookSubscription {
  id: string;
  url: string;
  events: string[];
  status: string;
  consecutive_failures: number;
  created_at: string;
  disabled_reason?: string;
  failing_since?: string;
  last_delivery_at?: string;
  /** The signing secret: only in the answer to the call that created it. */
  secret?: string;
}

/**
 * The app's webhook subscriptions on Stride, managed with an app token
 * (`requestStrideAppToken`). One subscription covers every athlete who
 * connected Stride.
 */
export class StrideWebhooks {
  constructor(private readonly appToken: string) {}

  async list(): Promise<StrideWebhookSubscription[]> {
    const body = await this.request<{ webhooks: StrideWebhookSubscription[] }>('GET', '/app/webhooks');
    return body.webhooks;
  }

  /**
   * Subscribe a URL. Stride checks it first with a GET handshake, so the
   * server must already be answering there. The answer carries the signing
   * secret, which Stride never shows again.
   */
  create(url: string, events: readonly string[] = STRIDE_WEBHOOK_EVENTS): Promise<StrideWebhookSubscription> {
    return this.request<StrideWebhookSubscription>('POST', '/app/webhooks', { url, events });
  }

  /** Turn a disabled subscription back on, with the same ID and secret. */
  enable(id: string): Promise<StrideWebhookSubscription> {
    return this.request<StrideWebhookSubscription>('POST', `/app/webhooks/${encodeURIComponent(id)}/enable`);
  }

  async delete(id: string): Promise<void> {
    await this.request<unknown>('DELETE', `/app/webhooks/${encodeURIComponent(id)}`);
  }

  private async request<T>(method: string, path: string, json?: unknown): Promise<T> {
    logApiCall('Stride', path, method);
    const response = await fetch(`${STRIDE_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.appToken}`,
        Accept: 'application/json',
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Stride ${method} ${path} failed: ${response.status} ${await response.text()}`);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }
}
