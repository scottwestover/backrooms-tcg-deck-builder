import weekly from '../../data/weekly-challenges.json' with { type: 'json' };
import {
  firestoreFetch,
  parseFirestoreDocument,
  serializeFirestoreDocument,
} from '../lib/firestore.js';
import { XP_PER_LEVEL } from '../lib/gamification.js';

const MAX_ATTEMPTS = 3;

const submissionPath = (season, week, userId) =>
  `weeklySeasons/${season}/submissions/${week}_${userId}`;

async function getRawDocument(path, env) {
  const response = await firestoreFetch(path, {}, env);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to read ${path}: ${await response.text()}`);
  }
  return response.json();
}

export async function getSubmission(season, week, userId, env) {
  const doc = await getRawDocument(submissionPath(season, week, userId), env);
  return parseFirestoreDocument(doc);
}

// Only write if the document is unchanged since we read it
const precondition = (doc) =>
  doc ? { updateTime: doc.updateTime } : { exists: false };

// Every place a player's submission could be, across all seasons and weeks
const allSubmissionPaths = (userId) =>
  weekly.seasons.flatMap((s) =>
    s.weeks.map((w) => submissionPath(s.id, w.week, userId)),
  );

// Reads several documents at the same point in time. Missing ones are left out.
async function getRawDocuments(paths, root, env) {
  const response = await firestoreFetch(
    ':batchGet',
    {
      method: 'POST',
      body: JSON.stringify({ documents: paths.map((p) => `${root}/${p}`) }),
    },
    env,
  );
  if (!response.ok) {
    throw new Error(`Failed to read documents: ${await response.text()}`);
  }
  const results = await response.json();
  return new Map(
    results
      .filter((r) => r.found)
      .map((r) => [r.found.name.slice(root.length + 1), r.found]),
  );
}

const sumXp = (docs) =>
  docs.reduce(
    (sum, doc) => sum + (parseFirestoreDocument(doc)?.xpAwarded || 0),
    0,
  );

/**
 * Saves a submission and recalculates the player's weekly XP from all of their
 * submissions, in one atomic commit. Retries if a document changed meanwhile.
 *
 * The user's `weeklyXp` records how much of `totalXp` came from Weekly
 * Challenges, so deleted or edited submissions are corrected on the next save.
 */
export async function saveSubmission(submission, username, env) {
  const { season, week, userId, xpAwarded } = submission;
  const { project_id: projectId } = JSON.parse(env.FIRESTORE_SA_JSON);
  const root = `projects/${projectId}/databases/(default)/documents`;
  const subPath = submissionPath(season, week, userId);
  const userPath = `discordUsers/${userId}`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const docs = await getRawDocuments(
      [userPath, ...allSubmissionPaths(userId)],
      root,
      env,
    );
    const subDoc = docs.get(subPath);
    const userDoc = docs.get(userPath);
    docs.delete(userPath);
    const user = parseFirestoreDocument(userDoc);

    // Users saved before `weeklyXp` existed: use what their submissions awarded
    const previousWeeklyXp = user?.weeklyXp ?? sumXp([...docs.values()]);
    docs.delete(subPath);
    const weeklyXp = sumXp([...docs.values()]) + xpAwarded;
    const xpDelta = weeklyXp - previousWeeklyXp;
    const totalXp = Math.max(0, (user?.totalXp || 0) + xpDelta);
    const level = Math.floor(totalXp / XP_PER_LEVEL);

    const writes = [
      {
        update: {
          name: `${root}/${subPath}`,
          ...serializeFirestoreDocument(submission),
        },
        currentDocument: precondition(subDoc),
      },
    ];

    if (userDoc || weeklyXp > 0) {
      const userData = userDoc
        ? { totalXp, level, weeklyXp }
        : { username, totalXp, level, weeklyXp, trials: {}, version: 1 };
      writes.push({
        update: {
          name: `${root}/${userPath}`,
          ...serializeFirestoreDocument(userData),
        },
        // For existing users, touch only XP fields, never trial progress
        ...(userDoc && {
          updateMask: { fieldPaths: ['totalXp', 'level', 'weeklyXp'] },
        }),
        currentDocument: precondition(userDoc),
      });
    }

    const response = await firestoreFetch(
      ':commit',
      { method: 'POST', body: JSON.stringify({ writes }) },
      env,
    );

    if (response.ok) {
      return {
        xpDelta,
        totalXp,
        level,
        leveledUp: level > (user?.level || 0),
        username: user?.username || username,
      };
    }

    const error = await response.text();
    const isConflict =
      response.status === 409 || error.includes('FAILED_PRECONDITION');
    if (!isConflict || attempt === MAX_ATTEMPTS) {
      throw new Error(`Failed to save submission: ${error}`);
    }
  }
}

export async function listSubmissions(season, env) {
  const submissions = [];
  let pageToken = '';

  do {
    const query = `?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const response = await firestoreFetch(
      `weeklySeasons/${season}/submissions${query}`,
      {},
      env,
    );
    if (!response.ok) {
      throw new Error(`Failed to list submissions: ${await response.text()}`);
    }
    const data = await response.json();
    submissions.push(...(data.documents || []).map(parseFirestoreDocument));
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return submissions;
}
