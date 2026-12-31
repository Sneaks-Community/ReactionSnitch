import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, test } from "node:test";

process.env.HEALTH_PORT = "0";
const { startHealthServer } = await import("../healthcheck.js");

async function startServer(context, reason) {
  const logger = { error: mock.fn(), info: mock.fn() };
  const server = startHealthServer(logger, () => reason);
  context.after(() => server.close());
  await once(server, "listening");
  return { logger, server };
}

for (const { httpStatus, reason, status } of [
  { httpStatus: 200, reason: undefined, status: "healthy" },
  { httpStatus: 503, reason: "bad token", status: "parked" },
]) {
  test(`reports ${status} with ${httpStatus}`, async (context) => {
    const { server } = await startServer(context, reason);
    const { address, port } = server.address();
    assert.equal(address, "127.0.0.1");

    const response = await fetch(`http://127.0.0.1:${port}`);
    const body = await response.json();
    assert.equal(response.status, httpStatus);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(body.status, status);
    assert.equal(body.reason, reason);
    assert.equal(typeof body.uptime, "number");
    assert.ok(Date.parse(body.timestamp));
  });
}

for (const { code, message } of [
  { code: "EADDRINUSE", message: /already in use/ },
  { code: "EACCES", message: /server error/ },
]) {
  test(`exits with 1 on ${code}`, async (context) => {
    const { logger, server } = await startServer(context);
    // A real exit would stop at the first call, so only that call is checked.
    const exit = context.mock.method(process, "exit", () => {});
    server.emit("error", Object.assign(new Error("listen failed"), { code }));

    assert.deepEqual(exit.mock.calls[0].arguments, [1]);
    assert.match(logger.error.mock.calls[0].arguments[1], message);
  });
}
