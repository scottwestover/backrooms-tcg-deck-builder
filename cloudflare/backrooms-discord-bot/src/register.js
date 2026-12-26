import {
  INVITE_COMMAND,
  DECK_RANDOM_COMMAND,
  COMPLETE_TRIAL_COMMAND,
  PROFILE_COMMAND,
  LIST_SCENARIOS_COMMAND,
  SCENARIO_CHALLENGES_COMMAND,
  HELP_COMMAND,
  GETTING_STARTED_COMMAND,
} from './commands.js';
import { WEEKLY_COMMANDS } from './weekly/commands.js';
import dotenv from 'dotenv';
import process from 'node:process';

/**
 * This file is meant to be run from the command line, and is not used by the
 * application server.  It's allowed to use node.js primitives, and only needs
 * to be run once.
 */

dotenv.config({ path: '.dev.vars' });

const token = process.env.DISCORD_TOKEN;
const applicationId = process.env.DISCORD_APPLICATION_ID;

if (!token) {
  throw new Error('The DISCORD_TOKEN environment variable is required.');
}
if (!applicationId) {
  throw new Error(
    'The DISCORD_APPLICATION_ID environment variable is required.',
  );
}

/**
 * Register all commands globally.  This can take o(minutes), so wait until
 * you're sure these are the commands you want.
 */
const url = `https://discord.com/api/v10/applications/${applicationId}/commands`;

const response = await fetch(url, {
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bot ${token}`,
  },
  method: 'PUT',
  body: JSON.stringify([
    DECK_RANDOM_COMMAND,
    INVITE_COMMAND,
    COMPLETE_TRIAL_COMMAND,
    PROFILE_COMMAND,
    LIST_SCENARIOS_COMMAND,
    SCENARIO_CHALLENGES_COMMAND,
    HELP_COMMAND,
    GETTING_STARTED_COMMAND,
  ]),
});

if (response.ok) {
  console.log('Registered all commands');
  const data = await response.json();
  console.log(JSON.stringify(data, null, 2));
} else {
  console.error('Error registering commands');
  let errorText = `Error registering commands \n ${response.url}: ${response.status} ${response.statusText}`;
  try {
    const error = await response.text();
    if (error) {
      errorText = `${errorText} \n\n ${error}`;
    }
  } catch (err) {
    console.error('Error reading body from request:', err);
  }
  console.error(errorText);
}

/**
 * Weekly Challenge commands are for staff only, so they are registered to the
 * supported server instead of globally.
 */
const guildId = process.env.SUPPORTED_DISCORD_SERVER_ID;

if (guildId) {
  const guildResponse = await fetch(
    `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`,
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bot ${token}`,
      },
      method: 'PUT',
      body: JSON.stringify(WEEKLY_COMMANDS),
    },
  );

  if (guildResponse.ok) {
    console.log('Registered weekly challenge commands');
  } else {
    console.error(
      `Error registering weekly challenge commands: ${guildResponse.status} ${await guildResponse.text()}`,
    );
  }
} else {
  console.log(
    'SUPPORTED_DISCORD_SERVER_ID is not set, skipping weekly challenge commands',
  );
}
