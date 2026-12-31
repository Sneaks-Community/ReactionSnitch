import assert from "node:assert/strict";
import { test } from "node:test";

import { buildMessage, ids, startReadyBot } from "./support/start-bot.js";

const sent = "Message sent successfully";
const flooded = "Flood cap active, skipping";
const otherUser = "302";
const thumbsUp = { id: null, name: "👍" };

const oldMessageId = "400";
const oldMessageRoute = `GET /channels/${ids.general}/messages/${oldMessageId}`;

const numberedEmoji = (index) => ({ id: null, name: `emoji-${index}` });
const reactors = (bot) => bot.discord.embeds.map(({ footer }) => footer.text);

// The later notification proves that no earlier one is still on its way.
async function assertNotNotified(bot) {
  const laterUser = "399";
  bot.discord.react({ userId: laterUser });
  await bot.waitForLog(sent);
  assert.deepEqual(reactors(bot), [`ID: ${laterUser}`]);
}

// An old message is one the bot has not cached. Each fetch returns the next count; the last one repeats.
async function startWithOldMessage(context, ...counts) {
  const remaining = [...counts];
  const bot = await startReadyBot(context, {
    replies: {
      [oldMessageRoute]() {
        const count = remaining.length > 1 ? remaining.shift() : remaining[0];
        const reaction = { burst_colors: [], count, count_details: { burst: 0, normal: count }, emoji: thumbsUp, me: false };
        return [200, buildMessage(oldMessageId, { reactions: [reaction] })];
      },
    },
  });
  return Object.assign(bot, {
    fetchCount: () => bot.discord.requests.filter(({ route }) => route === oldMessageRoute).length,
    reactToOld: (options) => bot.discord.react({ messageId: oldMessageId, ...options }),
  });
}

test("notifies about a Unicode emoji", async (context) => {
  const bot = await startReadyBot(context);
  const messageId = bot.discord.react();
  await bot.waitForLog(sent);

  const [embed] = bot.discord.embeds;
  assert.equal(embed.title, "Member has added a reaction");
  assert.equal(
    embed.description,
    `<@${ids.user}> added the 👍 reaction to this [message](https://discord.com/channels/${ids.guild}/${ids.general}/${messageId}) in <#${ids.general}>.`,
  );
  assert.equal(embed.author.name, `user-${ids.user}`);
  assert.equal(embed.footer.text, `ID: ${ids.user}`);
  assert.equal(embed.color, 0x90_13_FE);
  assert.equal(embed.thumbnail, undefined);
});

for (const { animated, extension } of [
  { animated: false, extension: "png" },
  { animated: true, extension: "gif" },
]) {
  test(`shows a custom emoji as ${extension}`, async (context) => {
    const bot = await startReadyBot(context);
    bot.discord.react({ emoji: { animated, id: "700", name: "blob" } });
    await bot.waitForLog(sent);
    const [{ thumbnail }] = bot.discord.embeds;
    assert.equal(thumbnail.url, `https://cdn.discordapp.com/emojis/700.${extension}?size=128`);
  });
}

for (const { name, reaction } of [
  { name: "a super reaction", reaction: { burst: true } },
  { name: "a deleted emoji without a name", reaction: { emoji: { id: "700", name: null } } },
]) {
  test(`notifies about ${name}`, async (context) => {
    const bot = await startReadyBot(context);
    bot.discord.react(reaction);
    await bot.waitForLog(sent);
    assert.deepEqual(reactors(bot), [`ID: ${ids.user}`]);
  });
}

test("ignores bots", async (context) => {
  const bot = await startReadyBot(context);
  bot.discord.react({ bot: true });
  await bot.waitForLog("Skipping bot reaction");
  await assertNotNotified(bot);
});

test("notifies only about the first reaction of each emoji", async (context) => {
  const bot = await startReadyBot(context);
  const messageId = bot.discord.react();
  bot.discord.react({ messageId, userId: otherUser });
  await bot.waitForLog("count is not 1");

  bot.discord.react({ emoji: { id: null, name: "🎉" }, messageId, userId: otherUser });
  await bot.waitForLog(sent, 2);
  assert.deepEqual(reactors(bot), [`ID: ${ids.user}`, `ID: ${otherUser}`]);
});

test("does not repeat a notification when a user removes and re-adds a reaction", async (context) => {
  const bot = await startReadyBot(context);
  const messageId = bot.discord.react();
  bot.discord.unreact({ messageId });
  bot.discord.react({ messageId });
  await bot.waitForLog("Duplicate");

  bot.discord.unreact({ messageId });
  bot.discord.react({ messageId, userId: otherUser });
  await bot.waitForLog(sent, 2);
  assert.deepEqual(reactors(bot), [`ID: ${ids.user}`, `ID: ${otherUser}`]);
});

test("notifies about the first reaction on an old message", async (context) => {
  const bot = await startWithOldMessage(context, 1);
  bot.reactToOld();
  await bot.waitForLog(sent);
  assert.equal(bot.fetchCount(), 1);
  assert.deepEqual(reactors(bot), [`ID: ${ids.user}`]);
});

test("ignores a later reaction on an old message", async (context) => {
  const bot = await startWithOldMessage(context, 3);
  bot.reactToOld();
  await bot.advanceUntilLog("count is not 1");
  await assertNotNotified(bot);
});

test("notifies once when Discord delivers a reaction on an old message twice", async (context) => {
  const bot = await startWithOldMessage(context, 1);
  bot.reactToOld();
  bot.reactToOld();
  await bot.waitForLog("an earlier reaction is being checked");
  await bot.waitForLog(sent);
  assert.deepEqual(reactors(bot), [`ID: ${ids.user}`]);
});

