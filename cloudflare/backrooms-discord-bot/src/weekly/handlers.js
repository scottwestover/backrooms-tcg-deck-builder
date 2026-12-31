import {
  InteractionResponseFlags,
  InteractionResponseType,
  InteractionType,
  MessageComponentTypes,
} from 'discord-interactions';
import weekly from '../../data/weekly-challenges.json' with { type: 'json' };
import {
  createLevelUpEmbed,
  getDiscordUserId,
  sendDiscordMessage,
} from '../lib/discord.js';
import {
  LOG_CHALLENGES_COMMAND,
  WEEKLY_LEADERBOARD_COMMAND,
} from './commands.js';
import { getSubmission, listSubmissions, saveSubmission } from './storage.js';

const API = 'https://discord.com/api/v10';
const PREFIX = 'wc:';
const MAX_MESSAGE_LENGTH = 2000;
const NO_PINGS = { parse: [] };

export function isWeeklyInteraction(interaction) {
  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    return [
      LOG_CHALLENGES_COMMAND.name,
      WEEKLY_LEADERBOARD_COMMAND.name,
    ].includes(interaction.data.name);
  }
  return (
    interaction.type === InteractionType.MESSAGE_COMPONENT &&
    interaction.data.custom_id.startsWith(PREFIX)
  );
}

// Fails closed: with either variable unset, nobody has access
function isAllowed(interaction, env) {
  const admins = (env.WEEKLY_ADMIN_IDS || '').split(',').map((id) => id.trim());
  return (
    Boolean(env.SUPPORTED_DISCORD_SERVER_ID) &&
    interaction.guild_id === env.SUPPORTED_DISCORD_SERVER_ID &&
    admins.includes(getDiscordUserId(interaction))
  );
}

const ephemeral = (content) => ({
  type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
  data: { content, flags: InteractionResponseFlags.EPHEMERAL },
});

const findSeason = (id) => weekly.seasons.find((s) => s.id === id);

/**
 * Discord requires a reply within 3 seconds, so acknowledge now and edit the
 * reply once the slower work is done.
 */
function defer(interaction, env, ctx, type, flags, work) {
  const webhook = `${API}/webhooks/${env.DISCORD_APPLICATION_ID}/${interaction.token}`;
  const send = async (url, method, body) => {
    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed_mentions: NO_PINGS, ...body }),
    });
    if (!response.ok) {
      console.error('Discord reply failed:', await response.text());
    }
  };
  const reply = {
    edit: (body) => send(`${webhook}/messages/@original`, 'PATCH', body),
    followUp: (body) => send(webhook, 'POST', body),
  };

  ctx.waitUntil(
    work(reply).catch(async (error) => {
      console.error('Weekly challenge error:', error);
      const message = 'Something went wrong, please try again.';
      // Keep the checklist in place if saving failed
      await (type === InteractionResponseType.DEFERRED_UPDATE_MESSAGE
        ? reply.followUp({
            content: message,
            flags: InteractionResponseFlags.EPHEMERAL,
          })
        : reply.edit({ content: message }));
    }),
  );

  return { type, data: { flags } };
}

async function buildChecklist(season, week, userId, messageId, env, notice) {
  // No week chosen yet: only the week dropdown is shown
  const submission =
    week && (await getSubmission(season.id, week.week, userId, env));
  const completed = submission?.challengeIds || [];
  const components = [];

  if (season.weeks.length > 1) {
    components.push({
      type: MessageComponentTypes.ACTION_ROW,
      components: [
        {
          type: MessageComponentTypes.STRING_SELECT,
          custom_id: `${PREFIX}week:${season.id}:${userId}:${messageId}`,
          placeholder: 'Select a week...',
          options: season.weeks.slice(-25).map((w) => ({
            label: `Week ${w.week}: ${w.name}`,
            value: String(w.week),
            default: w.week === week?.week,
          })),
        },
      ],
    });
  }

  if (!week) {
    return {
      content: `**${season.name}**\nPlayer: <@${userId}>\nWhich week is this for?`,
      components,
    };
  }

  components.push({
    type: MessageComponentTypes.ACTION_ROW,
    components: [
      {
        type: MessageComponentTypes.STRING_SELECT,
        custom_id: `${PREFIX}log:${season.id}:${week.week}:${userId}:${messageId}`,
        placeholder: 'Select completed challenges...',
        min_values: 0, // Allows clearing a mistaken entry
        max_values: week.challenges.length,
        options: week.challenges.map((c) => ({
          label: c.name,
          value: c.id,
          description: `${c.points} point, ${c.xp} XP`,
          default: completed.includes(c.id),
        })),
      },
    ],
  });

  const status = submission
    ? `Logged: ${submission.points} point(s).`
    : 'Not logged yet.';

  return {
    content: [
      `**${season.name}, Week ${week.week}: ${week.name}**`,
      `Player: <@${userId}>`,
      notice || status,
    ].join('\n'),
    components,
  };
}

