import { differenceInCalendarDays, parseISO } from 'date-fns';
import type { IntervalsClient, IntervalsNote } from '../clients/intervals.js';
import { ApiError, CoachAccessError, ToolInputError } from '../errors/index.js';
import { normalizeAthleteId } from '../utils/athlete-id.js';
import { formatCoachTick } from '../utils/format-units.js';
import { logWarn } from '../utils/logger.js';
import { mondayOf, type CALENDAR_COLORS } from '../utils/calendar-events.js';
import { coachNoteId, parseCoachNoteId, type CoachNoteType } from '../utils/coach-notes.js';
import { addDaysToYMD, assertRangeWithin, getTodayInTimezone, parseDateStringInTimezone, RANGE_LIMITS } from '../utils/tz.js';
import { DOMESTIQUE_TAG } from '../utils/workout-utils.js';
import { assertOwnActivity } from './planning.js';

/**
 * How far either side of its date a rerun looks for the note it wrote before,
 * in case the athlete moved it. Creating a note overwrites one with the same
 * ID wherever it is, so this reaches much further than anyone would move one.
 */
const NOTE_SEARCH_MARGIN_DAYS = 365;
const DEFAULT_LOOKBACK_DAYS = 365;
const DEFAULT_LOOKAHEAD_DAYS = 14;
const DEFAULT_LIMIT = 20;
/** Sets the coach's notes apart on the calendar, since the web app doesn't say who wrote a note. */
const NOTE_COLOR: (typeof CALENDAR_COLORS)[number] = 'blue';

/** The coach's ticks a tool can give, as Intervals.icu stores them. Its lowest, 1 (WTF?), is left out on purpose. */
const RATING_TO_API = { amazing: 5, good: 4, seen: 3, poor: 2 } as const;
export type CoachRating = keyof typeof RATING_TO_API;
export const COACH_RATINGS = Object.keys(RATING_TO_API) as [CoachRating, ...CoachRating[]];

export interface PostCoachCommentInput {
  activity_id: string;
  comment: string;
  post_another?: boolean;
  rating?: CoachRating;
  replace_rating?: boolean;
}

export interface CreateCoachNoteInput {
  type: CoachNoteType;
  date: string;
  title: string;
  body: string;
  key?: string;
  replace?: boolean;
}

export interface GetCoachNotesInput {
  type?: CoachNoteType;
  start_date?: string;
  end_date?: string;
  query?: string;
  limit?: number;
}

export interface CoachNote {
  id: string;
  type?: CoachNoteType;
  key?: string;
  title: string;
  date: string;
  original_date?: string;
  end_date?: string;
  body?: string;
  last_updated?: string;
  intervals_icu_url: string;
}

export interface CoachComment {
  status: 'posted' | 'already_existed';
  activity_id: string;
  comment_id?: string;
  comment: string;
  rating?: string;
  rating_status?: 'set' | 'already_existed' | 'failed';
  intervals_icu_url: string;
}

/**
 * The tools that write as the coach, from its own Intervals.icu account, and
 * read back what it wrote. Everything is read with the athlete's client; the
 * coach's client only writes and says whose key it has. A write the coach
 * isn't allowed to make fails: it's never made as the athlete instead.
 */
export class CoachTools {
  private readonly athleteId: string;

  constructor(
    private readonly athlete: IntervalsClient,
    private readonly coach: IntervalsClient,
    athleteId: string
  ) {
    this.athleteId = normalizeAthleteId(athleteId);
  }

  /**
   * Post a comment on an activity as the coach, unless it already has one
   * there, and rate the activity if asked. The rating is handled either way,
   * so a rerun fills in one that's missing.
   */
  async postCoachComment(input: PostCoachCommentInput): Promise<CoachComment> {
    const comment = input.comment.trim();
    if (!comment) throw new ToolInputError('The comment is empty.');
    const coachId = await this.coachId('nothing was posted');
    await assertOwnActivity(this.athlete, input.activity_id);
    const intervals_icu_url = `https://intervals.icu/activities/${input.activity_id}`;

    if (!input.post_another) {
      const { notes } = await this.athlete.getActivityNotes(input.activity_id);
      const existing = notes.filter((n) => n.athlete_id !== undefined && normalizeAthleteId(n.athlete_id) === coachId).at(-1);
      if (existing) {
        return {
          status: 'already_existed',
          activity_id: input.activity_id,
          comment_id: existing.id,
          comment: existing.content,
          ...(await this.rate(input)),
          intervals_icu_url,
        };
      }
    }

    const posted = await this.asCoach('nothing was posted', () => this.coach.addActivityComment(input.activity_id, comment));
    return {
      status: 'posted',
      activity_id: input.activity_id,
      ...(posted?.id != null ? { comment_id: String(posted.id) } : {}),
      comment,
      ...(await this.rate(input)),
      intervals_icu_url,
    };
  }

  /**
   * Set the coach's tick, unless the activity has one. A failure is reported
   * in the result, not thrown: the comment is on the activity by now.
   */
  private async rate({ activity_id, rating, replace_rating }: PostCoachCommentInput): Promise<Pick<CoachComment, 'rating' | 'rating_status'>> {
    if (!rating) return {};
    const tick = RATING_TO_API[rating];
    try {
      const existing = await this.athlete.getCoachTick(activity_id);
      if (existing !== null && !replace_rating) {
        return { rating: formatCoachTick(existing), rating_status: 'already_existed' };
      }
      await this.coach.updateActivity(activity_id, { coach_tick: tick });
      return { rating: formatCoachTick(tick), rating_status: 'set' };
    } catch (error) {
      logWarn('CoachTools', `Couldn't rate activity ${activity_id}`, error);
      return { rating_status: 'failed' };
    }
  }

