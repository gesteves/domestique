import { validateEnvironment, getConfig } from '../auth/middleware.js';
import { initBugsnag, logInfo, logError } from '../utils/logger.js';
import { getApp } from './app.js';
import { installGracefulShutdown } from './shutdown.js';

/**
 * Process startup: error reporting, environment validation, a summary of the
 * configured integrations, and the routine, Whoop sync and activity location
 * queue sweeps. Exits the process when the environment is invalid, so a
 * misconfigured deploy fails its health check instead of serving errors.
 */
export async function startServer(): Promise<void> {
  try {
    initBugsnag();
    validateEnvironment();

    const config = getConfig();
    logInfo('Startup', 'Starting Domestique MCP Server...');
    logInfo('Startup', `Mode: ${config.auth ? 'sign-in with Intervals.icu' : 'single-user'}`);
    logInfo('Startup', `Owner: Intervals.icu athlete ${config.ownerAthleteId}`);
    logInfo('Startup', `Whoop: ${config.whoop ? 'configured' : 'not configured'}`);
    if (config.single) {
      logInfo('Startup', `TrainerRoad: ${config.single.trainerRoad ? 'configured' : 'not configured'}`);
      logInfo('Startup', `Workout analysis routine: ${config.single.workoutAnalysis ? 'configured' : 'not configured'}`);
    }
    logInfo('Startup', `Google Weather: ${config.googleWeather ? 'configured' : 'not configured'}`);
    logInfo('Startup', `Google Air Quality: ${config.googleAirQuality ? 'configured' : 'not configured'}`);
    logInfo('Startup', `Google Pollen: ${config.googlePollen ? 'configured' : 'not configured'}`);
    logInfo('Startup', `Google Elevation: ${config.googleElevation ? 'configured' : 'not configured'}`);
    logInfo('Startup', `Google Geocoding: ${config.googleGeocoding ? 'configured' : 'not configured'}`);
    logInfo('Startup', `Google Time Zone: ${config.googleTimezone ? 'configured' : 'not configured'}`);
    if (config.auth) {
      logInfo('Startup', `Intervals.icu webhook: ${config.intervalsWebhookSecret ? 'configured' : 'not configured'}`);
    }

    const app = getApp();
    await app.ready();

    const queue = app.routineQueue;
    if (queue) {
      queue.start();
      logInfo('Server', 'Routine queue started');
    }
    if (app.whoopSyncQueue) {
      app.whoopSyncQueue.start();
      logInfo('Server', 'Whoop sync queue started');
    }
    if (app.locationQueue) {
      app.locationQueue.start();
      logInfo('Server', 'Activity location queue started');
    }
    installGracefulShutdown(() =>
      Promise.all([app.routineQueue?.stop(), app.whoopSyncQueue?.stop(), app.locationQueue?.stop()])
    );
    logInfo('Server', `MCP endpoint: http://localhost:${config.port}/mcp`);
  } catch (error) {
    logError('Startup', 'Failed to start server', error);
    process.exit(1);
  }
}
