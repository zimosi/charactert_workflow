const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const OUTPUT_ROOT = path.join(__dirname, '..', 'outputs');
const CHARACTERS_ROOT = path.join(OUTPUT_ROOT, 'characters');

const CHARACTER_ID_PATTERN = /^[0-9]+-[0-9a-f]{6}$/;
const CONCEPT_FILE_PATTERN = /^\d{3}\.png$/;

function makeCharacterId() {
  return `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

function isValidCharacterId(id) {
  return typeof id === 'string' && CHARACTER_ID_PATTERN.test(id);
}

function isValidConceptFile(file) {
  return typeof file === 'string' && CONCEPT_FILE_PATTERN.test(file);
}

function charDir(id) {
  return path.join(CHARACTERS_ROOT, id);
}

function conceptsDir(id) {
  return path.join(charDir(id), 'concepts');
}

function spritesheetDir(id) {
  return path.join(charDir(id), 'spritesheet');
}

function portraitsDir(id) {
  return path.join(charDir(id), 'portraits');
}

function metaPath(id) {
  return path.join(charDir(id), 'meta.json');
}

async function readMeta(id) {
  const raw = await fs.readFile(metaPath(id), 'utf8');
  const meta = JSON.parse(raw);
  // Backfill fields for characters created before this shape existed.
  if (!meta.standingDrafts) meta.standingDrafts = { left: [], back: [] };
  if (!meta.confirmedStanding) meta.confirmedStanding = { front: null, left: null, back: null };
  if (!meta.walkFrames) meta.walkFrames = { front: null, left: null, back: null };
  if (!Array.isArray(meta.spritesheets)) meta.spritesheets = [];
  if (typeof meta.name !== 'string') meta.name = '';
  if (!meta.portraits) {
    meta.portraits = { normal: null, happy: null, sad: null, shocked: null, angry: null, shy: null };
  }
  if (!meta.lifeStory) {
    meta.lifeStory = { text: '', seedPrompt: '', updatedAt: null };
  }
  if (!meta.chat) {
    meta.chat = { history: [], mood: 'normal', intimacy: 0 };
  }
  return meta;
}

async function writeMeta(id, meta) {
  await fs.writeFile(metaPath(id), JSON.stringify(meta, null, 2), 'utf8');
}

async function createCharacter() {
  const id = makeCharacterId();
  await fs.mkdir(conceptsDir(id), { recursive: true });
  await fs.mkdir(spritesheetDir(id), { recursive: true });
  await fs.mkdir(portraitsDir(id), { recursive: true });
  const meta = {
    id,
    name: '',
    createdAt: new Date().toISOString(),
    concepts: [],
    standingDrafts: { left: [], back: [] },
    confirmedStanding: { front: null, left: null, back: null },
    walkFrames: { front: null, left: null, back: null },
    spritesheets: [],
    portraits: { normal: null, happy: null, sad: null, shocked: null, angry: null, shy: null },
    lifeStory: { text: '', seedPrompt: '', updatedAt: null },
    chat: { history: [], mood: 'normal', intimacy: 0 },
  };
  await writeMeta(id, meta);
  return meta;
}

async function characterExists(id) {
  try {
    await fs.access(charDir(id));
    return true;
  } catch {
    return false;
  }
}

/** Resolves a concept file to an absolute path, guarding against path traversal. */
function resolveConceptPath(id, file) {
  const resolved = path.join(conceptsDir(id), file);
  if (path.dirname(resolved) !== conceptsDir(id)) {
    throw new Error('Invalid concept file path');
  }
  return resolved;
}

/** Resolves any relative path under a character's spritesheet dir, guarding against path traversal. */
function resolveSpritesheetPath(id, relativePath) {
  const base = spritesheetDir(id);
  const resolved = path.join(base, relativePath);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new Error('Invalid spritesheet path');
  }
  return resolved;
}

module.exports = {
  OUTPUT_ROOT,
  CHARACTERS_ROOT,
  makeCharacterId,
  isValidCharacterId,
  isValidConceptFile,
  charDir,
  conceptsDir,
  spritesheetDir,
  portraitsDir,
  metaPath,
  readMeta,
  writeMeta,
  createCharacter,
  characterExists,
  resolveConceptPath,
  resolveSpritesheetPath,
};
