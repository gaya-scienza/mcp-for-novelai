---
name: novelai-cli
description: Use the installed `nai` CLI to generate and export images, resume a run, or work with NovelAI styles, tags, the library, the queue and the canvas.
---

# MCP for NovelAI

Run `nai skill` once per session for the installed version’s workflow. Check `nai <command> --help` for individual options.

For a new image or batch, use `nai generate -f draft.json -o <target>`. Use `prepare` and `enqueue` separately when you need a frozen recipe, a canvas capture or explicit seed lists.

`generate` and `enqueue` can spend Anlas. Each keyless `generate` starts a new run. To continue an existing run, use `nai generate resume <key>`. For an uncertain `enqueue`, repeat the original command with the same key.

Check the batch status and exported image count before reporting completion. To export an existing batch, use `nai queue export`.