  /** Put a note on the calendar as the coach, or return the one a previous run wrote. */
  async createCoachNote(input: CreateCoachNoteInput): Promise<CoachNote & { status: 'created' | 'already_existed' | 'replaced' }> {
    const title = input.title.trim();
    const body = input.body.trim();
    if (!title || !body) throw new ToolInputError('A coach note needs a title and a body.');
    if (input.type === 'plan_change' && !input.key) {
      throw new ToolInputError('A plan_change note needs a key, such as "swap-tuesday-ride", since a day can have several.');
    }
    if (input.type !== 'plan_change' && input.key) {
      throw new ToolInputError(`Only plan_change notes take a key; there is one ${input.type} note per ${input.type === 'week' ? 'week' : 'day'}.`);
    }

    const coachId = await this.coachId('nothing was posted');
    const timezone = await this.athlete.getAthleteTimezoneStrict();
    const parsed = parseDateStringInTimezone(input.date, timezone, 'date');
    const date = input.type === 'week' ? mondayOf(parsed) : parsed;
    const externalId = coachNoteId(this.athleteId, input.type, date, input.key);

    const nearby = await this.athlete.getNotesBy(
      coachId,
      addDaysToYMD(date, -NOTE_SEARCH_MARGIN_DAYS),
      addDaysToYMD(date, NOTE_SEARCH_MARGIN_DAYS)
    );
    const existing = nearby.find((note) => note.external_id === externalId);
    if (existing && !input.replace) return { status: 'already_existed', ...this.toCoachNote(existing) };

    if (existing) {
      // Only the text, so a note the athlete moved or recolored stays that way.
      const { updated } = await this.asCoach('the note was not changed', () => this.coach.updateEvent(existing.id, { name: title, description: body }));
      return { status: 'replaced', ...this.toCoachNote({ ...existing, name: title, description: body, updated }) };
    }

    const created = await this.asCoach('nothing was posted', () =>
      this.coach.upsertEvent({
        category: 'NOTE',
        name: title,
        description: body,
        start_date_local: `${date}T00:00:00`,
        external_id: externalId,
        // For people: the web app doesn't say who wrote a note.
        tags: [DOMESTIQUE_TAG],
        color: NOTE_COLOR,
        ...(input.type === 'week' ? { for_week: true } : {}),
      })
    );
    return {
      status: 'created',
      ...this.toCoachNote({
        id: String(created.id),
        external_id: externalId,
        name: title,
        description: body,
        start_date: date,
        end_date: input.type === 'week' ? addDaysToYMD(date, 6) : date,
        updated: created.updated,
      }),
    };
  }

  /** The coach's calendar notes in full, newest first. */
  async getCoachNotes(input: GetCoachNotesInput): Promise<{ notes: CoachNote[]; total_matches: number }> {
    const coachId = await this.coachId("the coach's notes couldn't be told from the athlete's");
    const timezone = await this.athlete.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const start = input.start_date
      ? parseDateStringInTimezone(input.start_date, timezone, 'start_date', { preferPast: true })
      : undefined;
    const end = input.end_date
      ? parseDateStringInTimezone(input.end_date, timezone, 'end_date')
      : addDaysToYMD(today, DEFAULT_LOOKAHEAD_DAYS);
    // With only an end, the default start keeps its distance from it.
    const startDate = start ?? addDaysToYMD(end < today ? end : today, -DEFAULT_LOOKBACK_DAYS);
    const endDate = end;
    if (differenceInCalendarDays(parseISO(endDate), parseISO(startDate)) < 0) {
      throw new ToolInputError(`start_date (${startDate}) must be on or before end_date (${endDate}).`);
    }
    assertRangeWithin(startDate, endDate, RANGE_LIMITS.totals, input.start_date);

    const query = input.query?.trim().toLowerCase();
    const matches = (await this.athlete.getNotesBy(coachId, startDate, endDate))
      .map((note) => this.toCoachNote(note))
      .filter((note) => !input.type || note.type === input.type)
      .filter((note) => !query || `${note.title}\n${note.body ?? ''}`.toLowerCase().includes(query))
      .sort((a, b) => b.date.localeCompare(a.date) || Number(b.id) - Number(a.id));
    return { notes: matches.slice(0, input.limit ?? DEFAULT_LIMIT), total_matches: matches.length };
  }

  /** A note with what createCoachNote needs to find it again: its type, key and original date. */
  private toCoachNote(note: IntervalsNote): CoachNote {
    const written = parseCoachNoteId(note.external_id, this.athleteId);
    return {
      id: note.id,
      type: written?.type,
      key: written?.key,
      title: note.name,
      date: note.start_date,
      original_date: written?.date !== note.start_date ? written?.date : undefined,
      end_date: note.end_date !== note.start_date ? note.end_date : undefined,
      body: note.description,
      last_updated: note.updated,
      intervals_icu_url: `https://intervals.icu/calendar/${note.start_date}`,
    };
  }

  /** The coach's athlete ID. A key of the athlete's own would post as them, so it's refused. */
  private async coachId(consequence: string): Promise<string> {
    const id = await this.asCoach(consequence, () => this.coach.getKeyOwnerId());
    if (id === this.athleteId) {
      throw new CoachAccessError(`The coach's API key belongs to the athlete's own account, so ${consequence}.`);
    }
    return id;
  }

  /**
   * Run a request with the coach's key, explaining a refusal in the coach's
   * terms. The athlete's client has already found what's being written to, so
   * a 404 means the coach can't see it.
   */
  private async asCoach<T>(consequence: string, request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.statusCode ?? 0)) {
        throw new CoachAccessError(
          `Intervals.icu refused the coach account, which may no longer have access, so ${consequence}.`,
          error.statusCode
        );
      }
      throw error;
    }
  }
}

