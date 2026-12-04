#!/usr/bin/env node
// Sync Magpie models into the OpenCode config.
//
// Usage:
//   node sync-magpie-models.mjs [--provider magpie] [--kind chat,image]
//                               [--dry-run] [--prune] [--protect id1,id2]
//                               [--base-url URL] [--key KEY]
//
// Chat models are added/updated from GET /models?kind=chat. Image models come
// from GET /models?kind=image and get type "image" plus a model-level native
// image package. The provider's own package is never changed, so chat keeps
// using its aisdk adapter.
//
// --prune removes models that Magpie no longer reports. It only touches ids
// containing "/" and never the ids passed to --protect. Run --dry-run first.
//
// No dependencies: Node 18+ (uses global fetch).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const IMAGE_PACKAGE = "@opencode/ai/providers/openai/images";

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {
    provider: "magpie",
    kinds: ["chat", "image"],
    dryRun: false,
    prune: false,
    protect: [],
    baseUrl: undefined,
    key: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--prune") out.prune = true;
    else if (arg === "--provider") out.provider = argv[++i] ?? fail("--provider needs a value");
    else if (arg === "--kind") out.kinds = String(argv[++i] ?? fail("--kind needs a value")).split(",").map((k) => k.trim()).filter(Boolean);
    else if (arg === "--protect") out.protect = String(argv[++i] ?? fail("--protect needs a value")).split(",").map((k) => k.trim()).filter(Boolean);
    else if (arg === "--base-url") out.baseUrl = argv[++i] ?? fail("--base-url needs a value");
    else if (arg === "--key") out.key = argv[++i] ?? fail("--key needs a value");
    else if (arg === "--help" || arg === "-h") {
      console.log("usage: node sync-magpie-models.mjs [--provider magpie] [--kind chat,image] [--dry-run] [--prune] [--protect id] [--base-url URL] [--key KEY]");
      process.exit(0);
    } else fail(`unknown argument: ${arg}`);
  }
  for (const kind of out.kinds) {
    if (kind !== "chat" && kind !== "image") fail(`unsupported kind "${kind}" (chat or image)`);
  }
  return out;
}

function configPath() {
  const root = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(root, "opencode", "opencode.json");
}

function bearer(value) {
  if (!value) return undefined;
  const text = String(value).trim();
  return /^Bearer\s+/i.test(text) ? text : `Bearer ${text}`;
}

function mcpKey(doc, host) {
  for (const server of Object.values(doc?.mcp?.servers ?? {})) {
    const header = server?.headers?.Authorization ?? server?.headers?.authorization;
    if (!header) continue;
    if (host && server?.url && !String(server.url).includes(host)) continue;
    return String(header).replace(/^Bearer\s+/i, "");
  }
  return undefined;
}

