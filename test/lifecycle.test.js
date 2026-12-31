import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { assertParked, startBot, startReadyBot } from "./support/start-bot.js";

const sent = "Message sent successfully";
const shuttingDown = "Shutting down gracefully";

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`exits with 0 on ${signal}`, async (context) => {
    const bot = await startReadyBot(context);
    bot.child.kill(signal);
    assert.equal(await bot.exited, 0);
    await bot.waitForLog("Bot disconnected.");
  });
}

test("exits with 0 on SIGTERM while parked", async (context) => {
  const bot = await startBot(context, { env: { DISCORD_TOKEN: "" } });
  await assertParked(bot, "Missing DISCORD_TOKEN or CHANNEL_ID");
  bot.child.kill("SIGTERM");
  assert.equal(await bot.exited, 0);
});

test("exits with 0 on SIGTERM while retrying", async (context) => {
  const bot = await startBot(context, { replies: { "GET /gateway/bot": [500, {}] } });
  await bot.waitForLog("Discord unreachable, retrying");
  bot.child.kill("SIGTERM");
  assert.equal(await bot.exited, 0);
});

test("exits with 1 on an uncaught exception", async (context) => {
  const bot = await startReadyBot(context);
  bot.send({ throwError: "boom" });
  assert.equal(await bot.exited, 1);
  const { err } = await bot.waitForLog("Uncaught exception, shutting down");
  assert.equal(err.message, "boom");
});

test("keeps working after an unhandled rejection", async (context) => {
  const bot = await startReadyBot(context);
  bot.send({ reject: "boom" });
  const { err } = await bot.waitForLog("Unhandled Rejection");
  assert.equal(err.message, "boom");
  bot.discord.react();
  await bot.waitForLog(sent);
});

test("forces exit 5 seconds into a stuck shutdown and ignores further signals", async (context) => {
  const bot = await startReadyBot(context);
  await bot.health();

  // The unfinished second request keeps the health server from closing.
  const socket = connect(bot.healthPort, "127.0.0.1");
  context.after(() => socket.destroy());
  socket.on("error", () => {});
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\nGET / HTTP/1.1\r\n");
  await once(socket, "data");

  bot.child.kill("SIGTERM");
  await bot.waitForLog(shuttingDown);
  bot.child.kill("SIGINT");
  bot.send({ tick: 4999 });
  await sleep(100);
  assert.equal(bot.child.exitCode, null);

  bot.send({ tick: 1 });
  assert.equal(await bot.exited, 1);
  assert.equal(bot.logs.filter(({ msg }) => msg.includes(shuttingDown)).length, 1);
});

test("parks when Discord closes the gateway for good", async (context) => {
  const bot = await startReadyBot(context);
  bot.discord.closeGateway(4014);
  await assertParked(bot, "Gateway closed shard 0 with fatal code 4014");
});

test("resumes after a temporary gateway disconnect", async (context) => {
  const bot = await startReadyBot(context);
  bot.discord.closeGateway(4000);
  await bot.waitForLog("Shard 0 reconnecting");
  await bot.advanceUntilLog("Shard 0 resumed");
  bot.discord.react();
  await bot.waitForLog(sent);
  const { status } = await bot.health();
  assert.equal(status, 200);
});

test("exits with 1 when HEALTH_PORT is already in use", async (context) => {
  const blocker = createServer().listen(0, "127.0.0.1");
  context.after(() => blocker.close());
  await once(blocker, "listening");
  const { port } = blocker.address();

  const bot = await startBot(context, { env: { HEALTH_PORT: String(port) } });
  assert.equal(await bot.exited, 1);
  await bot.waitForLog(`Health check port ${port} is already in use`);
});
