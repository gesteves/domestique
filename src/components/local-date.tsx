'use client';

import { useEffect, useState } from 'react';

/**
 * A date in the reader's own timezone. The server renders in UTC (it can't
 * know the reader's zone), and the browser swaps in local time once loaded.
 * `allDay` dates are calendar days, so they always stay in UTC.
 */
export function LocalDate({ iso, time = false, weekday = false, allDay = false }: { iso: string; time?: boolean; weekday?: boolean; allDay?: boolean }) {
  const [timeZone, setTimeZone] = useState<string | undefined>('UTC');

  useEffect(() => {
    if (!allDay) setTimeZone(undefined);
  }, [allDay]);

  const date = new Date(iso);
  const thisYear = new Date().getUTCFullYear() === date.getUTCFullYear();
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: weekday ? 'short' : undefined,
    month: 'short',
    day: 'numeric',
    year: thisYear ? undefined : 'numeric',
    hour: time ? 'numeric' : undefined,
    minute: time ? '2-digit' : undefined,
  }).format(date);

  return (
    <time dateTime={iso} className="tabular-nums">
      {text}
    </time>
  );
}
