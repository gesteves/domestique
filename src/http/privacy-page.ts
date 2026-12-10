/** Date shown as "Last updated" on the privacy policy. Bump it whenever the text changes. */
export const PRIVACY_POLICY_UPDATED = 'December 10, 2026';

const REPO_URL = 'https://github.com/gesteves/domestique';

/**
 * Static HTML for GET /privacy: the privacy policy linked from the
 * Intervals.icu OAuth application. It must describe what Domestique actually
 * does, so update it alongside any change to the data it reads, stores, or
 * sends to third parties.
 */
export function renderPrivacyPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Privacy Policy - Domestique</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="min-h-screen bg-gray-100 py-10 px-4">
  <main class="bg-white rounded-lg shadow-lg p-8 max-w-2xl mx-auto text-gray-700 leading-relaxed">
    <h1 class="text-2xl font-semibold text-gray-900 mb-1">Domestique Privacy Policy</h1>
    <p class="text-sm text-gray-500 mb-6">Last updated ${PRIVACY_POLICY_UPDATED}</p>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">What Domestique is</h2>
    <p class="mb-3">
      Domestique is a personal, open-source <a class="text-blue-600 underline" href="${REPO_URL}">project</a>,
      not a commercial service. It is an MCP server that lets AI assistants such as Claude and ChatGPT
      read your training data and act on your behalf. Access is by invitation only: it is used by its
      operator and a small number of invited athletes.
    </p>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">Data Domestique accesses</h2>
    <p class="mb-2">Only for the services you connect:</p>
    <ul class="list-disc pl-6 mb-3 space-y-1">
      <li><strong>Intervals.icu</strong>: your athlete profile and settings, completed activities and their
        streams, wellness data, calendar (planned workouts, notes, races), fitness and performance curves,
        and activity comments.</li>
      <li><strong>Whoop</strong>: recovery, sleep, strain, workouts, and body measurements.</li>
      <li><strong>TrainerRoad</strong>: your private calendar feed (planned workouts, annotations, races).</li>
    </ul>
    <p class="mb-3">
      Domestique writes to your Intervals.icu account (planned workouts, calendar entries, wellness entries,
      activity updates, and comments) only when you ask your AI assistant to, or when you sync TrainerRoad
      workouts.
    </p>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">How it is used</h2>
    <p class="mb-3">
      Your data is used only to answer requests from your own AI assistant and, if you turn it on, to start
      an automated analysis of a newly uploaded workout. It is never sold, used for advertising, or shared
      with other users of Domestique.
    </p>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">What is stored</h2>
    <p class="mb-3">
      Domestique stores your name and Intervals.icu athlete ID, along with the access tokens and settings
      needed to connect your accounts (such as OAuth tokens, encrypted, and your TrainerRoad calendar URL),
      on its server, hosted on Fly.io. Training data is fetched
      when it is needed rather than copied into a database; a small amount of derived data, such as
      training-phase markers and calendar-note categories, is cached so that it does not have to be
      recomputed.
    </p>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">Third parties</h2>
    <ul class="list-disc pl-6 mb-3 space-y-1">
      <li><strong>Your AI assistant</strong> (for example Claude or ChatGPT) receives the data that answers
        your requests, under that provider's own privacy policy.</li>
      <li><strong>Anthropic</strong> receives the text of workouts you ask Domestique to create, and of
        TrainerRoad calendar notes and race descriptions, to convert or categorize them.</li>
      <li><strong>Google Maps Platform</strong> receives locations to look up weather, air quality, pollen,
        elevation, and time zones.</li>
      <li><strong>Bugsnag</strong> receives error reports, which can include details of the failed request.
        Credentials are removed first.</li>
      <li><strong>Fly.io</strong> hosts the server.</li>
    </ul>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">Disconnecting and deletion</h2>
    <p class="mb-3">
      You can revoke Domestique's access at any time from your Intervals.icu settings or your Whoop account.
      Revoking access stops all further reads, writes, and webhooks for your account. To have your stored
      tokens and settings deleted, contact the operator.
    </p>

    <h2 class="text-lg font-semibold text-gray-900 mt-6 mb-2">Contact</h2>
    <p>
      Questions or deletion requests: open an issue at
      <a class="text-blue-600 underline" href="${REPO_URL}/issues">${REPO_URL.replace('https://', '')}/issues</a>.
    </p>
  </main>
</body>
</html>`;
}
