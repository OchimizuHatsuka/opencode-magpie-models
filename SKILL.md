---
name: magpie-model-sync
description: Add, update, or remove Magpie provider models in OpenCode and OpenChamber. Use when Magpie adds or drops a chat or image model, when wiring a custom provider on a new machine, when openchamber_image or generate_image fails with "cannot generate images", or when the model list should be re-synced from GET /v1/models instead of edited by hand.
---

# Magpie model sync (OpenCode / OpenChamber)

## When to use

- Magpie added, renamed, or removed a chat or image model
- a new machine needs the whole Magpie provider populated
- `openchamber_image` returns `cannot generate images`
- the image model is selectable but generation fails
- you are about to hand-edit `~/.config/opencode/opencode.json` and want it done safely

## Key facts

- Custom providers and models live in `~/.config/opencode/opencode.json`
  (or `$XDG_CONFIG_HOME/opencode/opencode.json`) under `providers.<id>` and
  `providers.<id>.models`. OpenChamber's provider UI edits the same file.
- Magpie discovery:
  - chat: `GET /v1/models?kind=chat`
  - image: `GET /v1/models?kind=image`
  - video: `GET /v1/models?kind=video` (currently empty here)
  Plain `GET /v1/models` returns chat only; never use it to decide image models.
  All need `Authorization: Bearer <key>`.
- Chat models run through the provider package (often `aisdk:@ai-sdk/openai`).
  Do not change the provider package when syncing; only add model entries.
- Image models need all three:
  1. `"type": "image"`
  2. `"capabilities": { "output": ["image"] }`
  3. a **model-level** `"package": "@opencode/ai/providers/openai/images"`
  The OpenChamber checkbox "图像生成模型" only sets 1 and 2. Without 3 the call
  fails with `UnsupportedModelError` ("cannot generate images"), because the
  provider's `aisdk:` package is chat-only.
  Model-level `package` overrides provider-level, so chat models keep working.
- Model ids are `provider/model` (e.g. `openai/gpt-image-2.6-flare`). The exact
  string is what Magpie expects in the request's `model` field.
- Every model's `"name"` is Magpie's provider plus its `display_name` from
  `/v1/models`, as `<provider>/<display_name>` (e.g. `zhipu/GLM-5.4`). The
  provider is the id's first segment, falling back to `owned_by`. The provider
  prefix is required because `display_name` alone can collide across providers
  (e.g. the same model served by two upstreams). Exception: routing groups
  (ids under `group/`, e.g. `group/deepseek-auto`) aggregate several providers,
  so they keep `display_name` alone (`deepseek自动`, no prefix). Keep
  `display_name` verbatim; do not translate or reformat it. The sync overwrites
  `"name"` on every run, so a rename in Magpie reaches OpenCode and OpenChamber
  too; it prints a `rename:` line when the name changes. Only when the catalog
  omits `display_name` does it fall back to the existing name, then the id, and
  it warns.
- OpenChamber's image model setting is `<localProviderId>/<Magpie id>`, e.g.
  `magpie/openai/gpt-image-2.6-flare`.
- OpenCode reloads config live; do not restart it.

## Workflow

1. Inspect what would change (no writes):

   ```sh
   node scripts/sync-magpie-models.mjs --dry-run
   ```

   It reads `baseURL` and the key from the provider, then falls back to the MCP
   server's Bearer header, then `MAGPIE_KEY`. Default provider id: `magpie`.
   Default kinds: `chat,image`. Check the `rename:` lines: each name must be
   `<provider>/<display_name>` from the catalog (routing groups under `group/`
   stay unprefixed) and unique across all models.

2. Apply:

   ```sh
   node scripts/sync-magpie-models.mjs
   ```

   A timestamped backup of `opencode.json` is written first.

