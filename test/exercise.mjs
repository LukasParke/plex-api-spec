#!/usr/bin/env node
// Send requests for as much of the spec as a local server can answer.
//
//   node test/exercise.mjs --server http://127.0.0.1:32499 [--via http://127.0.0.1:8080] [--events events.scj]
//
// It fills a fresh server with the media in test/media, runs scenarios that
// write (playlists, collections, play queues, playback), then sends every GET
// operation in the spec, using the IDs it found on the way.
//
// The server also pushes events, which a recording proxy can't capture. --events
// writes the WebSocket messages to a file in the same format as the recording,
// one entry per message.
//
// Point --via at a recording proxy to capture the traffic. This script only
// drives the server. `suspect traffic audit` decides whether the responses
// match the spec.
//
// It deletes and changes things, so it refuses to touch a claimed server.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse } from "yaml";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: "http://127.0.0.1:32499" },
    via: { type: "string" },
    events: { type: "string" },
    verbose: { type: "boolean", default: false },
    spec: { type: "string", default: "plex-api-spec.yaml" },
  },
});
const base = (args.via ?? args.server).replace(/\/$/, "");
const headers = {
  Accept: "application/json",
  "X-Plex-Client-Identifier": "plex-api-spec-contract-test",
  "X-Plex-Product": "plex-api-spec",
  "X-Plex-Version": "1.0.0",
  "X-Plex-Platform": "Node",
  "X-Plex-Device-Name": "contract-test",
};

const identity = await (
  await fetch(`${args.server}/identity`, { headers })
).json();
if (identity.MediaContainer?.claimed !== false) {
  console.error(
    `${args.server} is claimed, so it may be somebody's real server. This script changes and deletes data; start a throwaway one with test/server.sh up.`,
  );
  process.exit(2);
}

// --- Listen for events while everything below happens -----------------------
const messages = []; // over the WebSocket
const streamed = []; // over the event stream
const listening = new AbortController();
let socket;
if (args.events) {
  // An empty filter asks for every type, including the log.
  const socketUrl = `${args.server.replace(/^http/, "ws")}/:/websockets/notifications?filters=`;
  socket = new WebSocket(socketUrl);
  socket.onmessage = ({ data }) => messages.push(data);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`Can't connect to ${socketUrl}`));
  });
  const response = await fetch(
    `${args.server}/:/eventsource/notifications?filters=`,
    { headers, signal: listening.signal },
  );
  (async () => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      text += decoder.decode(chunk, { stream: true });
      const parts = text.split("\n\n");
      text = parts.pop();
      for (const part of parts) {
        const [, event, data] =
          /^event: (.*)\ndata: (.*)$/m.exec(part.trim()) ?? [];
        if (event) streamed.push({ event, data: JSON.parse(data) });
      }
    }
  })().catch((error) => {
    if (error.name !== "AbortError") throw error;
  });
}

function writeEvents() {
  const body = (content) => ({
    encoding: "utf8",
    content,
    sha256: createHash("sha256").update(content).digest("hex"),
  });
  const lines = [
    { format: "suspect-cassette", version: 1, recorded_at_ms: Date.now() },
    ...messages.map((content, index) => ({
      id: index + 1,
      method: "GET",
      url: `${args.server}/:/websockets/notifications`,
      status: 200,
      request_headers: [],
      request_body: body(""),
      response_headers: [["content-type", "application/json"]],
      response_body: body(content),
      duration_ms: 0,
    })),
  ];
  writeFileSync(
    args.events,
    lines.map((line) => JSON.stringify(line) + "\n").join(""),
  );
}

