// Log in the way the browser does: /join session cookie, then socket.io.
// This protocol is internal to Foundry, not a public API: it can change between versions.
import { io } from "socket.io-client";

export const SUPPORTED_MAJOR = 14;
const TIMEOUT = 20_000;

export class FoundryError extends Error {
  /** @param {string} code  "unreachable" | "no-world" | "version" | "auth" | "protocol" */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function http(url, init) {
  try {
    return await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT), ...init });
  } catch (e) {
    throw new FoundryError("unreachable", `Foundry is unreachable at ${new URL(url).origin}: ${e.cause?.code ?? e.name}`);
  }
}

export function openSocket(baseUrl, sessionId) {
  const url = new URL(baseUrl);
  const prefix = url.pathname.replace(/\/$/, "");
  return new Promise((resolve, reject) => {
    const socket = io(url.origin, {
      path: `${prefix}/socket.io`,
      transports: ["websocket"],
      upgrade: false,
      reconnection: false,
      extraHeaders: { Cookie: `session=${sessionId}` },
    });
    const fail = (why) => {
      clearTimeout(timer);
      socket.close();
      reject(new FoundryError("unreachable", `socket connection failed: ${why}`));
    };
    const timer = setTimeout(() => fail("timeout"), TIMEOUT);
    socket.on("connect_error", (e) => fail(e.message));
    socket.once("session", (info) => {
      clearTimeout(timer);
      if (!info?.sessionId) return fail("no session");
      resolve({ socket, userId: info.userId ?? null });
    });
  });
}

export function request(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    // socket.io would buffer the message and the "disconnect" event has already passed
    if (socket.connected === false) return reject(new FoundryError("unreachable", "connection to Foundry lost"));
    const done = (fn, value) => {
      clearTimeout(timer);
      socket.off("disconnect", onDisconnect);
      fn(value);
    };
    const onDisconnect = () => done(reject, new FoundryError("unreachable", "connection to Foundry lost"));
    const timer = setTimeout(() => done(reject, new FoundryError("no-answer", `no reply to "${event}" within 60 s`)), 60_000);
    socket.on("disconnect", onDisconnect);
    socket.emit(event, ...args, (response) => done(resolve, response));
  });
}

export async function newSession(base) {
  const response = await http(`${base}/join`);
  const match = response.headers.getSetCookie().join(";").match(/session=([^;]+)/);
  if (!match) throw new FoundryError("protocol", `no session cookie from /join (HTTP ${response.status})`);
  return match[1];
}

export async function readStatus(config) {
  const response = await http(`${config.url}/api/status`);
  let status;
  try { status = await response.json(); } catch {
    throw new FoundryError("protocol", `/api/status did not return JSON (HTTP ${response.status}); is this a Foundry URL?`);
  }
  if (!status.active) throw new FoundryError("no-world", "Foundry is running but no world is launched");
  const major = Number(String(status.version).split(".")[0]);
  if (major !== SUPPORTED_MAJOR && !config.allowUnsupportedVersion) {
    throw new FoundryError("version", `Foundry ${status.version} is not supported (built for v${SUPPORTED_MAJOR}); set "allowUnsupportedVersion": true to try anyway`);
  }
  return status;
}

/** @returns {Promise<{socket, userId: string, status: object}>} a socket bound to the configured user */
export async function login(config) {
  const status = await readStatus(config);

  const anonymous = await openSocket(config.url, await newSession(config.url));
  let users;
  try {
    users = (await request(anonymous.socket, "getJoinData"))?.users ?? [];
  } finally {
    anonymous.socket.close();
  }
  const user = users.find((u) => u._id === config.user) ?? users.find((u) => u.name === config.user);
  if (!user) throw new FoundryError("auth", `the world has no user "${config.user}"`);

  const sessionId = await newSession(config.url);
  const response = await http(`${config.url}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `session=${sessionId}` },
    body: JSON.stringify({ action: "join", userid: user._id, password: config.password }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.status === "failed") {
    throw new FoundryError("auth", `login as "${config.user}" refused (HTTP ${response.status}); check the password in the config`);
  }
  const { socket, userId } = await openSocket(config.url, sessionId);
  if (userId !== user._id) {
    socket.close();
    throw new FoundryError("auth", "the socket session is not bound to the user after login");
  }
  return { socket, userId, status, sessionId };
}
