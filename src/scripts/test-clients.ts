#!/usr/bin/env tsx
/**
 * Test script to verify API client integrations
 * Run with: npm run test:clients
 */

import { WhoopClient } from '../clients/whoop.js';
import { IntervalsClient } from '../clients/intervals.js';
import { TrainerRoadClient } from '../clients/trainerroad.js';

async function testWhoop() {
  console.log('\n🏋️  Testing Whoop API...\n');

  const clientId = process.env.WHOOP_CLIENT_ID;
  const clientSecret = process.env.WHOOP_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.log('   ⏭️  Skipped: WHOOP_CLIENT_ID or WHOOP_CLIENT_SECRET not set');
    return;
  }

  try {
    // The owner's tokens, loaded from Redis (from npm run whoop:auth, or
    // linked on the settings page).
    const client = new WhoopClient({
      clientId,
      clientSecret,
    });

    // Test today's recovery
    console.log('   Fetching today\'s recovery...');
    const { sleep, recovery } = await client.getTodayRecovery();
    if (recovery && sleep) {
      console.log(`   ✅ Recovery score: ${recovery.recovery_score}`);
      console.log(`      HRV: ${recovery.hrv_rmssd}`);
      console.log(`      RHR: ${recovery.resting_heart_rate}`);
      console.log(`      Sleep: ${sleep.sleep_summary.total_in_bed_time}`);
    } else {
      console.log('   ⚠️  No recovery data for today');
    }

    // Test recent strain
    const today = new Date().toISOString().split('T')[0];
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    console.log('\n   Fetching recent strain data...');
    const strain = await client.getStrainData(weekAgo, today);
    console.log(`   ✅ Found ${strain.length} days of strain data`);
    if (strain.length > 0) {
      const latest = strain[strain.length - 1];
      console.log(`      Latest strain: ${latest.strain_score.toFixed(1)}`);
      console.log(`      Activities: ${latest.activities.length}`);
    }

  } catch (error) {
    console.error('   ❌ Whoop error:', error instanceof Error ? error.message : error);
  }
}

async function testIntervals() {
  console.log('\n🚴 Testing Intervals.icu API...\n');

  // The API key (single-user mode), or an OAuth access token supplied by the
  // operator for this run (sign-in mode).
  const apiKey = process.env.INTERVALS_API_KEY;
  const accessToken = process.env.INTERVALS_ACCESS_TOKEN;
  const athleteId = process.env.INTERVALS_ATHLETE_ID;

  if ((!apiKey && !accessToken) || !athleteId) {
    console.log('   ⏭️  Skipped: INTERVALS_ATHLETE_ID, and INTERVALS_API_KEY or INTERVALS_ACCESS_TOKEN, not set');
    return;
  }

  try {
    const client = apiKey ? new IntervalsClient({ apiKey, athleteId }) : new IntervalsClient({ accessToken: accessToken!, athleteId });

    // Test recent activities
    const today = new Date().toISOString().split('T')[0];
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    console.log('   Fetching recent activities...');
    const activities = await client.getActivities(weekAgo, today);
    console.log(`   ✅ Found ${activities.length} activities`);
    if (activities.length > 0) {
      const latest = activities[0];
      console.log(`      Latest: ${latest.name || latest.activity_type}`);
      console.log(`      Duration: ${latest.duration}`);
      if (latest.tss) console.log(`      TSS: ${latest.tss}`);
    }

    // Test fitness data
    console.log('\n   Fetching fitness metrics...');
    const fitness = await client.getFitnessMetrics(weekAgo, today);
    console.log(`   ✅ Found ${fitness.length} days of fitness data`);
    if (fitness.length > 0) {
      const latest = fitness[fitness.length - 1];
      console.log(`      CTL (Fitness): ${latest.ctl.toFixed(1)}`);
      console.log(`      ATL (Fatigue): ${latest.atl.toFixed(1)}`);
      console.log(`      TSB (Form): ${latest.tsb.toFixed(1)}`);
    }

  } catch (error) {
    console.error('   ❌ Intervals.icu error:', error instanceof Error ? error.message : error);
  }
}

async function testTrainerRoad() {
  console.log('\n📅 Testing TrainerRoad Calendar...\n');

  const calendarUrl = process.env.TRAINERROAD_CALENDAR_URL;

  if (!calendarUrl) {
    console.log('   ⏭️  Skipped: TRAINERROAD_CALENDAR_URL not set');
    return;
  }

  try {
    const client = new TrainerRoadClient({ calendarUrl });

    // Test upcoming workouts
    console.log('   Fetching upcoming workouts...');
    const workouts = await client.getUpcomingWorkouts(7);
    console.log(`   ✅ Found ${workouts.length} workouts in next 7 days`);

    for (const workout of workouts.slice(0, 3)) {
      const date = new Date(workout.scheduled_for).toLocaleDateString();
      console.log(`      ${date}: ${workout.name}`);
      if (workout.sport) console.log(`         Sport: ${workout.sport}`);
      if (workout.expected_duration) console.log(`         Duration: ${workout.expected_duration}`);
      if (workout.expected_tss) console.log(`         TSS: ${workout.expected_tss}`);
    }

  } catch (error) {
    console.error('   ❌ TrainerRoad error:', error instanceof Error ? error.message : error);
  }
}

async function main() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║     Domestique Client Integration      ║');
  console.log('╚════════════════════════════════════════╝');

  await testWhoop();
  await testIntervals();
  await testTrainerRoad();

  console.log('\n✨ Done!\n');
  process.exit(0);
}

main().catch((error) => {
  console.error('Unexpected error:', error);
  process.exit(1);
});
