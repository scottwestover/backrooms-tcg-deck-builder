import { expect } from 'chai';
import { describe, it, before, beforeEach, afterEach } from 'mocha';
import sinon from 'sinon';
import * as jose from 'jose';
import server from '../src/server.js';

describe('Weekly Challenges', () => {
  let env;
  let docs;
  let replies;
  let commits;
  let conflicts;
  let clock = 0;

  before(async () => {
    const { privateKey } = await jose.generateKeyPair('RS256', {
      extractable: true,
    });
    env = {
      DISCORD_APPLICATION_ID: 'app',
      DISCORD_TOKEN: 'token',
      SUPPORTED_DISCORD_SERVER_ID: 'guild',
      WEEKLY_ADMIN_IDS: 'admin',
      FIRESTORE_SA_JSON: JSON.stringify({
        project_id: 'p',
        client_email: 'a@b.c',
        private_key: await jose.exportPKCS8(privateKey),
      }),
    };
  });

  // Minimal in-memory stand-in for Firestore and Discord
  beforeEach(() => {
    docs = {};
    replies = [];
    commits = 0;
    conflicts = 0;
    sinon.stub(global, 'fetch').callsFake(async (url, options = {}) => {
      const body = options.body && JSON.parse(options.body);
      if (url.includes('oauth2')) {
        return Response.json({ access_token: 't', expires_in: 3600 });
      }
      if (url.includes('/webhooks/')) {
        replies.push(body);
        return Response.json({});
      }
      if (url.includes('/users/')) {
        return Response.json({ username: 'player' });
      }
      if (url.endsWith(':batchGet')) {
        return Response.json(
          body.documents.map((name) => {
            const doc = docs[name.split('/documents/')[1]];
            return doc ? { found: { name, ...doc } } : { missing: name };
          }),
        );
      }
      if (url.endsWith(':commit')) {
        commits++;
        if (conflicts-- > 0) {
          return new Response('FAILED_PRECONDITION', { status: 400 });
        }
        for (const { update, updateMask } of body.writes) {
          const path = update.name.split('/documents/')[1];
          const fields = updateMask
            ? { ...docs[path].fields, ...update.fields }
            : update.fields;
          docs[path] = { fields, updateTime: String(++clock) };
        }
        return Response.json({});
      }
      const path = url.split('/documents/')[1];
      if (path.includes('?')) {
        const prefix = path.split('?')[0];
        return Response.json({
          documents: Object.entries(docs)
            .filter(([key]) => key.startsWith(prefix))
            .map(([, doc]) => doc),
        });
      }
      return docs[path]
        ? Response.json(docs[path])
        : new Response('', { status: 404 });
    });
  });

  afterEach(() => sinon.restore());

  async function send(interaction) {
    sinon.stub(server, 'verifyDiscordRequest').resolves({
      isValid: true,
      interaction: {
        guild_id: 'guild',
        channel_id: 'channel',
        token: 'x',
        member: { user: { id: 'admin' } },
        ...interaction,
      },
    });
    const pending = [];
    const response = await server.fetch(
      { method: 'POST', url: new URL('http://bot.example/') },
      env,
      { waitUntil: (promise) => pending.push(promise) },
    );
    await Promise.all(pending);
    server.verifyDiscordRequest.restore();
    return response.json();
  }

  const log = (values) =>
    send({
      type: 3,
      data: { custom_id: 'wc:log:7:1:u1:m1', values },
    });
  const user = () => docs['discordUsers/u1'].fields;

  it('rejects people who are not on the allowlist', async () => {
    const result = await send({
      type: 3,
      member: { user: { id: 'someone' } },
      data: { custom_id: 'wc:log:7:1:u1:m1', values: ['s7w1c1'] },
    });
    expect(result.data.content).to.include('access');
    expect(commits).to.equal(0);
  });

  it('asks for the week, then shows its challenges', async () => {
    await send({
      type: 2,
      data: {
        name: 'Log Challenges',
        target_id: 'm1',
        resolved: { messages: { m1: { author: { id: 'u1' } } } },
      },
    });
    expect(replies[0].components).to.have.length(1);
    expect(replies[0].components[0].components[0].options).to.have.length(8);

    await send({
      type: 3,
      data: { custom_id: 'wc:week:7:u1:m1', values: ['2'] },
    });
    const challenges = replies[1].components[1].components[0];
    expect(challenges.options.map((o) => o.value)).to.deep.equal([
      's7w2c1',
      's7w2c2',
      's7w2c3',
    ]);
  });

  it('applies only the XP difference when an entry is edited', async () => {
    await log(['s7w1c1', 's7w1c2']);
    expect(user().totalXp.integerValue).to.equal('200');
    await log(['s7w1c1', 's7w1c2']);
    expect(user().totalXp.integerValue).to.equal('200');
    await log([]);
    expect(user().totalXp.integerValue).to.equal('0');
  });

  it('corrects XP after a submission is deleted in the database', async () => {
    await log(['s7w1c1', 's7w1c2']);
    delete docs['weeklySeasons/7/submissions/1_u1'];
    await log(['s7w1c1']);
    expect(user().totalXp.integerValue).to.equal('100');
  });

  it('retries a trial save if the user changed in between', async () => {
    const userDoc = (xp) => ({
      updateTime: String(xp),
      fields: {
        totalXp: { integerValue: String(xp) },
        level: { integerValue: '0' },
      },
    });
    let reads = 0;
    const writes = [];
    global.fetch.restore();
    sinon.stub(global, 'fetch').callsFake(async (url, options = {}) => {
      if (url.includes('oauth2')) {
        return Response.json({ access_token: 't', expires_in: 3600 });
      }
      if (options.method === 'PATCH') {
        writes.push({ url, body: JSON.parse(options.body) });
        return writes.length === 1
          ? new Response('FAILED_PRECONDITION', { status: 400 })
          : Response.json({});
      }
      return Response.json(userDoc(++reads * 100));
    });

    await send({
      type: 3,
      data: {
        custom_id: 'select_challenges_1',
        values: ['trial_1_challenge_1'],
      },
    });

    expect(writes).to.have.length(2);
    expect(writes[1].url).to.include('currentDocument.updateTime=200');
    expect(writes[1].body.fields.totalXp.integerValue).to.not.equal(
      writes[0].body.fields.totalXp.integerValue,
    );
  });

  it('keeps existing trial progress', async () => {
    docs['discordUsers/u1'] = {
      updateTime: '0',
      fields: {
        totalXp: { integerValue: '450' },
        level: { integerValue: '0' },
        trials: { mapValue: { fields: { 1: { stringValue: 'kept' } } } },
      },
    };
    await log(['s7w1c1']);
    expect(user().totalXp.integerValue).to.equal('550');
    expect(user().level.integerValue).to.equal('1');
    expect(user().trials.mapValue.fields['1'].stringValue).to.equal('kept');
  });

  it('retries when a document changed during the save', async () => {
    conflicts = 1;
    await log(['s7w1c1']);
    expect(commits).to.equal(2);
    expect(user().totalXp.integerValue).to.equal('100');
  });

  it('builds the leaderboard', async () => {
    await log(['s7w1c1', 's7w1c2']);
    replies = [];
    await send({ type: 2, data: { name: 'weekly-leaderboard' } });
    expect(replies[0].content).to.include('<@u1> – 2 Points');
  });
});