const seen = new Map(); // "GET /path" -> status
const unanswered = [];
async function call(
  method,
  path,
  query = {},
  { body, note = path, timeout = 20_000 } = {},
) {
  const url = new URL(base + path);
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    seen.set(`${method} ${note}`, response.status);
    try {
      return {
        status: response.status,
        container: JSON.parse(text).MediaContainer ?? {},
      };
    } catch {
      return { status: response.status, container: {} };
    }
  } catch (error) {
    seen.set(`${method} ${note}`, error.name);
    unanswered.push(`${method} ${path} (${error.name})`);
    return { status: 0, container: {} };
  }
}
const need = (value, what) => {
  if (value === undefined || value === null)
    throw new Error(`Setup failed: ${what}`);
  return value;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Libraries -------------------------------------------------------------
const libraries = [
  ["movie", "Movies", "Plex Movie", "movies"],
  ["show", "Shows", "Plex TV Series", "shows"],
  ["artist", "Music", "Plex Music", "music"],
  ["photo", "Photos", "Plex Photo Scanner", "photos"],
];
const existing =
  (await call("GET", "/library/sections/all")).container.Directory ?? [];
for (const [type, name, scanner, folder] of libraries) {
  if (existing.some((section) => section.title === name)) continue;
  // The "none" agent keeps the run offline and the metadata the same every time.
  const { status } = await call("POST", "/library/sections", {
    name,
    type,
    agent: "tv.plex.agents.none",
    scanner,
    language: "en-US",
    location: `/data/media/${folder}`,
  });
  if (status >= 300 || status === 0)
    throw new Error(
      `Setup failed: could not create the ${name} library (${status})`,
    );
}
const sections = {};
const first = {};
const deadline = Date.now() + 120_000;
for (;;) {
  for (const section of (await call("GET", "/library/sections/all")).container
    .Directory ?? []) {
    sections[section.type] = section;
    const { container } = await call(
      "GET",
      `/library/sections/${section.key}/all`,
    );
    first[section.type] = container.Metadata?.[0] ?? first[section.type];
  }
  if (libraries.every(([type]) => first[type])) break;
  if (Date.now() > deadline)
    throw new Error(
      `Setup failed: nothing was scanned into ${libraries.filter(([type]) => !first[type]).map(([, name]) => name)}`,
    );
  await sleep(1500);
}
const children = async (item) =>
  (
    await call(
      "GET",
      `/library/metadata/${item.ratingKey}/children`,
      {},
      { note: "/library/metadata/{ids}/children" },
    )
  ).container.Metadata ?? [];
const movie = (await call("GET", `/library/metadata/${first.movie.ratingKey}`))
  .container.Metadata[0];
const season = need((await children(first.show))[0], "no season was scanned");
const episodes = await children(season);
const album = need((await children(first.artist))[0], "no album was scanned");
const track = need((await children(album))[0], "no track was scanned");
const part = movie.Media[0].Part[0];
const uri = (item) =>
  `server://${identity.MediaContainer.machineIdentifier}/com.plexapp.plugins.library/library/metadata/${item.ratingKey}`;

// --- Scenarios that write --------------------------------------------------
const playlist = need(
  (
    await call("POST", "/playlists", {
      type: "video",
      title: "Contract Playlist",
      smart: 0,
      uri: uri(movie),
    })
  ).container.Metadata?.[0],
  "the playlist was not created",
);
await call("PUT", `/playlists/${playlist.ratingKey}/items`, {
  uri: uri(episodes[0]),
});
await call("PUT", `/playlists/${playlist.ratingKey}`, {
  title: "Contract Playlist 2",
  summary: "Edited",
});
const playlistItems =
  (await call("GET", `/playlists/${playlist.ratingKey}/items`)).container
    .Metadata ?? [];
if (playlistItems.length > 1)
  await call(
    "PUT",
    `/playlists/${playlist.ratingKey}/items/${playlistItems[1].playlistItemID}/move`,
  );
const collection = (
  await call("POST", "/library/collections", {
    type: 1,
    title: "Contract Collection",
    smart: 0,
    sectionId: sections.movie.key,
    uri: uri(movie),
  })
).container.Metadata?.[0];
// ID 1 is reserved for the conversion queue, so a fresh server needs a spare.
await call("POST", "/playQueues", { type: "audio", uri: uri(track) });
const queue = (
  await call("POST", "/playQueues", {
    type: "video",
    uri: uri(first.show),
    shuffle: 0,
    repeat: 0,
  })
).container;
if (queue.playQueueID) {
  const at = `/playQueues/${queue.playQueueID}`;
  await call("GET", at);
  await call("PUT", `${at}/shuffle`);
  await call("PUT", `${at}/unshuffle`);
  const queued = (await call("GET", at)).container.Metadata ?? [];
  if (queued.length > 1)
    await call("PUT", `${at}/items/${queued[1].playQueueItemID}/move`, {
      after: queued.at(-1).playQueueItemID,
    });
  await call("PUT", at, { uri: uri(movie) });
  const last = (await call("GET", at)).container.Metadata?.at(-1);
  if (last) await call("DELETE", `${at}/items/${last.playQueueItemID}`);
}
const library = "com.plexapp.plugins.library";
const timeline = (item, state, time) =>
  call("POST", "/:/timeline", {
    ratingKey: item.ratingKey,
    key: item.key,
    state,
    time,
    duration: item.duration ?? 4000,
    identifier: library,
    hasMDE: 1,
  });
await timeline(movie, "playing", 0);
await call("GET", "/status/sessions");
await timeline(track, "playing", 0);
await call("GET", "/status/sessions");
await timeline(track, "stopped", 2900);
await timeline(movie, "stopped", 3900);
await call("PUT", "/:/scrobble", { key: movie.ratingKey, identifier: library });
await call("PUT", "/:/unscrobble", {
  key: movie.ratingKey,
  identifier: library,
});
await call("PUT", "/:/scrobble", {
  key: episodes[0].ratingKey,
  identifier: library,
});
await call("PUT", "/:/rate", {
  key: movie.ratingKey,
  rating: 8,
  identifier: library,
});
await call("PUT", "/:/prefs", { FriendlyName: "contract-test" });
await call("PUT", "/log", {
  level: 3,
  message: "contract test",
  source: "contract-test",
});
await call(
  "POST",
  "/log",
  {},
  { body: "level=3&message=contract%20test&source=contract-test" },
);
await call("PUT", `/library/metadata/${movie.ratingKey}/analyze`);
await call("PUT", `/library/sections/${sections.movie.key}/all`, {
  type: 1,
  id: movie.ratingKey,
  "title.value": "Contract Test",
  "title.locked": 1,
});
await call("GET", `/library/metadata/${movie.ratingKey}`);
await call("GET", `/library/sections/${sections.movie.key}/common`, {
  type: 1,
  id: movie.ratingKey,
});
await call("GET", `/library/sections/${sections.movie.key}/autocomplete`, {
  type: 1,
  "genre.query": "con",
});
await call("GET", "/library/sections/prefs", {
  type: 1,
  agent: "tv.plex.agents.none",
});
await call("PUT", `/library/sections/${sections.movie.key}`, {
  name: "Movies",
  agent: "tv.plex.agents.none",
});
await call("PUT", `/library/sections/${sections.movie.key}/prefs`, {
  hidden: 0,
});
await call("POST", `/library/sections/${sections.movie.key}/refresh`);
await call("PUT", `/library/metadata/${movie.ratingKey}/refresh`);
const history =
  (await call("GET", "/status/sessions/history/all")).container.Metadata ?? [];
if (history[0]?.historyKey) await call("GET", history[0].historyKey);
const downloads = (await call("POST", "/downloadQueue")).container
  .DownloadQueue?.[0];

// --- Every GET operation in the spec --------------------------------------
const spec = parse(readFileSync(args.spec, "utf8"), { maxAliasCount: -1 });
const resolve = (node) =>
  node?.$ref
    ? node.$ref
        .split("/")
        .slice(1)
        .reduce((at, key) => at[key], spec)
    : node;
const stream = part.Stream?.find((item) => item.key) ?? part.Stream?.[0];
const ids = {
  ids: movie.ratingKey,
  id: movie.ratingKey,
  metadataId: movie.ratingKey,
  itemId: 1,
  partId: part.id,
  streamId: stream?.id,
  ext: "srt",
  index: 0,
  playlistId: playlist.ratingKey,
  collectionId: collection?.ratingKey,
  playQueueId: queue.playQueueID,
  queueId: downloads?.id,
  mediaId: movie.Media[0].id,
  agentId: "tv.plex.agents.none",
  consumerId: 1,
  updatedAt: movie.updatedAt,
  timestamp: movie.updatedAt,
  changestamp: part.key.split("/")[4],
  filename: "file.mkv",
  offset: 0,
  element: "thumb",
  base64path: Buffer.from("/data/media").toString("base64"),
  country: "us",
};
const queries = {
  query: "contract",
  type: 1,
  id: "FriendlyName",
  topLeft: "1d2d0a",
  topRight: "1b1e46",
  bottomLeft: "b20201",
  bottomRight: "0c0b8b",
  identifier: library,
  key: movie.ratingKey,
  time: 0,
  url: `/library/metadata/${movie.ratingKey}/thumb/${movie.updatedAt}`,
};
// These hold the connection open, need a running transcode, or stop the server.
const skip =
  /^\/(:\/(websockets|eventsource)|.*\/transcode\/|video\/|music\/|photo\/|livetv\/|media\/(grabbers|subscriptions)\/|updater\/apply)/;
let skipped = 0;
for (const [path, item] of Object.entries(spec.paths)) {
  const operation = item.get;
  if (!operation || operation.servers || item.servers || skip.test(path)) {
    if (operation) skipped += 1;
    continue;
  }
  const parameters = [
    ...(item.parameters ?? []),
    ...(operation.parameters ?? []),
  ].map(resolve);
  const query = {};
  for (const parameter of parameters)
    if (parameter.in === "query" && parameter.required)
      query[parameter.name] = queries[parameter.name] ?? 1;
  // Each library type answers differently, so ask all four.
  const targets = path.includes("{sectionId}")
    ? Object.values(sections).map((section) => section.key)
    : [undefined];
  if (path.startsWith("/library/metadata/{ids}"))
    targets.push(first.show.ratingKey, first.artist.ratingKey, track.ratingKey);
  for (const target of targets) {
    let missing = false;
    const url = path.replace(/\{([^}]+)\}/g, (_, name) => {
      const value =
        name === "sectionId" || (name === "ids" && target) ? target : ids[name];
      if (value === undefined) missing = true;
      return encodeURIComponent(value ?? "");
    });
    if (missing) {
      skipped += 1;
      break;
    }
    await call("GET", url, query, { note: path });
  }
}

