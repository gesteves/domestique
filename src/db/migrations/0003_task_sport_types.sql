-- Upload tasks now pick Intervals.icu activity types (users/activity-types.ts),
-- not Domestique's broad sports. Each saved sport becomes every type of its
-- family: "Cycling" becomes Ride, VirtualRide, GravelRide and the rest. The
-- mapping is frozen here, as it was when this ran. Whoop tasks keep "[]".
UPDATE `routine`
SET `sports` = (
  SELECT json_group_array(`map`.`column2`)
  FROM (
    SELECT `column2` FROM (VALUES
  ('Cycling', 'Ride', 0),
  ('Cycling', 'VirtualRide', 1),
  ('Cycling', 'GravelRide', 2),
  ('Cycling', 'MountainBikeRide', 3),
  ('Cycling', 'EBikeRide', 4),
  ('Cycling', 'EMountainBikeRide', 5),
  ('Cycling', 'TrackRide', 6),
  ('Cycling', 'Cyclocross', 7),
  ('Cycling', 'Velomobile', 8),
  ('Cycling', 'Handcycle', 9),
  ('Running', 'Run', 10),
  ('Running', 'VirtualRun', 11),
  ('Running', 'TrailRun', 12),
  ('Swimming', 'Swim', 13),
  ('Swimming', 'OpenWaterSwim', 14),
  ('Hiking', 'Walk', 15),
  ('Hiking', 'Hike', 16),
  ('Hiking', 'Snowshoe', 17),
  ('Skiing', 'AlpineSki', 18),
  ('Skiing', 'BackcountrySki', 19),
  ('Skiing', 'NordicSki', 20),
  ('Skiing', 'RollerSki', 21),
  ('Skiing', 'VirtualSki', 22),
  ('Skiing', 'Snowboard', 23),
  ('Skiing', 'IceSkate', 24),
  ('Rowing', 'Rowing', 25),
  ('Rowing', 'VirtualRow', 26),
  ('Rowing', 'Canoeing', 27),
  ('Rowing', 'Kayaking', 28),
  ('Rowing', 'StandUpPaddling', 29),
  ('Rowing', 'Surfing', 30),
  ('Rowing', 'Kitesurf', 31),
  ('Rowing', 'Windsurf', 32),
  ('Rowing', 'Sail', 33),
  ('Rowing', 'WaterSport', 34),
  ('Strength', 'WeightTraining', 35),
  ('Strength', 'Workout', 36),
  ('Strength', 'Crossfit', 37),
  ('Strength', 'HighIntensityIntervalTraining', 38),
  ('Strength', 'Elliptical', 39),
  ('Strength', 'StairStepper', 40),
  ('Strength', 'Pilates', 41),
  ('Strength', 'Yoga', 42),
  ('Strength', 'RockClimbing', 43),
  ('Other', 'Tennis', 44),
  ('Other', 'Padel', 45),
  ('Other', 'Pickleball', 46),
  ('Other', 'Badminton', 47),
  ('Other', 'Squash', 48),
  ('Other', 'Racquetball', 49),
  ('Other', 'TableTennis', 50),
  ('Other', 'Golf', 51),
  ('Other', 'Soccer', 52),
  ('Other', 'Hockey', 53),
  ('Other', 'Rugby', 54),
  ('Other', 'InlineSkate', 55),
  ('Other', 'Skateboard', 56),
  ('Other', 'Wheelchair', 57),
  ('Other', 'Transition', 58),
  ('Other', 'Other', 59)
    ) AS `types`
    WHERE `column1` IN (SELECT `value` FROM json_each(`routine`.`sports`))
    ORDER BY `column3`
  ) AS `map`
)
WHERE `trigger` = 'activity_uploaded' AND `sports` IS NOT NULL;