function providerKey(provider, doc, host) {
  const header = provider?.headers?.Authorization ?? provider?.headers?.authorization;
  if (header) return String(header).replace(/^Bearer\s+/i, "");
  const settingsKey = provider?.settings?.apiKey;
  if (typeof settingsKey === "string" && settingsKey && !settingsKey.includes("{")) return settingsKey;
  return mcpKey(doc, host) ?? process.env.MAGPIE_KEY;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function fetchKind(baseUrl, key, kind) {
  const url = `${baseUrl}/models?kind=${kind}`;
  console.log(`querying ${url} ...`);
  const response = await fetch(url, {
    headers: { Authorization: bearer(key), Accept: "application/json" },
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 400);
    fail(`Magpie answered HTTP ${response.status} for kind=${kind}${body ? `: ${body}` : ""}`);
  }
  const payload = await response.json();
  const items = Array.isArray(payload?.data) ? payload.data : [];
  console.log(`  ${kind}: ${items.length} model(s)`);
  return items;
}

function chatEntry(existing, model) {
  const capabilities = { ...(existing?.capabilities ?? {}) };
  const input = model?.modalities?.input;
  if (Array.isArray(input) && input.length > 0) capabilities.input = input;
  const output = model?.modalities?.output;
  if (Array.isArray(output) && output.length > 0) capabilities.output = output;
  else if (!capabilities.output) capabilities.output = ["text"];
  if (typeof model?.tool_call === "boolean") capabilities.tools = model.tool_call;

  const limit = { ...(existing?.limit ?? {}) };
  if (Number.isFinite(model?.context_length)) limit.context = model.context_length;
  if (Number.isFinite(model?.max_output_tokens)) limit.output = model.max_output_tokens;

  return {
    ...(existing ?? {}),
    modelID: model.id,
    name: existing?.name ?? model.display_name ?? model.id,
    capabilities,
    ...(Object.keys(limit).length > 0 ? { limit } : {}),
  };
}

function imageEntry(existing, model) {
  return {
    ...(existing ?? {}),
    modelID: model.id,
    name: existing?.name ?? model.display_name ?? model.id,
    type: "image",
    package: existing?.package ?? IMAGE_PACKAGE,
    capabilities: {
      ...(existing?.capabilities ?? {}),
      input: ["text", "image"],
      output: ["image"],
    },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = configPath();
  if (!fs.existsSync(file)) fail(`config not found: ${file}`);

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`cannot parse ${file} as JSON (${error.message}). If it is JSONC with comments, edit it by hand; see SKILL.md.`);
  }

  const providers = doc.providers;
  if (!providers || typeof providers !== "object") fail(`no "providers" object in ${file}`);

  const provider = providers[args.provider];
  if (!provider) {
    fail(`provider "${args.provider}" not found. Providers: ${Object.keys(providers).join(", ") || "(none)"}`);
  }

  const baseUrl = String(args.baseUrl ?? provider?.settings?.baseURL ?? "").replace(/\/+$/, "");
  if (!baseUrl) fail(`provider "${args.provider}" has no settings.baseURL; pass --base-url`);

  const host = (() => {
    try {
      return new URL(baseUrl).host;
    } catch {
      return undefined;
    }
  })();
  const key = args.key ?? providerKey(provider, doc, host);
  if (!key) fail("no key found: set MAGPIE_KEY, add provider.settings.apiKey, or pass --key");

  const reported = new Map(); // kind -> items
  for (const kind of args.kinds) reported.set(kind, await fetchKind(baseUrl, key, kind));

  provider.models ??= {};
  const added = [];
  const updated = [];
  const ids = new Set();

  if (reported.has("chat")) {
    for (const model of reported.get("chat")) {
      if (!model?.id) continue;
      const existing = provider.models[model.id];
      provider.models[model.id] = chatEntry(existing, model);
      (existing ? updated : added).push(model.id);
      ids.add(model.id);
    }
  }

  if (reported.has("image")) {
    for (const model of reported.get("image")) {
      if (!model?.id) continue;
      const existing = provider.models[model.id];
      provider.models[model.id] = imageEntry(existing, model);
      (existing ? updated : added).push(model.id);
      ids.add(model.id);
    }
  }

  const removed = [];
  const skipped = [];
  if (args.prune) {
    const keep = new Set(args.protect);
    for (const id of Object.keys(provider.models)) {
      if (ids.has(id) || keep.has(id)) continue;
      if (!id.includes("/")) {
        skipped.push(id);
        continue;
      }
      delete provider.models[id];
      removed.push(id);
    }
  }

  console.log("");
  if (added.length) console.log(`add:    ${added.join(", ")}`);
  if (updated.length) console.log(`update: ${updated.join(", ")}`);
  if (removed.length) console.log(`remove: ${removed.join(", ")}`);
  if (skipped.length) console.log(`keep (no "/" in id): ${skipped.join(", ")}`);
  if (!added.length && !updated.length && !removed.length) console.log("nothing to change");

  if (args.dryRun) {
    console.log("\n--dry-run: nothing written.");
    console.log(`OpenChamber image model value: ${args.provider}/<image id>`);
    return;
  }
  if (!added.length && !updated.length && !removed.length) return;

  const backup = `${file}.bak.${timestamp()}`;
  fs.copyFileSync(file, backup);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");

  console.log(`\nbackup: ${backup}`);
  console.log(`wrote:  ${file}`);
  console.log(`OpenChamber image model value: ${args.provider}/<image id>`);
}

main().catch((error) => fail(error?.stack ?? String(error)));