// --- Clean up through the API, which exercises the deletes ------------------
if (collection)
  await call("DELETE", `/library/metadata/${collection.ratingKey}`);
await call("DELETE", `/playlists/${playlist.ratingKey}`);

if (args.events) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  socket.close();
  listening.abort();
  writeEvents();
  // `suspect traffic audit` checks the WebSocket messages. It can't read an
  // event stream, whose events hold the same objects without the envelope, so
  // check here that the spec knows every one of them.
  const known = spec.components.schemas.NotificationEventData.properties;
  const types = new Map(
    streamed.map(({ event, data }) => [event, Object.keys(data)]),
  );
  for (const [event, keys] of types)
    if (
      keys.length !== (event === "ping" ? 0 : 1) ||
      keys.some((key) => !known[key])
    ) {
      console.error(
        `The spec doesn't describe the "${event}" event, which holds ${keys.join(", ") || "nothing"}. Correct NotificationEventData.`,
      );
      process.exitCode = 1;
    }
  console.log(
    `Received ${messages.length} WebSocket messages and ${streamed.length} streamed events of types ${[...types.keys()].sort().join(", ")}.`,
  );
}

const groups = Object.groupBy(seen.values(), (status) =>
  typeof status === "number" ? `${Math.floor(status / 100)}xx` : status,
);
console.log(
  `Sent requests for ${seen.size} operations; skipped ${skipped} GET operations.`,
);
console.log(
  Object.entries(groups)
    .map(([group, list]) => `${group}: ${list.length}`)
    .join(", "),
);
if (args.verbose)
  for (const [operation, status] of seen)
    if (typeof status !== "number" || status >= 400)
      console.log(`${status} ${operation}`);
// An operation without a response was not checked, so don't call that a pass.
for (const request of unanswered) console.log(`No response: ${request}`);
if (unanswered.length) process.exitCode = 1;
