/**
 * Rebuilds a player's XP and level from their saved records.
 *
 *   node scripts/recalculate-xp.js <discordUserId>           (preview only)
 *   node scripts/recalculate-xp.js <discordUserId> --write   (save)
 */
import dotenv from 'dotenv';
import trials from '../data/wander-trials.json' with { type: 'json' };
import weekly from '../data/weekly-challenges.json' with { type: 'json' };
import {
  firestoreFetch,
  getDiscordUser,
  serializeFirestoreDocument,
} from '../src/lib/firestore.js';
import {
  FULL_COMPLETION_BONUS,
  SCENARIO_PARTICIPATION_BONUS,
  XP_PER_LEVEL,
} from '../src/lib/gamification.js';
import { getSubmission } from '../src/weekly/storage.js';

dotenv.config({ path: '.dev.vars' });
const env = process.env;

const [userId, flag] = process.argv.slice(2);
if (!userId) {
  throw new Error('Usage: node scripts/recalculate-xp.js <userId> [--write]');
}

const user = await getDiscordUser(userId, env);
if (!user) throw new Error(`No record for user ${userId}`);

let trialXp = 0;
for (const [trialId, progress] of Object.entries(user.trials || {})) {
  const trial = trials.find((t) => t.id === trialId);
  if (!trial) throw new Error(`Unknown trial ${trialId}, nothing changed`);
  for (const challenge of trial.challenges) {
    if (progress.completedChallenges?.includes(challenge.id)) {
      trialXp += challenge.xp;
    }
  }
  if (progress.completedScenario) trialXp += SCENARIO_PARTICIPATION_BONUS;
  if (progress.allChallengesCompleted) trialXp += FULL_COMPLETION_BONUS;
}

let weeklyXp = 0;
for (const season of weekly.seasons) {
  for (const { week } of season.weeks) {
    const submission = await getSubmission(season.id, week, userId, env);
    weeklyXp += submission?.xpAwarded || 0;
  }
}

const totalXp = trialXp + weeklyXp;
const level = Math.floor(totalXp / XP_PER_LEVEL);

console.log(`Project: ${JSON.parse(env.FIRESTORE_SA_JSON).project_id}`);
console.log(`Trials: ${trialXp} XP, Weekly: ${weeklyXp} XP`);
console.table({
  stored: {
    totalXp: user.totalXp,
    level: user.level,
    weeklyXp: user.weeklyXp ?? '(missing)',
  },
  calculated: { totalXp, level, weeklyXp },
});

if (flag !== '--write') {
  console.log('Preview only. Add --write to save.');
} else {
  const mask = ['totalXp', 'level', 'weeklyXp']
    .map((field) => `updateMask.fieldPaths=${field}`)
    .join('&');
  const response = await firestoreFetch(
    // Refuses to save if the record changed since it was read
    `discordUsers/${userId}?${mask}&currentDocument.updateTime=${encodeURIComponent(user.updateTime)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(
        serializeFirestoreDocument({ totalXp, level, weeklyXp }),
      ),
    },
    env,
  );
  if (!response.ok) throw new Error(await response.text());
  console.log('Saved.');
}