for (const counts of [[2], [1, 2]]) {
  test(`notifies about the first of two users on an old message, fetched count ${counts.join(" then ")}`, async (context) => {
    const bot = await startWithOldMessage(context, ...counts);
    bot.reactToOld();
    bot.reactToOld({ userId: otherUser });
    await bot.waitForLog("an earlier reaction is being checked");
    await bot.advanceUntilLog(sent);
    assert.deepEqual(reactors(bot), [`ID: ${ids.user}`]);
  });
}

// The health round trip lets the bot read the fetched count before the second event arrives.
async function reactAfterFirstFetch(bot) {
  bot.reactToOld();
  await bot.waitFor(() => bot.fetchCount() === 1, "the first fetch");
  await bot.health();
  bot.reactToOld({ userId: otherUser });
  await bot.waitForLog("an earlier reaction is being checked");
}

test("notifies about the first user when the second event trails the fetched count", async (context) => {
  const bot = await startWithOldMessage(context, 2);
  await reactAfterFirstFetch(bot);
  await bot.advanceUntilLog(sent);
  assert.deepEqual(reactors(bot), [`ID: ${ids.user}`]);
});

test("ignores two users on an old message that already had the reaction", async (context) => {
  const bot = await startWithOldMessage(context, 3);
  bot.reactToOld();
  bot.reactToOld({ userId: otherUser });
  await bot.advanceUntilLog("count is not 1");
  await assertNotNotified(bot);
});

test("checks again when a second user arrives on an old message that already had the reaction", async (context) => {
  const bot = await startWithOldMessage(context, 2, 3);
  await reactAfterFirstFetch(bot);
  await bot.advanceUntilLog("count is not 1");
  assert.equal(bot.fetchCount(), 2);
  await assertNotNotified(bot);
});

test("notifies about a user whose reaction on an old message a bot follows", async (context) => {
  const bot = await startWithOldMessage(context, 2);
  bot.reactToOld();
  bot.reactToOld({ bot: true, userId: otherUser });
  await bot.advanceUntilLog(sent);
  assert.deepEqual(reactors(bot), [`ID: ${ids.user}`]);
});

test("ignores a user who follows a bot's reaction on an old message", async (context) => {
  const bot = await startWithOldMessage(context, 2);
  bot.reactToOld({ bot: true, userId: otherUser });
  bot.reactToOld();
  await bot.advanceUntilLog("count is not 1");
  await assertNotNotified(bot);
});

test("checks an old message again after it could not be fetched", async (context) => {
  const bot = await startWithOldMessage(context, 1);
  const reply = bot.discord.replies.get(oldMessageRoute);
  bot.discord.replies.set(oldMessageRoute, [404, { code: 10_008, message: "Unknown Message" }]);
  bot.reactToOld();
  await bot.waitForLog("Failed to fetch partial reaction");

  bot.discord.replies.set(oldMessageRoute, reply);
  bot.reactToOld({ userId: otherUser });
  await bot.waitForLog(sent);
  assert.deepEqual(reactors(bot), [`ID: ${otherUser}`]);
});

test("keeps working after a notification cannot be sent", async (context) => {
  const route = `POST /channels/${ids.notify}/messages`;
  const bot = await startReadyBot(context, {
    replies: { [route]: [403, { code: 50_013, message: "Missing Permissions" }] },
  });
  bot.discord.react();
  const { err } = await bot.waitForLog("Failed to send notification");
  assert.equal(err.code, 50_013);

  bot.discord.replies.delete(route);
  bot.discord.react();
  await bot.waitForLog(sent);
  const { status } = await bot.health();
  assert.equal(status, 200);
});

test("limits each user to 10 notifications per minute", async (context) => {
  const bot = await startReadyBot(context);
  for (let count = 0; count < 12; count++) bot.discord.react();
  await bot.waitForLog(flooded);
  await bot.waitForLog(sent, 11);

  const countTitle = (title) => bot.discord.embeds.filter((embed) => embed.title === title).length;
  assert.equal(countTitle("Member has added a reaction"), 10);
  assert.equal(countTitle("Reaction notifications paused for member"), 1);

  bot.discord.react({ userId: otherUser });
  await bot.waitForLog(sent, 12);

  await bot.tick(60_000);
  bot.discord.react();
  await bot.waitForLog(flooded, 2);

  await bot.tick(1);
  bot.discord.react();
  await bot.waitForLog(sent, 13);
});

test("forgets handled reactions only after more than 10,000", async (context) => {
  const bot = await startReadyBot(context);
  const messageId = bot.discord.createMessage();
  function readdFirstEmoji() {
    bot.discord.unreact({ emoji: numberedEmoji(0), messageId });
    bot.discord.react({ emoji: numberedEmoji(0), messageId });
  }

  // Batches keep the bot's log pipe from filling up, which would slow it down.
  for (let index = 0; index < 10_000; index++) {
    bot.discord.react({ emoji: numberedEmoji(index), messageId });
    if (index % 250 === 249) await bot.waitForLog(flooded, index - 10);
  }
  await bot.tick(300_000);
  readdFirstEmoji();
  await bot.waitForLog("Duplicate");

  bot.discord.react({ emoji: numberedEmoji(10_000), messageId });
  await bot.waitForLog(sent, 12);
  await bot.tick(300_000);
  await bot.waitForLog("Cleared deduplication set");
  readdFirstEmoji();
  await bot.waitForLog(sent, 13);
});
