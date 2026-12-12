import { getConfig } from '../auth/middleware.js';
import type { WebServices } from '../http/app.js';
import type { RoutineTrigger } from '../users/routines.js';

/** Why each trigger can't be picked on the task form, or null when it can. */
export type TriggerAvailability = Record<RoutineTrigger, string | null>;

/** Which triggers the athlete can pick on this server, with or without Whoop linked. */
export function taskAvailability(web: Pick<WebServices, 'whoopConnect'>, whoopLinked: boolean): TriggerAvailability {
  const offline = 'Not available on this server.';
  const whoopUnavailable = web.whoopConnect === null ? offline : whoopLinked ? null : 'Connect Whoop first.';
  return {
    activity_uploaded: getConfig().intervalsWebhookSecret ? null : offline,
    whoop_recovery: whoopUnavailable,
    whoop_sleep: whoopUnavailable,
  };
}
