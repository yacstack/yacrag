import type { Connector } from '@yacrag/core';

/**
 * A source that can report changes itself: the worker keeps one subscription per resource, and a notification
 * starts a sync at once. Polling on the schedule stays the fallback.
 */
export interface PushCapable {
  /** How long a new or renewed subscription may last. */
  readonly subscriptionDays: number;
  /** What to subscribe to, e.g. one entry per library. */
  pushResources(): Promise<string[]>;
  subscribe(
    resource: string,
    notificationUrl: string,
    clientState: string,
    expiresAt: Date,
  ): Promise<{ id: string; expiresAt: string }>;
  /** Throws `SubscriptionGoneError` if the source no longer knows the subscription. */
  renewSubscription(id: string, expiresAt: Date): Promise<{ expiresAt: string }>;
  /** Succeeds as well if the subscription is gone already. */
  unsubscribe(id: string): Promise<void>;
}

export const isPushCapable = (c: Connector): c is Connector & PushCapable =>
  typeof (c as Partial<PushCapable>).pushResources === 'function';

/** The source no longer knows a subscription; it has to be created again. */
export class SubscriptionGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubscriptionGoneError';
  }
}
