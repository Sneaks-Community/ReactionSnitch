import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

import { ids, startFakeDiscord } from "./fake-discord.js";

export async function startBot(context, { env, ...discordOptions } = {}) {
  const discord = await startFakeDiscord(discordOptions);
  const { NODE_V8_COVERAGE } = process.env;
  // Never inherits process.env, so a real token cannot reach the bot under test.
  const child = fork("index.js", {
    env: {
      CHANNEL_ID: ids.notify,
      DISCORD_TOKEN: "test-token",
      FAKE_DISCORD_API: discord.url,
      HEALTH_PORT: "0",
      LOG_LEVEL: "debug",
      NODE_ENV: "production",
      ...(NODE_V8_COVERAGE && { NODE_V8_COVERAGE }),
      ...env,
    },
    execArgv: ["--import", "./test/support/preload.js"],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const exited = (async () => {
    const [code] = await once(child, "exit");
    return code;
  })();

  const logs = [];
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on("line", (line) => {
      logs.push(line.startsWith("{\"") ? JSON.parse(line) : { msg: line });
    });
  }

  let healthPort;
  child.on("message", (message) => {
    healthPort = message.healthPort;
  });

  async function waitFor(check, label) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = await check();
      if (result) return result;
      await sleep(10);
    }
    const recent = logs.slice(-20).map((log) => JSON.stringify(log));
    throw new Error(`Timed out waiting for ${label}. Last logs:\n${recent.join("\n")}`);
  }

  const findLog = (text, count = 1) => logs.filter(({ msg }) => msg.includes(text))[count - 1];

  async function health() {
    await waitFor(() => healthPort, "the health server");
    const response = await fetch(`http://127.0.0.1:${healthPort}`);
    return { body: await response.json(), status: response.status };
  }

  // The health round trip proves the bot has applied the new time.
  async function tick(ms) {
    child.send({ tick: ms });
    await health();
  }

  context.after(async () => {
    // SIGTERM lets the bot write its coverage; SIGKILL covers a broken shutdown.
    child.kill("SIGTERM");
    const killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
    await exited;
    clearTimeout(killTimer);
    discord.close();
  });

  return {
    // Advances the clock step by step, for timers whose start the test cannot observe.
    advanceUntilLog: (text) =>
      waitFor(async () => {
        if (!findLog(text)) await tick(1000);
        return findLog(text);
      }, `log "${text}" while advancing the clock`),
    child,
    discord,
    exited,
    health,
    get healthPort() {
      return healthPort;
    },
    logs,
    send: (message) => child.send(message),
    tick,
    waitFor,
    waitForLog: (text, count) => waitFor(() => findLog(text, count), `log "${text}" (${count ?? 1})`),
  };
}

export async function startReadyBot(context, options) {
  const bot = await startBot(context, options);
  await bot.waitForLog("Notification channel verified");
  return bot;
}

export async function assertParked(bot, reason) {
  await bot.waitForLog(`${reason}. Not retrying`);
  const { body, status } = await bot.health();
  assert.equal(status, 503);
  assert.equal(body.reason, reason);
  assert.equal(bot.child.exitCode, null);
  await bot.waitFor(() => bot.discord.connectionCount === 0, "the bot to go offline");
}

export { buildMessage, buildThread, ids } from "./fake-discord.js";
