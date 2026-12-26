// default_member_permissions '0' hides a command from everyone but server
// admins until an admin grants access under Server Settings > Integrations.
export const LOG_CHALLENGES_COMMAND = {
  name: 'Log Challenges',
  type: 3, // Message context menu
  default_member_permissions: '0',
  contexts: [0], // Guild only
};

export const WEEKLY_LEADERBOARD_COMMAND = {
  name: 'weekly-leaderboard',
  description: 'Show the Weekly Challenge leaderboard.',
  default_member_permissions: '0',
  contexts: [0],
  options: [
    {
      name: 'post',
      description: 'Post in this channel for everyone to see.',
      type: 5, // Boolean
      required: false,
    },
    {
      name: 'season',
      description: 'Season number (defaults to the current season).',
      type: 3, // String
      required: false,
    },
  ],
};

export const WEEKLY_COMMANDS = [
  LOG_CHALLENGES_COMMAND,
  WEEKLY_LEADERBOARD_COMMAND,
];
