# Intervals.icu webhook payloads

Intervals.icu documents its webhooks only briefly. This file records what deliveries actually contain, as seen in Domestique's production logs. Add to it whenever you observe a new event type or field. IDs and values in the examples are placeholders; the shapes and field names are real.

**How to capture more:** in sign-in mode, set `LOG_INTERVALS_WEBHOOKS=true` on the server. Then tick the event types you want in the Intervals.icu app's webhook settings and watch `fly logs -a domestique | grep IntervalsWebhook`. Each event is logged as a field summary, plus its full JSON (cut at 16 KB). Domestique answers every delivery with 200 and ignores types it doesn't handle, so ticking extra types is safe.

**Domestique handles** `ACTIVITY_UPLOADED` (stamps the Stride plan's intervals and starts upload routines), `ACTIVITY_UPDATED` (with `ACTIVITY_UPLOADED`, copies RPE and feel to Stride), `SPORT_SETTINGS_UPDATED` (syncs thresholds with Stride) and `APP_SCOPE_CHANGED` (drops the athlete's cached tools). See `src/http/app.ts` and `src/webhooks/intervals.ts`.

## Delivery envelope

```json
{ "secret": "<the app's webhook secret>", "events": [ { "athlete_id": "i123456", "type": "…", "timestamp": "2026-12-14T14:05:13.266+00:00", … } ] }
```

- The secret travels in the body. No header signs the delivery.
- `athlete_id` can arrive as a number, so the handler turns it into a string.
- Each event observed so far came in a delivery of its own, one event per `events` array.
- Nothing marks which fields changed. Events carry the whole current object, or a whole list of them.

## Events

### `ACTIVITY_UPLOADED`

**Observed:** 2026-12-13, a Zwift run (`source: ZWIFT`). It arrived about 1 s after the activity's `created` time.

`activity` is close to the full activity object, with 89 fields:

```json
{ "athlete_id": "i123456", "type": "ACTIVITY_UPLOADED", "timestamp": "2026-12-14T00:53:12.965+00:00",
  "activity": { "id": "i1000001", "name": "Zwift - Morning run in Watopia", "type": "VirtualRun",
                "source": "ZWIFT", "external_id": "1234567890123456789", "device_name": "ZWIFT",
                "start_date": "2026-12-14T00:22:49Z", "start_date_local": "2026-12-13T17:22:49",
                "created": "2026-12-14T00:53:11.897+00:00", "icu_training_load": 30, "icu_ctl": 70.1, "icu_atl": 85.2, … } }
```

All the `activity` keys seen:

`CarbIntakeRate`, `analyzed`, `athlete_max_hr`, `average_altitude`, `average_cadence`, `average_heartrate`, `average_speed`, `average_step_length`, `average_stride`, `calories`, `commute`, `created`, `device_name`, `distance`, `elapsed_time`, `external_id`, `file_sport_index`, `file_type`, `gap`, `gap_model`, `gap_zone_times`, `group`, `has_heartrate`, `has_segments`, `has_weather`, `hr_load`, `hr_load_type`, `icu_athlete_id`, `icu_atl`, `icu_cooldown_time`, `icu_ctl`, `icu_distance`, `icu_ftp`, `icu_hr_zone_times`, `icu_hr_zones`, `icu_ignore_hr`, `icu_ignore_power`, `icu_ignore_time`, `icu_intensity`, `icu_lap_count`, `icu_median_time_delta`, `icu_power_zones`, `icu_recording_time`, `icu_resting_hr`, `icu_rolling_ftp`, `icu_rolling_ftp_delta`, `icu_rolling_p_max`, `icu_rolling_w_prime`, `icu_sweet_spot_max`, `icu_sweet_spot_min`, `icu_sync_date`, `icu_training_load`, `icu_training_load_data`, `icu_warmup_time`, `icu_weight`, `id`, `ignore_pace`, `ignore_velocity`, `interval_summary`, `lthr`, `max_altitude`, `max_heartrate`, `max_speed`, `min_altitude`, `moving_time`, `name`, `p30s_exponent`, `pace`, `pace_load`, `pace_load_type`, `pace_zone_times`, `pace_zones`, `polarization_index`, `race`, `route_id`, `skyline_chart_bytes`, `source`, `start_date`, `start_date_local`, `stream_types`, `threshold_pace`, `tiz_order`, `total_elevation_gain`, `total_elevation_loss`, `trainer`, `trimp`, `type`, `use_elevation_correction`, `use_gap_zone_times`.

