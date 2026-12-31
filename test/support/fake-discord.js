import { PermissionsBitField } from "discord.js";
import { once } from "node:events";
import http from "node:http";
import { WebSocketServer } from "ws";

export const ids = {
  bot: "100",
  category: "204",
  dm: "206",
  general: "202",
  guild: "200",
  notify: "201",
  thread: "205",
  user: "300",
};

const timestamp = "2024-01-01T00:00:00Z";
const thumbsUp = { id: null, name: "👍" };
const botUser = { avatar: null, bot: true, discriminator: "0", id: ids.bot, username: "snitch" };

export const buildChannel = (id, type, extra) => ({
  guild_id: ids.guild,
  id,
  name: `channel-${id}`,
  permission_overwrites: [],
  position: 0,
  type,
  ...extra,
});

export const buildThread = (id, extra) =>
  buildChannel(id, 11, {
    parent_id: ids.general,
    thread_metadata: { archived: false, auto_archive_duration: 60, locked: false },
    ...extra,
  });

export const buildMessage = (id, extra) => ({
  attachments: [],
  author: { avatar: null, discriminator: "0", id: "301", username: "author" },
  channel_id: ids.general,
  content: "",
  embeds: [],
  id,
  mention_roles: [],
  mentions: [],
  timestamp,
  type: 0,
  ...extra,
});

const buildGuild = (permissions) => ({
  channels: [buildChannel(ids.notify, 0), buildChannel(ids.general, 0), buildChannel(ids.category, 4)],
  emojis: [],
  id: ids.guild,
  member_count: 1,
  members: [{ joined_at: timestamp, roles: [], user: botUser }],
  name: "guild",
  owner_id: "999",
  presences: [],
  roles: [
    {
      color: 0,
      hoist: false,
      id: ids.guild,
      managed: false,
      mentionable: false,
      name: "@everyone",
      permissions: String(PermissionsBitField.resolve(permissions)),
      position: 0,
    },
  ],
  stickers: [],
  threads: [
    buildThread(ids.thread, {
      member: { flags: 0, id: ids.thread, join_timestamp: timestamp, user_id: ids.bot },
    }),
  ],
  voice_states: [],
});

export async function startFakeDiscord({
  identifyCloseCode,
  permissions = ["ViewChannel", "SendMessages", "SendMessagesInThreads", "EmbedLinks"],
  replies: initialReplies = {},
} = {}) {
  const requests = [];
  const identifies = [];
  const replies = new Map(Object.entries(initialReplies));

  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const route = `${request.method} ${request.url.replace(/^\/v\d+/, "")}`;
    requests.push({ authorization: request.headers.authorization, body: raw && JSON.parse(raw), route });

    const reply = replies.get(route) ?? defaultReplies[route] ?? [404, { code: 0, message: "Unknown" }];
    const [status, body] = await (typeof reply === "function" ? reply() : reply);
    // Kept-alive connections stall for seconds under the bot's mocked clock.
    response.writeHead(status, { Connection: "close", "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const gatewayUrl = url.replace("http", "ws");

  const defaultReplies = {
    [`POST /channels/${ids.notify}/messages`]: [
      200,
      buildMessage("900", { author: botUser, channel_id: ids.notify }),
    ],
    "GET /gateway/bot": [
      200,
      {
        session_start_limit: { max_concurrency: 1, remaining: 1000, reset_after: 0, total: 1000 },
        shards: 1,
        url: gatewayUrl,
      },
    ],
  };

  let connection;
  let sequence = 0;
  const send = (packet) => connection.send(JSON.stringify(packet));
  const dispatch = (event, data) => send({ d: data, op: 0, s: ++sequence, t: event });

  const gateway = new WebSocketServer({ server });
  gateway.on("connection", (socket) => {
    connection = socket;
    send({ d: { heartbeat_interval: 1e9 }, op: 10 });
    socket.on("message", (raw) => {
      const { d: data, op } = JSON.parse(raw);
      if (op === 1) send({ op: 11 });
      else if (op === 6) dispatch("RESUMED", {});
      if (op !== 2) return;

      identifies.push(data);
      if (identifyCloseCode) {
        socket.close(identifyCloseCode);
        return;
      }
      dispatch("READY", {
        application: { flags: 0, id: ids.bot },
        guilds: [{ id: ids.guild, unavailable: true }],
        resume_gateway_url: gatewayUrl,
        session_id: "session",
        shard: [0, 1],
        user: botUser,
        v: 10,
      });
      dispatch("GUILD_CREATE", buildGuild(permissions));
    });
  });

  let nextMessageId = 500;
  function createMessage() {
    const id = String(nextMessageId++);
    dispatch("MESSAGE_CREATE", buildMessage(id, { guild_id: ids.guild }));
    return id;
  }

  return {
    close() {
      for (const client of gateway.clients) client.terminate();
      server.closeAllConnections();
      server.close();
    },
    closeGateway: (code) => connection.close(code),
    get connectionCount() {
      return gateway.clients.size;
    },
    createMessage,
    get embeds() {
      return requests.filter(({ route }) => route.startsWith("POST")).map(({ body }) => body.embeds[0]);
    },
    identifies,
    react({ bot = false, burst = false, emoji = thumbsUp, messageId = createMessage(), userId = ids.user } = {}) {
      dispatch("MESSAGE_REACTION_ADD", {
        burst,
        channel_id: ids.general,
        emoji,
        guild_id: ids.guild,
        member: {
          joined_at: timestamp,
          roles: [],
          user: { avatar: null, bot, discriminator: "0", id: userId, username: `user-${userId}` },
        },
        message_id: messageId,
        type: burst ? 1 : 0,
        user_id: userId,
      });
      return messageId;
    },
    replies,
    requests,
    unreact({ emoji = thumbsUp, messageId, userId = ids.user }) {
      dispatch("MESSAGE_REACTION_REMOVE", {
        burst: false,
        channel_id: ids.general,
        emoji,
        guild_id: ids.guild,
        message_id: messageId,
        type: 0,
        user_id: userId,
      });
    },
    url,
  };
}
