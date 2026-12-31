import { DefaultRestOptions } from "discord.js";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";

DefaultRestOptions.api = process.env.FAKE_DISCORD_API;

const { createServer } = http;
http.createServer = (...options) => {
  const server = createServer(...options);
  server.on("listening", () => process.send({ healthPort: server.address().port }));
  return server;
};

mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: Date.now() });
// index.js imports the promise-based setTimeout by name, which the mock alone does not reach.
syncBuiltinESMExports();

process.on("message", ({ reject, throwError, tick }) => {
  if (tick) mock.timers.tick(tick);
  if (reject) Promise.reject(new Error(reject));
  if (throwError) throw new Error(throwError);
});
// A killed test run must not leave its bot running.
process.on("disconnect", () => process.exit());
// Must not hold the bot open. Absent in pino's worker thread, which also loads this file.
process.channel?.unref();
