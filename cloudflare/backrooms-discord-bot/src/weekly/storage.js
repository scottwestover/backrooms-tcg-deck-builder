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

/**
 * Saves a submission and applies the XP difference to the player, in one atomic
 * commit. Retries if either document changed in the meantime.
 */
export async function saveSubmission(submission, username, env) {
  const { season, week, userId, xpAwarded } = submission;
  const { project_id: projectId } = JSON.parse(env.FIRESTORE_SA_JSON);
  const root = `projects/${projectId}/databases/(default)/documents`;
  const subPath = submissionPath(season, week, userId);
  const userPath = `discordUsers/${userId}`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const [subDoc, userDoc] = await Promise.all([
      getRawDocument(subPath, env),
      getRawDocument(userPath, env),
    ]);
    const previousXp = parseFirestoreDocument(subDoc)?.xpAwarded || 0;
    const user = parseFirestoreDocument(userDoc);
    const xpDelta = xpAwarded - previousXp;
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

    if (xpDelta !== 0) {
      const userData = userDoc
        ? { totalXp, level }
        : { username, totalXp, level, trials: {}, version: 1 };
      writes.push({
        update: {
          name: `${root}/${userPath}`,
          ...serializeFirestoreDocument(userData),
        },
        // For existing users, touch only XP and level, never trial progress
        ...(userDoc && { updateMask: { fieldPaths: ['totalXp', 'level'] } }),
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