async function getUsername(userId, env) {
  const response = await fetch(`${API}/users/${userId}`, {
    headers: { Authorization: `Bot ${env.DISCORD_TOKEN}` },
  });
  if (!response.ok) return 'Wanderer';
  const user = await response.json();
  return user.global_name || user.username;
}

function handleLogCommand(interaction, env, ctx) {
  const { target_id: messageId, resolved } = interaction.data;
  const { author } = resolved.messages[messageId];
  if (author.bot) return ephemeral('That message was posted by a bot.');

  const season = findSeason(weekly.currentSeason);
  // With several weeks, the reviewer picks one first
  const week = season.weeks.length === 1 ? season.weeks[0] : null;

  return defer(
    interaction,
    env,
    ctx,
    InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    InteractionResponseFlags.EPHEMERAL,
    async (reply) =>
      reply.edit(await buildChecklist(season, week, author.id, messageId, env)),
  );
}

function handleComponent(interaction, env, ctx) {
  const { custom_id: customId, values } = interaction.data;
  const [, action, seasonId, ...rest] = customId.split(':');
  const weekNumber = Number(action === 'week' ? values[0] : rest.shift());
  const [userId, messageId] = rest;
  const season = findSeason(seasonId);
  const week = season?.weeks.find((w) => w.week === weekNumber);
  if (!week) return ephemeral('That week no longer exists.');

  return defer(
    interaction,
    env,
    ctx,
    InteractionResponseType.DEFERRED_UPDATE_MESSAGE,
    undefined,
    async (reply) => {
      let notice;
      if (action === 'log') {
        const chosen = week.challenges.filter((c) => values.includes(c.id));
        const points = chosen.reduce((sum, c) => sum + c.points, 0);
        const result = await saveSubmission(
          {
            season: season.id,
            week: week.week,
            userId,
            challengeIds: chosen.map((c) => c.id),
            points,
            xpAwarded: chosen.reduce((sum, c) => sum + c.xp, 0),
            messageUrl: `https://discord.com/channels/${interaction.guild_id}/${interaction.channel_id}/${messageId}`,
            loggedBy: getDiscordUserId(interaction),
            updatedAt: new Date(),
          },
          await getUsername(userId, env),
          env,
        );

        const sign = result.xpDelta >= 0 ? '+' : '';
        notice = `✅ Saved: ${points} point(s), ${sign}${result.xpDelta} XP.`;

        if (result.leveledUp && env.ANNOUNCEMENT_CHANNEL_ID) {
          await sendDiscordMessage(
            env.ANNOUNCEMENT_CHANNEL_ID,
            createLevelUpEmbed(result.username, result.level, result.totalXp),
            env,
          );
        }
      }
      await reply.edit(
        await buildChecklist(season, week, userId, messageId, env, notice),
      );
    },
  );
}

export function formatLeaderboard(season, submissions) {
  const totals = new Map();
  for (const { userId, points } of submissions) {
    totals.set(userId, (totals.get(userId) || 0) + points);
  }
  const lines = [...totals]
    .filter(([, points]) => points > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([userId, points]) => `<@${userId}> – ${points} Points`);

  if (!lines.length) return [`No results logged for ${season.name} yet.`];

  // Split into chunks that fit in a Discord message
  const messages = [`🏆 ${season.name} Leaderboard 🏆`];
  for (const line of lines) {
    const combined = `${messages.at(-1)}\n${line}`;
    if (combined.length > MAX_MESSAGE_LENGTH) messages.push(line);
    else messages[messages.length - 1] = combined;
  }
  return messages;
}

function handleLeaderboard(interaction, env, ctx) {
  const option = (name) =>
    interaction.data.options?.find((o) => o.name === name)?.value;
  const season = findSeason(option('season') || weekly.currentSeason);
  if (!season) return ephemeral('Season not found.');
  const flags = option('post') ? undefined : InteractionResponseFlags.EPHEMERAL;

  return defer(
    interaction,
    env,
    ctx,
    InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    flags,
    async (reply) => {
      const [first, ...others] = formatLeaderboard(
        season,
        await listSubmissions(season.id, env),
      );
      await reply.edit({ content: first });
      for (const content of others) {
        await reply.followUp({ content, flags });
      }
    },
  );
}

export function handleWeekly(interaction, env, ctx) {
  if (!isAllowed(interaction, env)) {
    return ephemeral('You don’t have access to this.');
  }
  if (interaction.type === InteractionType.MESSAGE_COMPONENT) {
    return handleComponent(interaction, env, ctx);
  }
  return interaction.data.name === LOG_CHALLENGES_COMMAND.name
    ? handleLogCommand(interaction, env, ctx)
    : handleLeaderboard(interaction, env, ctx);
}
