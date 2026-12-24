# Intervals.icu coach account

What a write from a coach's account was seen to do, tested on a live account on 2026-12-22 with the coach's API key and the athlete's ID in the path. IDs below are made up.

- `GET /athlete/0` returns the account the key belongs to. An invalid key gets a 401.
- **Notes:** `created_by_id` is the coach, and stays the coach after the athlete edits the note on the web. Nothing in the web app shows who wrote a note. Tags are kept, and the web app shows them on notes but can't edit them.
- **Timestamps:** an event has `updated` (UTC), and nothing that says when it was created. Comments have only `created`.
- **Comments:** `athlete_id` and `name` are the coach's, and the web app shows the name.
- **The athlete** can read both, with an API key or an OAuth token.
- **A custom `uid` is ignored**, on `POST` and `PUT`: Intervals.icu gives the event a random one. So `upsertOnUid` with a `uid` of your own makes a duplicate.
- **`external_id` works instead.** `POST /events` and `POST /events/bulk` keep it, a later `PUT` of the text leaves it alone, and `POST /events/bulk?upsert=true` updates the coach's event with that `external_id` in place. A `PUT` can't add one to an existing event.
- **A note with `for_week`** comes back dated its first day alone (`start_date_local` Monday, `end_date_local` Tuesday).
- **Deleting a comment** takes the activity's `icu_chat_id`: `DELETE /chats/{icu_chat_id}/messages/{id}`. It stays in the list with `deleted` set.