3. Removing models is opt-in. First list what would go:

   ```sh
   node scripts/sync-magpie-models.mjs --prune --dry-run
   ```

   Then apply with `--prune`. It only removes ids that contain `/` and are not
   in `--protect id1,id2`; ids without `/` (hand-made aliases) are kept and
   reported. Never prune when a kind fetch returned 0 models; the script aborts
   on an HTTP error but a legitimately empty list would remove everything, so
   check the dry run.

4. Verify:
   - names in `providers.magpie.models.<id>.name` equal
     `<provider>/<display_name>` for that id, or `display_name` alone for
     routing groups under `group/` (the dry run's `rename:` lines and a second
     dry run should show no further renames), and no two models share the same
     name
   - chat: start a session and send one message with a synced model
   - image: call `openchamber_image` with a simple prompt, then once with
     `images: ["<path>"]` to check editing; both must return `ok: true`

5. In OpenChamber, pick the image model under Settings → OpenChamber Tools →
   图像模型 as `<localProviderId>/<Magpie id>`. If asked to automate, that is
   `agentImageModel` in `~/.config/openchamber/settings.json`; prefer the UI.

## Options

| Flag | Meaning |
| --- | --- |
| `--provider <id>` | provider key under `providers` (default `magpie`) |
| `--kind chat,image` | which kinds to sync (default both) |
| `--dry-run` | print changes, write nothing |
| `--prune` | remove ids Magpie no longer reports |
| `--protect id1,id2` | never prune these ids |
| `--base-url <url>` | override the provider `settings.baseURL` |
| `--key <key>` | override the discovered key |

## Manual fallback

The script refuses JSONC (comments) so it cannot silently drop them. In that
case edit in place and keep the comments.

Backup:

```sh
cp -a ~/.config/opencode/opencode.json \
  ~/.config/opencode/opencode.json.bak.$(date +%Y%m%d-%H%M%S)
```

Chat model entry (fields come from `?kind=chat`; `name` is
`<provider>/<display_name>` for provider models; routing groups under `group/`
keep `display_name` alone, e.g. `"deepseek自动"`):

```jsonc
"zhipu/glm-5.4": {
  "modelID": "zhipu/glm-5.4",
  "name": "zhipu/GLM-5.4",
  "capabilities": {
    "input": ["text", "image", "video", "pdf"],
    "output": ["text"],
    "tools": true
  },
  "limit": { "context": 1000000, "output": 131072 }
}
```

Image model entry (`name` is likewise `<provider>/<display_name>`):

```jsonc
"openai/gpt-image-2.6-flare": {
  "modelID": "openai/gpt-image-2.6-flare",
  "name": "openai/gpt-image-2.6-flare",
  "type": "image",
  "package": "@opencode/ai/providers/openai/images",
  "capabilities": {
    "input": ["text", "image"],
    "output": ["image"]
  }
}
```

Creating a provider from scratch (only when none exists): use OpenChamber's
provider UI, or add a `providers.<id>` object with `name`,
`package: "aisdk:@ai-sdk/openai"`, `settings.baseURL`, and the key. Then run the
script to fill `models`.

## Failure mapping

| Error | Meaning | Action |
| --- | --- | --- |
| `ModelNotFoundError` | typo, model absent from catalog, or server not reloaded | re-run sync with `--dry-run`, wait, retry |
| `UnsupportedModelError` / "cannot generate images" | image model's `package` is `aisdk:` or missing `/images` | re-run sync; check `type: image` |
| `ProviderRequestError` | auth, baseURL, or Magpie unavailable | check key/baseURL and `?kind=` endpoint |
| `InvalidRequestError` | bad params or unsupported operation | check the model's endpoint type |

If `@opencode/ai/providers/openai/images` is rejected, try
`@opencode/ai/providers/openai-compatible/images`.

## Safety

- Back up before writing (the script does).
- Never print the key or put it in chat.
- Do not change the provider package while syncing.
- Preserve unrelated `providers` and all other config.
- Prune only after a dry run, and protect hand-made aliases.
