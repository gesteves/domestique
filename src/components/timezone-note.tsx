import { Suspense } from 'react';
import type { IntervalsProfile } from '../web/intervals-check.js';

const GENERIC = 'Times are in your Intervals.icu time zone.';

async function Timezone({ profile }: { profile: Promise<IntervalsProfile> }) {
  const { timezone } = await profile;
  return <>{timezone ? `Times are in your Intervals.icu time zone, ${timezone.replaceAll('_', ' ')}.` : GENERIC}</>;
}

/**
 * Which timezone a task's quiet hours are in. It streams in once
 * Intervals.icu answers, so the page never waits on it.
 */
export function TimezoneNote({ profile }: { profile: Promise<IntervalsProfile> }) {
  return (
    <Suspense fallback={GENERIC}>
      <Timezone profile={profile} />
    </Suspense>
  );
}
