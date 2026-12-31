import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { test } from "node:test";

import { assertParked, buildThread, ids, startBot, startReadyBot } from "./support/start-bot.js";

const gatewayRoute = "GET /gateway/bot";

for (const name of ["DISCORD_TOKEN", "CHANNEL_ID"]) {
  test(`parks without ${name}`, async (context) => {
    const bot = await startBot(context, { env: { [name]: "" } });
    await assertParked(bot, "Missing DISCORD_TOKEN or CHANNEL_ID");
    assert.deepEqual(bot.discord.requests, []);
  });
}

test("connects and verifies the notification channel", async (context) => {
  const bot = await startReadyBot(context);
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));

  assert.equal(bot.discord.requests[0].authorization, "Bot test-token");
  const [identify] = bot.discord.identifies;
  assert.equal(identify.token, "test-token");
  // Guilds, GuildMessages and GuildMessageReactions.
  assert.equal(identify.intents, 1537);
  assert.equal(identify.presence.activities[0].name, version);
  const { status } = await bot.health();
  assert.equal(status, 200);
});

test("parks without retrying when Discord rejects the token", async (context) => {
  const bot = await startBot(context, {
    replies: { [gatewayRoute]: [401, { code: 0, message: "401: Unauthorized" }] },
  });
  await assertParked(bot, "Discord rejected DISCORD_TOKEN");
  await bot.tick(600_000);
  assert.equal(bot.logs.some(({ msg }) => msg.includes("Discord unreachable")), false);
  assert.equal(bot.discord.requests.length, 1);
  assert.equal(bot.discord.identifies.length, 0);
});

test("retries with growing delays while Discord is unreachable", async (context) => {
  const bot = await startBot(context, { replies: { [gatewayRoute]: [500, {}] } });
  const delays = [5000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000];
  for (const [index, delay] of delays.entries()) {
    const { retryInMs } = await bot.waitForLog("Discord unreachable, retrying", index + 1);
    assert.equal(retryInMs, delay);
    const { status } = await bot.health();
    assert.equal(status, 200);
    if (index === delays.length - 1) bot.discord.replies.delete(gatewayRoute);
    await bot.tick(delay);
  }
  await bot.waitForLog("Notification channel verified");
  assert.equal(bot.discord.identifies.length, 1);
});

test("parks when the gateway refuses the login", async (context) => {
  const bot = await startBot(context, { identifyCloseCode: 4004 });
  await assertParked(bot, "Login failed after Discord was reachable");
  await bot.waitForLog("Shard Error");
});

for (const { color, value, warns } of [
  { color: 0x8B_9D_4F, value: "#8B9D4F", warns: false },
  { color: 0x8B_9D_4F, value: "8B9D4F", warns: false },
  { color: 0x90_13_FE, value: "#FFF", warns: true },
  { color: 0x90_13_FE, value: "notacolor", warns: true },
  { color: 0x90_13_FE, value: "", warns: false },
]) {
  test(`EMBED_COLOR "${value}" ${warns ? "falls back with a warning" : "is accepted"}`, async (context) => {
    const bot = await startReadyBot(context, { env: { EMBED_COLOR: value } });
    bot.discord.react();
    await bot.waitForLog("Message sent successfully");
    assert.equal(bot.discord.embeds[0].color, color);
    assert.equal(bot.logs.some(({ msg }) => msg.includes("Invalid EMBED_COLOR")), warns);
  });
}

const notServerChannel = (id) => `Notification channel ${id} is not a server channel the bot can post in`;

for (const { name, options, reason } of [
  {
    name: "an unknown channel",
    options: { env: { CHANNEL_ID: "999" } },
    reason: "Cannot fetch notification channel 999",
  },
  {
    name: "a category",
    options: { env: { CHANNEL_ID: ids.category } },
    reason: notServerChannel(ids.category),
  },
  {
    name: "a direct message",
    options: {
      env: { CHANNEL_ID: ids.dm },
      replies: {
        [`GET /channels/${ids.dm}`]: [
          200,
          { id: ids.dm, recipients: [{ discriminator: "0", id: ids.user, username: "user" }], type: 1 },
        ],
      },
    },
    reason: notServerChannel(ids.dm),
  },
  {
    name: "missing send permissions",
    options: { permissions: ["ViewChannel"] },
    reason: `Bot lacks SendMessages, EmbedLinks in notification channel ${ids.notify}`,
  },
  {
    name: "a missing view permission",
    options: { permissions: ["SendMessages", "EmbedLinks"] },
    reason: `Bot lacks ViewChannel in notification channel ${ids.notify}`,
  },
  {
    name: "a thread without the thread permission",
    options: { env: { CHANNEL_ID: ids.thread }, permissions: ["ViewChannel", "SendMessages", "EmbedLinks"] },
    reason: `Bot lacks SendMessagesInThreads in notification channel ${ids.thread}`,
  },
]) {
  test(`parks on ${name}`, async (context) => {
    const bot = await startBot(context, options);
    await assertParked(bot, reason);
  });
}

test("accepts a thread with only the thread permission", async (context) => {
  await startReadyBot(context, {
    env: { CHANNEL_ID: ids.thread },
    permissions: ["ViewChannel", "SendMessagesInThreads", "EmbedLinks"],
  });
});

test("fetches a notification channel that is not cached", async (context) => {
  const bot = await startReadyBot(context, {
    env: { CHANNEL_ID: "207" },
    replies: { "GET /channels/207": [200, buildThread("207")] },
  });
  assert.ok(bot.discord.requests.some(({ route }) => route === "GET /channels/207"));
});

test("drops notifications until the channel is verified", async (context) => {
  const bot = await startBot(context, {
    env: { CHANNEL_ID: "207" },
    replies: { "GET /channels/207": new Promise(() => {}) },
  });
  await bot.waitForLog("Ready as");
  bot.discord.react();
  await bot.waitForLog("Notification channel not verified; dropping notification");
  assert.deepEqual(bot.discord.embeds, []);
});

for (const port of ["abc", "99999"]) {
  test(`exits with 1 on HEALTH_PORT "${port}"`, async (context) => {
    context.after(() => rmSync(port, { force: true }));
    const bot = await startBot(context, { env: { HEALTH_PORT: port } });
    assert.equal(await bot.exited, 1);
    await bot.waitForLog("ERR_SOCKET_BAD_PORT");
    // Node would create a socket file for a port it reads as a path.
    assert.equal(existsSync(port), false);
  });
}

test("writes readable logs outside production", async (context) => {
  const bot = await startReadyBot(context, { env: { NODE_ENV: "development" } });
  assert.equal(bot.logs[0].level, undefined);
});

test("logs at info level by default", async (context) => {
  const bot = await startReadyBot(context, { env: { LOG_LEVEL: "" } });
  bot.discord.react();
  await bot.waitFor(() => bot.discord.embeds.length > 0, "a notification");
  await bot.health();
  assert.equal(bot.logs.some(({ level }) => level === "DEBUG"), false);
});
