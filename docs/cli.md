# The `nai` command line

`nai` runs the tools of the MCP server from a terminal. It is meant for coding agents that work in a shell (and for
people who like one): long prompts stay in files the agent edits, answers are one JSON document on stdout that `jq` can
read, and images are written to files instead of travelling as base64. It ships with the app; nothing else needs to be
installed.

- [Install](#install)
- [How it works](#how-it-works)
- [Folders](#folders)
- [Inbox files](#inbox-files)
- [Commands](#commands)
- [Styles and generation](#styles-and-generation)
- [Named batches](#named-batches)
- [Recipes as files](#recipes-as-files)
- [Images](#images)
- [Output and exit codes](#output-and-exit-codes)
- [Environment variables](#environment-variables)
- [Agent skill](#agent-skill)

## Install

The launcher is in the app's resources folder. Link it into a folder on your `PATH`:

| System | Launcher | For example |
| --- | --- | --- |
| macOS | `MCP for NovelAI.app/Contents/Resources/bin/nai` | `ln -s "/Applications/MCP for NovelAI.app/Contents/Resources/bin/nai" ~/.local/bin/nai` |
| Linux | `<installation folder>/resources/bin/nai` | `ln -s <installation folder>/resources/bin/nai ~/.local/bin/nai` |
| Windows | `<installation folder>\resources\bin\nai.cmd` | add `<installation folder>\resources\bin` to `PATH` |

The launcher follows links to its own file, so a link keeps working after the app is updated in place. It runs the
command line (`resources/mcp/novelai-cli.mjs`, next to the MCP server) with the app's own executable as Node
(`ELECTRON_RUN_AS_NODE=1`, set for that one process only). On Windows, link or copy nothing: put the folder on `PATH`
(a copied `nai.cmd` cannot find the app).

From a source checkout, `npm --prefix novelai/client run build` builds `novelai/client/dist-mcp/novelai-cli.mjs`, and
`novelai/client/bin/nai` (`nai.cmd`) runs it with the checkout's development Electron; link it like the app's. `node
novelai/src/cli.mjs` runs the sources with your own Node, without a build; it never starts the app.

Check it with `nai --version` and `nai env`.

## How it works

Every command is an MCP client of the server itself: `nai` creates the same server as `novelai/src/mcp.mjs` in its own
process and calls it over an in-memory MCP connection. A call therefore goes through exactly what an agent's MCP call
goes through — the argument checks, each tool's fixed list of host methods, the compact answers, the project-relative
paths and the error envelope with paths and credentials scrubbed — and reaches the app over the same local bridge. What
`nai` adds lies around the answers: it reads and writes local JSON files, writes images to files, and `enqueue --wait`
follows the batch with `read_queue` after a successful enqueue.

The app records `nai-cli` (or the name in `NOVELAI_CLI_CLIENT`) as the caller, so its calls appear under Settings › MCP
access › recent connections and on the batches it queued. When the app is not running, `nai` started through the
launcher starts it in the background without taking the focus, exactly like the MCP server
([When the app is not running](mcp-tools.md#when-the-app-is-not-running)); `NOVELAI_MCP_AUTOSTART=0` turns that off.

`nai --help`, `nai <command> --help`, `nai skill` and `nai --version` load none of the tools: they read no data folder,
contact nothing and start nothing.

## Folders

`nai` decides both folders before it loads the tools, so every part of it uses the same ones:

- **Data folder**: `--data-dir <dir>`, else `NOVELAI_DATA_DIR`, else the app's own data folder (see the
  [README](../README.md#data-and-privacy)).
- **Project root** (the base of `novelai/library-inbox` and `novelai/library-exports`, and of every
  path returned with `pathBase: "project-root"`): `--project <dir>`, else `NOVELAI_PROJECT_ROOT`, else the nearest
  folder at or above the working directory that either has a `.mcp.json` or `.pi/mcp.json` whose
  `mcpServers.novelai.env` sets `NOVELAI_PROJECT_ROOT` — then that value, the root the agent's MCP server there uses
  (`${VAR}` and `${VAR:-default}` expanded as Claude Code does; a relative value taken from that folder; a value that
  stays unresolved or empty is no marker) — or holds `novelai/library-inbox`; in one folder the
  configuration comes first. Else `<data folder>/workspace`. Of those configuration files only that one key is read
  (never a data folder).

`nai env` prints both, where each came from (`projectMarker`, `projectMarkerPath`), the inbox and export folders,
the image folder and whether this `nai` can start the app. Commands whose tool reads a file by name from an inbox take
any local file and copy it in first (see [Inbox files](#inbox-files)).

## Inbox files

`material_library` reads its input files by name from `novelai/library-inbox` under the project root. `nai material
import -f <file>`, `nai material save --inbox <file>` and `nai material set-cover <entryId> <file>` take any local
file, also a pipe (`<(…)`). A file that
exists where you name it — a bare name too, relative to the working directory — is the one meant: unless it is in the
inbox already, it is copied there (the inbox is made when missing) under its own name, or `<name>-<n>` when the inbox
holds another file of that name; nothing there is replaced, and a file there with the same bytes is used again; a
material JSON name is reduced to the letters the tool takes. Only a bare name that is no file in the working directory
names a file in the inbox. The answer lists the copies in `copied: [{from, to, reused?}]`.

Images are different: local files given to `generate`, `prepare`, `batch prepare` or `ref add` (see
[Source images and references](#source-images-and-references)) go straight to the app and are never copied into the
inbox. `material_studies` (`nai study`) and its `novelai/study-inbox` and `novelai/study-exports` folders are retired;
images imported with it are reference images now.

## Commands

| Command | Tool | What it does |
| --- | --- | --- |
| `nai skill` | — | The agent guide of this version (Markdown) |
| `nai env` | — | Data folder, project root, image folder, whether the app can be started |
| `nai tools [tool] [--names]` | — | The tools, or one tool's description and input schema |
| `nai call <tool> [json\|@file\|-]` | any | Any tool with its JSON arguments (inline, a file, or stdin) |
| `nai tags <name>… [--full]`, `nai tags --co <tag> [--rating] [--limit]` | `tag_details` | Danbooru facts, or co-occurring tags |
| `nai material list\|read\|search\|save\|archive\|export\|import\|cover\|set-cover` | `material_library` | Prompt materials, tag search, a tag's cover |
| `nai asset list\|read\|recipe\|image\|input-image\|export\|censor\|collections` | `asset_library` | The library; `recipe` writes a history image's settings (or, with `--replay`, its exact inputs) as a recipe file; `input-image` saves an input it was made from |
| `nai ref add\|list\|show\|save\|set\|rm\|uses` | `asset_library` | Reference images (category `references`) |
| `nai style list\|show\|create\|update\|export\|default` | `asset_library` | Manage presets and the CLI default |
| `nai resolve -f <draft.json> [-o <plan.json>]` | `asset_library` if needed | Check and expand without saving a recipe |
| `nai generate -f <draft.json> [--key <key>]` or `nai generate resume <key>` | `asset_library`, `prepare_recipe`, `enqueue_recipes`, `read_queue`, `get_queue_result` as needed | **Generate** (paid), wait and optionally export |
| `nai prepare -f <recipe.json>` or `--canvas <workspaceId> --expected-revision <n>` | `prepare_recipe` | Freeze a recipe from a file or the live canvas |
| `nai batch prepare -f <plan.json> -o <prepared.json>` | `prepare_recipe` | Freeze named recipes in parallel |
| `nai enqueue --key <key> -f <prepared.json>… [--wait done\|next]` | `enqueue_recipes` (+ `read_queue`, `get_queue_result`) | **Generate** (paid), optionally waiting for the batch |
| `nai queue export <batchId> -o <target>` | `read_queue`, `get_queue_result` | Export the originals of a finished batch |
| `nai queue list\|read\|result` | `list_queue`, `read_queue`, `get_queue_result` | The queue, one batch (`--wait`), its images |
| `nai workspace read` (`nai ws`) | `read_workspace` | The live canvas and any explicit handoff |

JSON arguments (`nai call`, `--mask`, `--patch`) can be written inline, as `@file.json` or as `-` for stdin; prefer a file
when the shell's quoting gets in the way (Windows `cmd` in particular).

`nai <command> --help` lists the options of each. Global options, accepted anywhere: `--data-dir`, `--project`,
`--image-dir`, `--pretty`, `--help`, `--version`. Every action of every tool that has no command of its own (preview images,
collections, covers, deletes and restores …) is reached with `nai call`.

## Styles and generation

A style preset can supply the style text, two ways to suppress writing, a first-character prefix, negative tags and
sampling settings. It never supplies the size. For example, save this as `ink.json`:

```json
{
  "name": "Ink", "prompt": "ink drawing, watercolor",
  "textStylePrompt": "no text", "textNegativePrompt": "speech bubble",
  "characterStylePrompt": "fine outlines", "negativePrompt": "blurry, monochrome",
  "params": {"model":"nai-diffusion-5-full", "steps":28, "cfgScale":5, "cfgRescale":0,
    "sampler":"k_euler", "noiseSchedule":"karras", "qualityPreset":"none", "ucPreset":3}
}
```

```sh
nai style create -f ink.json      # creates a new preset each time
nai style default set Ink
nai resolve --scene 'harbor at dawn' --width 1152 --height 896 -o expanded.json
```

`nai style list` marks the default. `show`, `export <style> -o file.json`, `update <style> -f patch.json` and
`default set` take an exact id or unique exact name. Export writes editable fields, not sample images or identity.
An update replaces each supplied field as a whole; `--expected-revision` defaults to the revision just read.
`nai style default` reads the selection; `nai style default clear` removes it. Only the id is saved locally in
`<data folder>/nai-cli/default-style.json`; a missing preset is not silently replaced. The app, MCP tools, `prepare`
and `batch prepare` do not inherit this selection.

A draft may be a single recipe (default name `image`), an array or a [batch with defaults](#named-batches).
For example, save this as `draft.json` (the images will be named `01.png` and `02.png`):

```json
{
  "defaults": {"width": 896, "height": 1152},
  "items": [
    {"scene": "harbor at dawn", "character": "a sailor"},
    {"scene": "harbor at dusk", "width": 1152, "height": 896, "negativeRemove": ["monochrome"]}
  ]
}
```

`scene` is `positivePrompt`; `character` is one character prompt with `useCoords:false`. Use `"characters":["a sailor", "a merchant"]`
for several characters; mix in objects for placement or other controls. The default mode is `t2i`, seed is random, and `--width`, `--height` and `--seed` override the file.
Give **one** of `--style`, the draft's `style` (name or id) or `stylePresetId` (id only). Without a selector the CLI
default applies even if the draft has a `stylePrompt`: it is appended to the preset. Skip the default with `--no-style`.
A complete raw recipe (all required fields, no scene or character shorthand), including an expanded plan or a
recipe from history, does not get styled again. Upscale and Director never use presets.
Write any sampling fields the preset lacks. `--allow-text` skips both text-suppression fields. `--mods -rim,+ambient`
(or `"mods": {"rim": false}` in `defaults` and `items`, merged per module id) switches the preset's toggleable
`modules`; an unknown module id produces a `style_module_unknown` warning without failing the run. `--negative-remove`
can be repeated for exact top-level preset tags; it never removes your own negatives. Use `applyCharacterStyle:false`
to skip the first-character prefix. `resolve` checks the draft locally after reading presets and reference images;
`-o` writes a plain plan containing the full prompts, the library revisions it pinned and local images as absolute
paths (nothing is uploaded). Reading the images themselves, masks and host-specific checks still need `prepare_recipe`.

```sh
nai generate -f draft.json -o collection.zip    # both items above
nai generate -f single.json -o portrait.png     # a one-item draft
nai generate -f single.json --count 4 -o picks.zip
```

`-o` / `--out` works the same for `generate`, `enqueue --wait done` and `queue export`:

- `.png`, `.jpg`, `.jpeg`, `.webp` or `.gif`: one original, no manifest. No conversion: `export.file` reports the
  actual extension. A multi-image draft with a single filename is rejected before enqueue.
- `.zip`: only the archive, with originals and `manifest.json` inside.
- Other paths, existing folders or paths ending in `/`: originals and manifest in a folder. Add `--zip` for both.

`count` on an item overrides `defaults.count`; `--count` on `generate` or `resolve` overrides both for every item.
Each recipe is prepared once. Multiple draws get names like `image-01.png`, `image-02.png`; fixed seeds increment.
The total is limited to 200 images. Upscale and Director take one image per recipe.

`generate` accepts the same draft options as `resolve`, waits for completion (default 300 s; `--wait-seconds` 1–1200)
and uses compact output with `--out`. Check `batch.status` and the export count; a timeout is not a completed batch.
The optional `resolve` check is never required. Warnings are reported in `preparationWarnings` without an extra
confirmation step. An invalid draft or a blocked recipe stops before enqueue.

**Every keyless invocation starts a new run.** Before the paid call, `generate` saves the frozen recipe identities,
names, warnings, style revisions, absolute output target and a request digest in `<data folder>/nai-cli/runs/`. The automatic key is printed
on stderr before enqueue, and returned as `key` in the JSON, including on interruption or export failure. To retry:

```sh
nai generate resume <key>                 # original location, even from a different folder
nai generate resume <key> -o another.zip  # override just for this export
```

Resume needs neither the draft nor the preset. It can enqueue a not-yet-accepted run; once the receipt is recorded it
only waits and optionally exports. A lost enqueue reply is recovered using the same host key. For automatic retries
of the original command, supply `--key harbor-01` from the beginning. A change to the draft, generation flags,
`--group`, `--prefix` or `--interval` under a saved key is refused (`run_key_conflict`); delivery options can change.
If freezing failed before a key was returned, fix the input and repeat the original command. Keep the local records
for recovery. None of these commands changes the queue's generation concurrency.

## Source images and references

A draft's `source` and each of its `references[]` name an image one of three ways:

| Image | Draft JSON | Flag |
| --- | --- | --- |
| A local PNG, JPEG or WebP | `{"file": "./crop.png"}` | `./crop.png`, `file:<path>` |
| A reference image of the library | `{"ref": "MK III", "group": "armor"}` (`group` optional) | `"MK III"` (exact name or ID), `ref:armor/MK III` |
| A history image | `{"history": "<id>"}` | `history:<id>` |

```json
{
  "scene": "knight in the rain",
  "source": {"file": "./crop.png"},
  "references": [
    {"ref": "MK III", "group": "armor"},
    {"file": "./face.png", "type": "character", "strength": 1}
  ]
}
```

```sh
nai generate --scene "rain" --source ./crop.png --ref "ref:armor/MK III" -o result.png
```

- `--source <image>` and `--ref <image|json>` (repeatable) work on `generate`, `resolve` and `prepare`; `--ref` adds to
  the draft's own `references`. A JSON value such as `'{"ref":"MK III","strength":2}'` carries settings for one
  reference.
- With a source and no mode the draft is i2i, and an i2i source without a strength uses 0.7 (`--strength` sets it).
  A source takes no reference settings.
- A reference image supplies its saved type, strength, `sameOutfit` (V5) and fidelity (V4.5); fields written on the
  entry win for that draw. A local file or history image defaults to `character` at strength 1. Types: `character`,
  `style`, `character_style`, `outfit` (V5). Vibe Transfer references are not queued.
- Paths are relative to the JSON file (for flags and stdin: to the working directory); `~/` works. Local images go
  straight to the app, not through the inbox. `resolve` pins the library revisions and writes absolute paths without
  uploading. A frozen run resumes even if a file or reference is gone since.
- A name used by several references must be qualified by group or ID; `nai` never picks one silently.

Reference images are managed with `nai ref`:

```sh
nai ref add ./armor.png --name "MK III" --group armor --type outfit --strength 1.8
nai ref add --from-history <historyId> --name "Pose"              # a history original
nai ref add --from-input <historyId> --slot reference:0 --name "Face"  # an input that image was made from
nai ref list --group armor --all
nai ref show "MK III"            # details, notes and how often history used it
nai ref uses "MK III"            # the history images that used it
nai ref save "MK III" -o copy.png  # the original (--thumb: a ≤384 px thumbnail)
nai ref set "MK III" --notes "plate armor, front"   # edit, --archive / --unarchive
nai ref rm "MK III" --preview    # what moving it to Recently deleted would affect
```

`<ref>` is an exact name or ID; `--group` selects within a group (`nai ref set` takes `--in-group` for that, since
`--group` there sets a new group). `set` edits at the current revision.

## A history image shared from the canvas

`nai ws` returns a top-level `handoff` even with `--full` or `--no-images`: `null` or the history original the user
explicitly shared with the agent (older clients may omit it). Previewing, starring or adopting a recipe does not
share it. Setting or clearing a handoff changes neither the canvas `revision` nor the image saved by default.

For example, given `{"historyId":"h1","historyRevision":7,"assetId":"path:h1"}`, use **that history revision**
(not the canvas revision) and the library `assetId` (not `nai ws --asset`):

```sh
nai asset read h1 --revision 7
nai asset image h1 --revision 7 --asset-id path:h1 --original
nai asset recipe h1 --revision 7 --replay -o draft.json
```

## Recipes as files

```sh
nai asset recipe <historyId> -o draft.json        # the image's settings as prepare_recipe arguments; prints a summary
nai asset recipe <historyId> --replay -o draft.json   # or: its mode, actual seed and captured inputs, bound exactly
# edit draft.json with any editor
nai prepare -f draft.json -o prepared.json        # freeze it; prepared.json holds {recipeId, recipeRevision, inputHash, mode}
nai enqueue -f prepared.json --key <requestKey> --count 2 --group <project> --wait done
nai queue result <batchId>                        # the batch's thumbnails as files
```

- `nai asset recipe` never prints the prompts. The model is written as `prepare_recipe` takes it: an image sent to the
  inpainting model names its base model, one made on V5 Full Medium names V5 Full with `effort: "medium"` (the values
  Medium fixes are left to it). `warnings` say what the record cannot give: the source of an i2i, enhance or inpaint
  image (`source_not_included`; an inpaint prompt often describes only the repainted area), a normalized model
  (`model_normalized`). How an image was made comes from its queue record or, for an image made with Generate in the
  app, from its `feature`. This settings-only recipe leaves out the source and the references (the summary's
  `references` says so); use `--replay` for them, or add `references` yourself. An upscale or a Director result has no
  recipe of its own: it is refused with `recipe_not_reproducible` (exit 1) and nothing is written. `--mode i2i|enhance` writes the image as the recipe's `source` (add `strength`, or
  `magnitude` and `scale`, which the image cannot give; enhance runs on High, so no `effort`, and the values Medium fixed
  are replaced by the app's High defaults: steps 28, k_euler_ancestral, UC preset 2, no negative); `--random-seed` writes
  `seed: null` instead of the image's seed.
- **Replay**: a history image made by this version keeps an `inputSnapshot` (`nai asset read <historyId>` shows it):
  its mode, settings and the exact source, mask and reference images it was sent with. `nai asset recipe <historyId>
  --replay` writes a recipe of the recorded mode with the actual seed, whose `source`, `mask` and `references[].image`
  are `{kind: "history_input", historyId, historyRevision, slot, index?, sha256}`: the captured bytes, not today's
  library entries. Upscale and Director results replay too. It is refused with `recipe_not_reproducible` (exit 1,
  `details.reasons`) for an image without a snapshot (made before), with Vibe Transfer or a 4× upscale, or whose
  recorded values the queue would change. `nai asset input-image <historyId> --slot source|mask|reference [--index n]
  [--original] -o <file>` saves one captured input (`--index` counts references from 0).
- `nai prepare` takes quick overrides without editing the file: `--seed <n|null>`, `--mode`, `--model`, `--width`,
  `--height`, `--steps`, `--set <key>=<json>` and `--unset <key>`; `--preview` checks without saving (an inpaint
  preview's mask picture is saved as an image); `--revise <recipeId> --expected-revision <n>` saves a new revision.
  `-o` may not name the `-f` file (also not through a link): that would lose the recipe; this is checked before
  anything is sent.
- `nai enqueue` takes several `-f` files (each a receipt, an array of receipts or `{items: […]}`) and
  `--recipe <id>:<revision>:<inputHash>`, with `--count`, `--seeds`, `--group`, `--prefix` and `--interval` (a count or
  seeds given both in a file and on the command line must agree, else exit 2). `--wait-seconds` (1–1200) is checked
  before the enqueue is sent; values the tool itself refuses (`--count 0`, `--count 201` …) answer
  `invalid_arguments` (exit 1) and nothing is queued. The rules of
  [Request keys and paid requests](mcp-tools.md#request-keys-and-paid-requests) apply unchanged: run an uncertain or
  interrupted enqueue again with the identical command and the same `--key`. With `--wait done|next` (and
  `--wait-seconds`, 1–1200) the answer is `{enqueue, batch}`. If the wait fails after the enqueue succeeded, the error
  is `wait_failed` (the wait's own error in `waitError`) and says that the batch is queued and to follow it with `nai
  queue read <batchId> --wait done`, with `enqueue` beside it; an interruption while waiting says the same, one during
  the enqueue itself says to repeat the command with the same key.

## Named batches

Save one `plan.json` instead of a file per image:

```json
{
  "defaults": {
    "mode": "t2i", "model": "nai-diffusion-5-full", "width": 896, "height": 1152,
    "sampler": "k_euler", "noiseSchedule": "karras", "steps": 28, "cfgScale": 5,
    "qualityPreset": "standard", "ucPreset": 3, "seed": null, "stylePrompt": "", "negativePrompt": ""
  },
  "items": [
    {"name": "dawn", "positivePrompt": "mountain lake at sunrise"},
    {"name": "dusk", "width": 1152, "height": 896, "positivePrompt": "city skyline at dusk"}
  ]
}
```

```sh
nai batch prepare -f plan.json -o prepared.json --jobs 4
# Only after success and checking warnings (the next command generates):
nai enqueue -f prepared.json --key views-01 --group views --prefix views --wait done --out ./views --zip --compact
```

`defaults` is optional. Each item replaces top-level fields, including entire arrays. Names are optional, numbered
`01`, `02`, … by default. Supplied names must be distinct file stems, not paths. All items must use one mode. Set `count` in the plan to keep draw names on re-export. No canvas, preview, revision or `seeds`. `--jobs` (1–8,
default 4) only controls concurrent preparation, never generation. On failure, already saved recipes can remain but
no receipt is written; do not use an older file at that path. Local names travel in the receipt, not the host queue.
Named export on enqueue uses one receipt alone. `--compact` on `enqueue` and `queue read` omits per-image paths and
seeds, keeping warnings and failures.

`--out` on enqueue requires `--wait done`. Folder export writes originals and `manifest.json` (history IDs and seeds);
`--zip` also writes a sibling `views.zip` of this export only. Existing output files are replaced. A partial batch
keeps its successful images in their original slots. Check `batch.status` and `export.exported`: an unfinished
batch or a batch without results skips export. After timeout, interruption while waiting, or output failure, **do not
regenerate**. Resume export by batch ID:

```sh
nai queue export <batchId> -f prepared.json --wait done --out ./views --zip
```

Use the same receipt for names (matched by position, not checked against recipe IDs), or omit `-f` for `item-001` etc.

## Images

Tools that return images — `queue result`, `asset image`, `asset censor --preview`, `prepare --preview` (inpaint),
`asset input-image`, `ref save`, `material cover`, `workspace read`, and `nai call` of those tools — never print them. Each image is
written to a new file named after the command and the time, with the extension of its type, in
`<project root>/.tmp/nai-cli/` (`--image-dir <dir>` for another folder), and the answer lists them in `savedImages`
(`[{file, mimeType, bytes}]`; queue thumbnails also name their file per result as `image`). `--out <file>` names the
file of a one-image command; `--out <folder>` (an existing folder, or any path ending in `/`) puts the images into that
folder under the usual names. An empty `--out`, `-o` or `-f` is a usage error.

**Writing files**: `nai` writes like any command-line tool — missing folders are created (the project root too), an
existing file is replaced, symbolic links are followed. Each file is written beside its target and renamed over it, so
it is never left half written. The one write `nai` refuses is `prepare -o` naming the `-f` recipe. `--force` is
accepted and changes nothing.

**Paths**: every file `nai` writes itself (`savedImages[].file`, `image`, `receiptFile`, the `file` of `asset recipe`)
is reported as an absolute path. Paths inside tool answers keep the server's convention: with `pathBase:
"project-root"` they are relative to the project root (`nai env` prints it). `nai`'s own error messages name files as
you gave them.

## Output and exit codes

| Exit | Meaning | stdout |
| --- | --- | --- |
| 0 | Success | The tool's answer (plus `savedImages`, `file` or `receiptFile`) |
| 1 | The tool answered an error — also its own argument checks (`invalid_arguments`: nothing was sent or queued) — or `asset recipe` found no recipe to write (`recipe_not_reproducible`, also an image `--replay` cannot remake), or the wait after a successful enqueue failed (`wait_failed`) | `{"ok":false,"error":{"code","message","details"?}}`, the server's own envelope ([Errors](mcp-tools.md#errors)) |
| 2 | `nai`'s own usage or local input error (unknown option, malformed number, `--wait-seconds` outside 1–1200, unreadable or invalid JSON — the error names the line and column, never the content —, over 16 MiB, `prepare -o` naming the `-f` file); no enqueue was attempted (a style lookup may have run) | `{"ok":false,"error":{"code","message"}}` |
| 3 | The call succeeded but an output file could not be written | `{"ok":false,"error":{…,"stage":"output"},"result":…}` |
| 4 | Internal error of `nai`, a working directory that is gone (`cwd_unavailable`), or the launcher found no app or build | `{"ok":false,"error":{…}}` |
| 130, 143 | Interrupted (SIGINT, SIGTERM); a write may or may not have happened | `{"ok":false,"error":{"code":"interrupted",…}}` |

A standalone `--help` or `-h` anywhere before `--` prints the help of the command it follows (exit 0), whatever else
the line holds; `--help`, `--version` and `skill` work even where the working directory is gone. `-f` and `@file` take
pipes and process substitutions (`nai prepare -f <(…)`) as well as files, up to 16 MiB. `--pretty` indents the JSON.

## Environment variables

| Variable | Effect |
| --- | --- |
| `NOVELAI_DATA_DIR` | The data folder (`--data-dir` wins) |
| `NOVELAI_PROJECT_ROOT` | The project root (`--project` wins) |
| `NOVELAI_MCP_AUTOSTART=0` | Never start the app (otherwise `nai` starts it exactly as the MCP server does) |
| `NOVELAI_CLI_CLIENT` | The caller name the app shows (default `nai-cli`) |

## Agent skill

[`novelai/skills/novelai-cli/SKILL.md`](../novelai/skills/novelai-cli/SKILL.md) is a short skill for agents that
support skill folders: copy the `novelai-cli` folder into your agent's skills. It tells the agent when to use `nai`
and to read `nai skill` once per session, so the detailed guide always matches the installed version.
