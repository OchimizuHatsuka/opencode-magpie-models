# opencode-magpie-models

A skill for OpenCode and OpenChamber that keeps **Magpie's chat and image models** in sync with `opencode.json`, and fixes the usual reason image generation fails.

## What it does

- Reads Magpie's model catalog:
  - `GET /v1/models?kind=chat`
  - `GET /v1/models?kind=image`
- Adds or updates `providers.<id>.models` in `~/.config/opencode/opencode.json`
- Sets each model's `name` to Magpie's `display_name`, verbatim, on every run,
  so names never drift into ids or stale labels
- Backs the file up before writing
- Removes models Magpie no longer reports, only with `--prune`
- Never changes the provider package, so chat keeps working

## Why image generation breaks

A custom provider created in the OpenChamber GUI uses one of three chat protocols and gets an `aisdk:` package. That package has no image route, so OpenCode rejects it for images with `UnsupportedModelError` (OpenChamber shows _"cannot generate images"_).

Marking the model as an image model in the GUI only sets:

```jsonc
"type": "image",
"capabilities": { "output": ["image"] }
```

It does **not** set the package. The missing piece is a model-level package:

```jsonc
"package": "@opencode/ai/providers/openai/images"
```

A model-level package overrides the provider-level one, so chat models keep their `aisdk:` adapter.

Also note: plain `GET /v1/models` returns chat models only. Image models need `?kind=image`.

## Install

### Through Magpie's Library

Add this repository as a skill:

```
OchimizuHatsuka/opencode-magpie-models
```

Magpie reads `name:` from `SKILL.md`, so the skill is installed as `magpie-model-sync`.

### Manually

```sh
mkdir -p ~/.config/opencode/skills/magpie-model-sync
cp SKILL.md ~/.config/opencode/skills/magpie-model-sync/
cp -r scripts ~/.config/opencode/skills/magpie-model-sync/
```

OpenCode also reads `~/.agents/skills`, which is where Magpie's pull script puts skills on machines that have no local magpie.

## Usage

```sh
# show what would change, write nothing
node scripts/sync-magpie-models.mjs --dry-run

# apply (backup first)
node scripts/sync-magpie-models.mjs

# remove models Magpie no longer reports
node scripts/sync-magpie-models.mjs --prune --dry-run
node scripts/sync-magpie-models.mjs --prune
```

| Flag | Meaning |
| --- | --- |
| `--provider <id>` | provider key under `providers` (default `magpie`) |
| `--kind chat,image` | kinds to sync (default both) |
| `--dry-run` | print changes, write nothing |
| `--prune` | remove ids Magpie no longer reports |
| `--protect id1,id2` | never prune these ids |
| `--base-url <url>` | override `settings.baseURL` |
| `--key <key>` | override the discovered key |

The key is read from, in order: the provider's `headers.Authorization`, `settings.apiKey`, the Magpie MCP server's Bearer header, then `MAGPIE_KEY`.

Model names always come from Magpie's `display_name`; the script overwrites `"name"` each run and prints `rename:` for any change, so a renamed model is visible in OpenCode and OpenChamber after one sync.

## Requirements

- Node.js 18 or newer (uses global `fetch`)
- `opencode.json` as plain JSON — the script refuses JSONC so it cannot drop comments
- A Magpie gateway key
- The OpenCode config reloads live; no restart needed

## Safety

- A timestamped backup is written before any change.
- Only model entries are touched; other config and the provider package stay as they are.
- `--prune` is opt-in, only removes ids containing `/`, and skips `--protect` ids and hand-made aliases without `/`.
- No secrets live in this repository.

## License

No license file is included yet. Add one before redistributing if you need terms.
