/** A link to an activity on Intervals.icu, labelled with its ID. */
export function ActivityLink({ id }: { id: string }) {
  return (
    <a href={`https://intervals.icu/activities/${encodeURIComponent(id)}`} className="underline tabular-nums">
      {id}
    </a>
  );
}
