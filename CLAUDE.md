# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A local Node/Express tool that generates game art assets (pixel-art character sprites, portraits,
backstories, NPC chat) via the OpenAI API (`gpt-image-2` for images, `gpt-5.6`/`gpt-5.4-nano` for
text). No frontend framework or build step — server-rendered static HTML/CSS/vanilla JS served
directly from `public/`. All persistence is the filesystem (JSON + PNG files under `outputs/`),
no database.

## Commands

- Install: `npm install`
- Run: `npm start` (or `node server.js`) — serves on `http://localhost:3000` (or `$PORT`)
- No test suite, no lint/build step, and no `--watch`/nodemon configured — restart the server
  manually after editing server-side files (`server.js`, `lib/*`, `routes/*`). Frontend files in
  `public/` are served statically and just need a browser refresh.
- Requires `OPENAI_API_KEY` in `.env` (copy from `.env.example`); `lib/openaiClient.js` calls
  `process.exit(1)` at startup if it's missing.

## Architecture

### Request flow
`server.js` wires two routers under `/api`: `routes/generate.js` (simple one-shot image
generation, backs the "自由生成" free-generation tab) and `routes/character.js` (the multi-step
character pipeline — this is where almost all the logic lives). Static files are served from
`public/` at `/`, and generated assets are served from `outputs/` at `/outputs` (both dirs are
plain `express.static`).

### The character pipeline (`routes/character.js`)
A character is built through a fixed sequence of OpenAI image calls, each one an `images.edit`
call that uses the *previous* confirmed image as the reference so identity (colors, outfit,
hairstyle) stays consistent across steps:

1. **Concept** (`POST /character/concept`) — generate N front-facing standing candidates from a
   text prompt (`images.generate`). Creates the character record (`lib/store.js`) if none exists.
2. **Standing drafts** (`POST /character/standing`) — from a chosen front concept, generate a
   left-profile or back-view standing pose (`images.edit` with the concept as reference image).
   Can be regenerated multiple times per direction; drafts accumulate, user picks one.
3. **Direction confirm** (`POST /character/direction/confirm`) — locks in a standing pose for
   `front`/`left`/`back` and, from that confirmed pose, generates two walk-cycle contact frames
   (variants "A"/"B") in the same call. `right` is never generated — it's derived later by
   mirroring `left`.
4. **Sprite assembly** (`POST /character/sprite-assemble-auto`) — once all three directions
   (front/left/back) are confirmed, composites the final 4×4 spritesheet: mirrors `left` to
   produce `right`, arranges rows `down, left, right, up` (each row: `stand, A, stand, B`), and
   writes both the sheet PNG and a zip of individual frames.
5. **Portraits** (`POST /character/portrait`) — per-emotion bust portraits at higher pixel
   resolution than the body sprite. The `normal` emotion is derived from the original concept
   image; every other emotion is derived from the `normal` portrait (not the concept) so all six
   emotions share one rendering baseline instead of drifting independently.
6. **Life story** (`POST /character/life-story/generate`) — Chinese-language backstory generated
   from the character's concept prompt + game theme + a short seed prompt (`responses.create`,
   text model). Can also be hand-edited via `PATCH /character/life-story`.
7. **Chat** (`POST /character/chat`) — one turn of in-character NPC dialogue using a cheap text
   model, structured output (`CHAT_REPLY_SCHEMA`) returning `reply` + `mood` + `intimacyDelta`.
   Mood/intimacy persist on the character and feed back into the next turn's system prompt.
   `overrideSystemPrompt` lets the caller fully replace the auto-built system prompt (used by the
   frontend's prompt-debugging UI).

Every prompt-building function (`buildConceptPrompt`, `buildStandingSidePrompt`,
`buildWalkFramePrompt`, `buildPortraitPrompt`, etc.) is a long, carefully-tuned template string —
when changing character art style/pose behavior, edit these rather than the OpenAI call sites.
`buildWalkFramePrompt` in particular encodes non-obvious geometry rules (screen-relative
left/right instead of anatomical, since the character's own left/right flips once it faces the
camera vs. faces away; front/back uses perspective foreshortening while the side profile uses an
actual scissor step) — read its comments before touching walk-pose prompts.

### Concurrency and persistence
- `lib/queue.js` throttles concurrent OpenAI image calls (`OPENAI_CONCURRENCY`, default 2) and
  transparently retries transient network errors (ECONNRESET/ETIMEDOUT). All image and text model
  calls in the routes go through `queue.schedule(...)`.
- `lib/metaLock.js` serializes read-modify-write cycles on a given character's `meta.json` per
  `characterId`, so concurrent requests for the same character can't clobber each other with a
  stale read. Any route handler that mutates `meta.json` wraps the read+write in
  `metaLock.withLock(characterId, async () => { ... })`.
- `lib/store.js` owns the on-disk layout under `outputs/characters/<id>/` (`concepts/`,
  `spritesheet/` — with `standing/<direction>/` and `walkframes/<direction>/` subdirs —
  `portraits/`, `meta.json`) and validates/resolves all user-supplied file paths
  (`resolveConceptPath`, `resolveSpritesheetPath`) to prevent path traversal. `readMeta`
  backfills missing fields for characters created before newer meta shape additions (portraits,
  lifeStory, chat, etc.) — when adding a new meta field, add its backfill default here too.
- `lib/spriteSheet.js` (uses `sharp`) hard-downsamples all OpenAI output to the true native sprite
  resolution (50×100 per frame) so results are genuinely blocky pixel art rather than smoothed
  illustration with a pixel filter; also handles compositing the 4×4 sheet and horizontal
  mirroring for the derived `right` direction.

### Frontend (`public/`)
Plain vanilla JS, no bundler/framework. `character.js` is an IIFE driving the entire multi-step
character wizard UI (row-per-character, one call per pipeline step above, matching route names
closely). `app.js` drives the simple free-generation tab. `nav.js`/`theme.js` are small shared
utilities. The "场景生成" (scene generation) tab exists in `index.html` as a UI stub with no
backing route or JS wiring yet.

### Data & secrets
`outputs/` (generated character assets) and `.env` are gitignored — treat `outputs/` as disposable
generated state, not source.