**Not sent for Strava activities.** The Intervals.icu webhook settings say so, and Strava imports arrive as stubs with no data.

### `ACTIVITY_UPDATED`

**Observed:** 2026-12-14, after editing a Zwift run's RPE, feel and carbs on the web.

`activity` has the same shape as `ACTIVITY_UPLOADED`'s, read after the change, so it carries the activity's current RPE and feel. Each save fired its own event: two edits 4 s apart arrived as two events, differing only in the field changed (`carbs_ingested` 1, then 0). Nothing marks what changed.

```json
{ "athlete_id": "i123456", "type": "ACTIVITY_UPDATED", "timestamp": "2026-12-14T22:09:22.423+00:00",
  "activity": { "id": "i1000001", "type": "VirtualRun", "start_date_local": "2026-12-13T17:22:49",
                "icu_rpe": 3, "feel": 1, "session_rpe": 91, "carbs_ingested": 1, … } }
```

Keys seen here but not in the `ACTIVITY_UPLOADED` above, most likely because they had no value yet at upload: `carbs_ingested`, `feel`, `gear`, `icu_chat_id`, `icu_rpe`, `session_rpe`, `strava_id`, and custom activity fields such as `WhoopWorkoutStrain`.

### `FITNESS_UPDATED`

**Observed:** 2026-12-13, about 2 s after the `ACTIVITY_UPLOADED` above. It didn't fire after an FTP change.

`records` holds one fitness record per day. That delivery had 26: every day from the activity's date for about two weeks, then a separate run of ten days about two months later. It's not clear why the second range was there. The first record is the activity's day, with its load.

```json
{ "athlete_id": "i123456", "type": "FITNESS_UPDATED", "timestamp": "2026-12-14T00:53:14.959+00:00",
  "records": [ { "id": "2026-12-13", "ctl": 70.1, "atl": 85.2, "rampRate": 4.5, "ctlLoad": 120, "atlLoad": 120,
                 "sportInfo": [ { "type": "Ride", "eftp": 250.0, "wPrime": 20000.0, "pMax": 700.0 },
                                { "type": "Run", "eftp": 340.0, "wPrime": 28000.0, "pMax": 800.0 } ],
                 "updated": "2026-12-14T00:53:12.957+00:00" }, … ] }
```

