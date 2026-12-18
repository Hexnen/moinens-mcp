// Connection config lives outside Foundry's Data folder (which is served without login).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Where config and the undo journal live: never under Foundry's Data folder. */
export const homeDir = (env = process.env) => env.MOINENS_MCP_HOME || join(homedir(), ".moinens-mcp");
export const defaultConfigPath = () => join(homeDir(), "config.json");

export class ConfigError extends Error {}

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^.]+\.localhost)$/i;

export function parseConfig(json, name) {
  const connections = json?.connections;
  if (!connections || typeof connections !== "object") throw new ConfigError('config has no "connections" object');
  const chosen = name || json.default || Object.keys(connections)[0];
  const c = connections[chosen];
  if (!c) throw new ConfigError(`no connection "${chosen}" (available: ${Object.keys(connections).join(", ")})`);
  if (!c.url || !c.user) throw new ConfigError(`connection "${chosen}" needs "url" and "user"`);
  let url;
  try { url = new URL(c.url); } catch { throw new ConfigError(`connection "${chosen}": invalid url`); }
  if (!/^https?:$/.test(url.protocol)) throw new ConfigError(`connection "${chosen}": url must be http or https`);
  if (url.username || url.password) throw new ConfigError(`connection "${chosen}": no credentials in the url`);
  if (url.protocol === "http:" && !LOOPBACK.test(url.hostname) && !c.allowInsecureHttp) {
    throw new ConfigError(`connection "${chosen}": plain http would send the password unencrypted; use https or set "allowInsecureHttp": true`);
  }
  return {
    name: chosen,
    url: url.origin + url.pathname.replace(/\/(join|game)?\/?$/, ""),
    user: String(c.user),
    password: String(c.password ?? ""),
    allowUnsupportedVersion: !!c.allowUnsupportedVersion,
    readOnly: !!c.readOnly,
    filesDir: resolve(c.filesDir || join(homeDir(), "files")),
    localData: c.localData ? resolve(c.localData) : "",
    foundryApp: c.foundryApp || "C:\\Program Files\\Foundry Virtual Tabletop\\resources\\app",
    adminPassword: String(c.adminPassword ?? ""),
    newWorldPassword: String(c.newWorldPassword ?? ""),
    allowOverwrite: c.allowOverwrite === true,
    allowWorldPush: c.allowWorldPush === true,
    confirmSeconds: Math.min(45, Math.max(3, Number(c.confirmSeconds) || 45)),
  };
}

export function loadConfig(env = process.env) {
  const path = env.MOINENS_MCP_CONFIG || defaultConfigPath();
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch {
    throw new ConfigError(`config file not found: ${path} (copy server/config.example.json there)`);
  }
  let json;
  try { json = JSON.parse(raw.replace(/^﻿/, "")); } catch {
    throw new ConfigError(`config file is not valid JSON: ${path}`); // the parser message could quote the password
  }
  return parseConfig(json, env.MOINENS_MCP_CONNECTION);
}
