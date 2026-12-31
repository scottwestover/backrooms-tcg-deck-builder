# Weekly Challenges

Separate from Wander Trials. Code is in `src/weekly/`.

## Setup
Set these in `.dev.vars` locally, and with `wrangler secret put` in production:

- `SUPPORTED_DISCORD_SERVER_ID`: the only server where the commands work
- `WEEKLY_ADMIN_IDS`: comma-separated Discord user IDs
- `ANNOUNCEMENT_CHANNEL_ID`: optional, for level-up announcements

Then run `npm run register`. To show the commands to non-admins in the list,
allow them under Server Settings > Integrations.

## Use
- Right-click a submission > Apps > **Log Challenges**, then tick the challenges.
  Run it again to correct an entry.
- `/weekly-leaderboard` shows a private preview; `post:True` posts it.
- XP is recalculated from a player’s submissions each time one is saved, so
  never remove past seasons or weeks from the data file.

## Adding a week
Add it to `data/weekly-challenges.json` and deploy. Keep challenge IDs unique
and do not change them once results are logged. With more than one week, the
command asks for the week first.

## Test checklist (dev bot, test server, test Firebase project)
1. Log a submission; check `/profile` shows the XP.
2. Untick a challenge; check points and XP go down.
3. Try with an account that is not on the allowlist.
4. Preview, then post, the leaderboard.
