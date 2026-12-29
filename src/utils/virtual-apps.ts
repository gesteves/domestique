/**
 * The virtual riding and running apps Domestique knows by name, and how
 * each shows up in an activity's device or uploading app.
 */
const VIRTUAL_APPS: ReadonlyArray<[name: string, pattern: RegExp]> = [
  ['Zwift', /\bzwift\b/i],
  ['Rouvy', /\brouvy\b/i],
  ['MyWhoosh', /\bmywhoosh\b/i],
  ['TrainerRoad', /\btrainer\s?road\b/i],
  ['TrainingPeaks Virtual', /\btrainingpeaks virtual\b|\bindievelo\b/i],
  ['Wahoo SYSTM', /\bsystm\b/i],
  ['FulGaz', /\bfulgaz\b/i],
  ['BKOOL', /\bbkool\b/i],
  ['Kinomap', /\bkinomap\b/i],
  ['Tacx', /\btacx\b/i],
  ['Peloton', /\bpeloton\b/i],
];

/**
 * The virtual app an activity was done in, or undefined when it isn't a
 * known one: the uploading app can also be a sync service, so an unknown
 * name isn't passed on.
 */
export function virtualApp(activity: { source?: string; oauth_client_name?: string; device_name?: string }): string | undefined {
  if (activity.source?.toUpperCase() === 'ZWIFT') return 'Zwift';
  const text = [activity.device_name, activity.oauth_client_name].filter(Boolean).join(' ');
  return VIRTUAL_APPS.find(([, pattern]) => pattern.test(text))?.[0];
}