The records name no activity. Whether a Strava stub triggers this event is still untested; it matters for the Garmin FIT bridge (#152).

### `WELLNESS_UPDATED`

**Observed:** 2026-12-14, after a weight edit on the web.

`records` held one entry: the day's whole wellness record, not only the field that changed. That covers the fitness fields (same shape as `FITNESS_UPDATED`), the wellness values and the custom fields under their own codes. Fields without a value are left out.

```json
{ "athlete_id": "i123456", "type": "WELLNESS_UPDATED", "timestamp": "2026-12-14T14:05:13.266+00:00",
  "records": [ { "id": "2026-12-14", "ctl": 68.7, "atl": 76.0, "rampRate": 4.4, "ctlLoad": 0, "atlLoad": 0,
                 "sportInfo": [ … ], "updated": "2026-12-14T14:05:11.263+00:00",
                 "weight": 70.5, "restingHR": 48, "hrv": 60, "steps": 1200, "tempWeight": false, "tempRestingHR": false,
                 "WhoopStrain": 4.2, "WhoopRecovery": 70, "WhoopSleepPerformance": 85 } ] }
```

The Whoop sync writes wellness several times a day, so expect this event after each of those writes as well. Anything built on this event has to ignore Domestique's own writes.

### `SPORT_SETTINGS_UPDATED`

**Observed:** 2026-12-14, after a change to the cycling FTP.

`sportSettings` holds all of the athlete's sport profiles: six in the delivery seen (one each for Ride, Run, Swim, Rowing, VirtualSki and Other), each a complete `SportSettings` object of about 55 fields. Nothing marks which profile changed. Only the changed profile's `updated` timestamp was recent.

```json
{ "athlete_id": "i123456", "type": "SPORT_SETTINGS_UPDATED", "timestamp": "2026-12-14T13:49:45.265+00:00",
  "sportSettings": [ { "id": 100001, "types": ["Ride", "VirtualRide", "MountainBikeRide", "GravelRide", "TrackRide", "Cyclocross"],
                       "ftp": 250, "indoor_ftp": 250, "lthr": 165, "max_hr": 185, "updated": "2026-12-14T13:49:45.236+00:00",
                       "power_zones": […], "hr_zones": […], … }, … ] }
```

Keys seen on each profile: `activity_charts`, `activity_field_ids`, `athlete_id`, `best_effort_distances`, `cho_used_calc`, `cooldown_time`, `created`, `custom_field_ids`, `custom_field_values`, `custom_zones_ids`, `display`, `eFTPSupported`, `elevation_correction`, `extract_workouts`, `ftp`, `ftp_est_min_secs`, `gap_model`, `hr_load_type`, `hr_zone_names`, `hr_zones`, `hrrc_min_percent`, `id`, `ignore_velocity`, `indoor_ftp`, `interval_display`, `keep_all_laps_for_power_intervals`, `load_order`, `lthr`, `max_hr`, `mmp_model`, `other`, `p30s_exponent`, `pace_curve_start`, `pace_load_type`, `power_intervals_start_locked`, `power_spike_threshold`, `power_zone_names`, `power_zones`, `sft_duration`, `sft_max_cv_percent`, `sft_max_start_secs`, `sft_prompt_tte`, `sft_target_percent`, `sft_tolerance_percent`, `sft_type`, `show_pauses`, `sweet_spot_max`, `sweet_spot_min`, `tiz_order`, `types`, `update_activity_name_from_workout`, `updated`, `use_distance_for_intervals`, `use_gap_zone_times`, `use_laps_for_power_intervals`, `warmup_time`, `workout_order`.

### `CALENDAR_UPDATED`

**Observed:** 2026-12-14, after a note was added on the web.

`events` holds the full created or changed events, and `deleted_events` was empty. It is presumably how deletions arrive, but that's untested.

```json
{ "athlete_id": "i123456", "type": "CALENDAR_UPDATED", "timestamp": "2026-12-14T14:02:40.625+00:00",
  "events": [ { "id": 200000001, "uid": "00000000-0000-0000-0000-000000000000", "calendar_id": 1, "athlete_id": "i123456",
                "category": "NOTE", "name": "FTP test", "description": "New FTP",
                "start_date_local": "2026-12-14T00:00:00", "end_date_local": "2026-12-15T00:00:00",
                "indoor": false, "updated": "2026-12-14T14:02:38.621+00:00", "not_on_fitness_chart": false,
                "show_as_note": false, "show_on_ctl_line": false, "for_week": false, "athlete_cannot_edit": false,
                "hide_from_athlete": false, "structure_read_only": false, "created_by_id": "i123456",
                "entered": false, "training_availability": "NORMAL" } ],
  "deleted_events": [] }
```

### `APP_SCOPE_CHANGED`

Sent when the athlete changes or removes Domestique's access in Intervals.icu. Its payload hasn't been captured yet.

## Not yet observed

Any other event type in the Intervals.icu app's webhook settings, and the payload of `APP_SCOPE_CHANGED`. When you capture one, add a section above.
