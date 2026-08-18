const express = require('express');
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const { ZipArchive } = require('archiver');
const { toFile } = require('openai');
const openai = require('../lib/openaiClient');
const store = require('../lib/store');
const spriteSheet = require('../lib/spriteSheet');
const queue = require('../lib/queue');
const metaLock = require('../lib/metaLock');

const router = express.Router();

const DEFAULT_BG = '#ffffff';
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const ALLOWED_QUALITY = new Set(['low', 'medium', 'high', 'auto']);
const DIRECTIONS = ['front', 'left', 'back'];
const STANDING_SIZE = '1024x2048'; // matches the 1:2 aspect of the native sprite resolution

const TEXT_MODEL = 'gpt-5.6';
const MAX_LIFE_STORY_CHARS = 6000;

const CHAT_MODEL = 'gpt-5.4-nano'; // OpenAI's cheapest text model - plenty for short NPC chat replies
const MAX_CHAT_MESSAGE_CHARS = 500;
const MAX_CHAT_HISTORY = 40; // messages kept for context + persisted (20 exchanges)
const MOODS = ['normal', 'happy', 'sad', 'shocked', 'angry', 'shy'];

const PORTRAIT_SIZE = 256; // native resolution for bust portraits - bigger than the 150px chibi
// sprite scale so real facial detail survives, but still hard-pixelated (not smooth/realistic).
const PORTRAIT_STYLE_CLAUSE =
  `detailed pixel art character portrait, retro video game style but with a larger, more detailed ` +
  `pixel canvas than a tiny chibi sprite - think 32-bit/HD pixel-art era portraits (like Octopath ` +
  `Traveler or a detailed SNES-era character portrait). Still built from visible square pixels with ` +
  `no smooth anti-aliasing or photographic blending, but with enough resolution and shading ` +
  `gradations to render real facial detail: distinctly pixel-shaded eyes with visible highlights, ` +
  `individually shaded clumps of hair, clear eyebrows, nose, and mouth shapes, subtle pixel-` +
  `dithered skin shading. Normal, readable human head/face proportions for this close-up bust ` +
  `portrait (not an exaggerated oversized chibi head). Emphasize this specific character's ` +
  `distinctive features so they are clearly recognizable. `;
const EMOTIONS = ['normal', 'happy', 'sad', 'shocked', 'angry', 'shy'];
const EMOTION_DESCRIPTIONS = {
  normal: 'a warm, friendly, gentle smile - relaxed and pleasant, a calm default expression with soft smiling eyes',
  happy: 'a big genuine happy smile, bright cheerful eyes, joyful expression',
  sad: 'a sad, downcast expression - drooping eyes, a slight frown, corners of the mouth turned down',
  shocked: 'a shocked, surprised expression - wide open eyes, raised eyebrows, mouth open in an "O" shape',
  angry: 'an angry expression - furrowed eyebrows, a scowl or gritted teeth, intense narrowed eyes',
  shy: 'a shy, bashful expression - a light blush on the cheeks, eyes looking slightly away or downward, a small embarrassed smile',
};

function pad3(n) {
  return String(n).padStart(3, '0');
}

const PIXEL_ART_STYLE_CLAUSE =
  `extremely low-resolution retro video game sprite art, equivalent to a native ` +
  `${spriteSheet.NATIVE_FRAME_W}x${spriteSheet.NATIVE_FRAME_H} pixel sprite scaled up, thick ` +
  `chunky square pixels, hard jagged blocky edges, flat cel-shaded areas of solid color, ` +
  `no gradients, no soft shading, no anti-aliasing, no fine linework or texture detail, a very ` +
  `limited color palette, simple bold silhouette, chibi proportions (oversized head, short body) ` +
  `like a classic 16-bit RPG character sprite (e.g. Stardew Valley, SNES-era RPGs). `;

function buildConceptPrompt(userPrompt, backgroundColor, theme) {
  const themeClause =
    typeof theme === 'string' && theme.trim()
      ? `This character belongs to a video game set in: ${theme.trim()}. Its design (clothing, props, colors) should fit that setting. `
      : '';
  return (
    `${themeClause}${PIXEL_ART_STYLE_CLAUSE}single full-body game character, standing idle pose, ` +
    `front-facing, centered in frame, flat solid ${backgroundColor} background, ` +
    `no ground shadow, no text, no watermark, no border. Character description: ${userPrompt.trim()}`
  );
}

function buildStandingSidePrompt(backgroundColor, extraPrompt) {
  const extra = typeof extraPrompt === 'string' && extraPrompt.trim() ? ` ${extraPrompt.trim()}` : '';
  return (
    `${PIXEL_ART_STYLE_CLAUSE}Using the exact same character shown in the reference image - ` +
    `identical colors, outfit, hairstyle, and proportions - draw the SAME character standing ` +
    `completely still in a full LEFT-facing side profile (a 90 degree side view, the character ` +
    `facing toward the left edge of the frame), relaxed idle pose, both feet roughly together on ` +
    `the ground, both arms hanging relaxed at the sides, on the same flat solid ${backgroundColor} ` +
    `background as the reference image. Centered in frame, leaving a clear empty margin of at ` +
    `least 10% around the character on every side. No walking pose, no motion blur, no gridlines, ` +
    `no labels, no extra characters, no text.${extra}`
  );
}

function buildStandingBackPrompt(backgroundColor, extraPrompt) {
  const extra = typeof extraPrompt === 'string' && extraPrompt.trim() ? ` ${extraPrompt.trim()}` : '';
  return (
    `${PIXEL_ART_STYLE_CLAUSE}Using the exact same character shown in the reference image - ` +
    `identical colors, outfit, hairstyle, and proportions - draw the SAME character standing ` +
    `completely still viewed from directly BEHIND (a back view, the character facing away from ` +
    `the camera), relaxed idle pose, both feet roughly together on the ground, both arms hanging ` +
    `relaxed at the sides, on the same flat solid ${backgroundColor} background as the reference ` +
    `image. Centered in frame, leaving a clear empty margin of at least 10% around the character ` +
    `on every side. No walking pose, no motion blur, no gridlines, no labels, no extra characters, ` +
    `no text.${extra}`
  );
}

// A single mid-stride "contact" pose, generated FROM a confirmed standing pose so the facing
// direction, camera angle and background come along for free from the reference image.
//
// Uses screen-relative ("left/right side of the IMAGE") instead of anatomical left/right,
// because anatomical labels are ambiguous once the character can face the camera or face away
// (the character's own left ends up on the viewer's right when facing forward) - that ambiguity
// was causing both variants to collapse onto the same pose for the front/back directions.
//
// front/back use PERSPECTIVE FORESHORTENING (forward leg/arm looks shorter/bigger), not a sideways
// scissor step - a leg stepping straight at the camera doesn't spread sideways, it just looks
// visually shorter as it comes toward the viewer. Only the true side profile ("left") actually
// spreads the legs apart in the image, since that's the real silhouette from that camera angle.
function buildWalkFramePrompt(backgroundColor, variant, direction, extraPrompt) {
  const extra = typeof extraPrompt === 'string' && extraPrompt.trim() ? ` ${extraPrompt.trim()}` : '';
  const isSideProfile = direction === 'left';

  let poseClause;
  let geometryNote;

  if (isSideProfile) {
    poseClause =
      variant === 'A'
        ? `the leg on the LEFT SIDE OF THE IMAGE is stepped forward, straight and fully extended ` +
          `(NOT bent at the knee), foot touching the ground; the leg on the RIGHT SIDE OF THE IMAGE ` +
          `is extended straight backward (NOT bent at the knee), heel lifted off the ground - like a ` +
          `simple scissor step. At the same time, the arm on the RIGHT SIDE OF THE IMAGE swings ` +
          `clearly forward in front of the body, and the arm on the LEFT SIDE OF THE IMAGE swings ` +
          `clearly backward behind the body`
        : `the leg on the RIGHT SIDE OF THE IMAGE is stepped forward, straight and fully extended ` +
          `(NOT bent at the knee), foot touching the ground; the leg on the LEFT SIDE OF THE IMAGE ` +
          `is extended straight backward (NOT bent at the knee), heel lifted off the ground - like a ` +
          `simple scissor step. At the same time, the arm on the LEFT SIDE OF THE IMAGE swings ` +
          `clearly forward in front of the body, and the arm on the RIGHT SIDE OF THE IMAGE swings ` +
          `clearly backward behind the body`;
    geometryNote =
      `Both legs must stay perfectly straight and rigid, like two simple straight cylinders/rectangles ` +
      `from hip to foot - do NOT bend, curve, twist, warp, blend, or merge the legs together, and do ` +
      `NOT draw a bent knee on either leg. Each leg must be a clean, simple, undistorted shape, ` +
      `clearly separated from the other leg with visible empty background between them. The two feet ` +
      `must be at clearly different heights/positions - one forward and down, one back and lifted - ` +
      `this must NOT look like a symmetrical standing pose.`;
  } else {
    poseClause =
      variant === 'A'
        ? `the leg on the LEFT SIDE OF THE IMAGE is the one stepping forward, toward the viewer; the ` +
          `leg on the RIGHT SIDE OF THE IMAGE is the straight support leg planted on the ground, ` +
          `normal full length. At the same time, the arm on the RIGHT SIDE OF THE IMAGE swings ` +
          `forward - bent slightly at the elbow, hand positioned in front of the torso at around ` +
          `waist height, close to/slightly overlapping the body's silhouette; the arm on the LEFT ` +
          `SIDE OF THE IMAGE swings backward - hanging straight, away from the torso, clearly ` +
          `separated from the body's silhouette with visible background between the arm and the body`
        : `the leg on the RIGHT SIDE OF THE IMAGE is the one stepping forward, toward the viewer; the ` +
          `leg on the LEFT SIDE OF THE IMAGE is the straight support leg planted on the ground, ` +
          `normal full length. At the same time, the arm on the LEFT SIDE OF THE IMAGE swings ` +
          `forward - bent slightly at the elbow, hand positioned in front of the torso at around ` +
          `waist height, close to/slightly overlapping the body's silhouette; the arm on the RIGHT ` +
          `SIDE OF THE IMAGE swings backward - hanging straight, away from the torso, clearly ` +
          `separated from the body's silhouette with visible background between the arm and the body`;
    geometryNote =
      `This is a front/back-facing walk toward or away from the camera, NOT a side view - the legs ` +
      `must NOT spread apart sideways like a scissor step, there is no sideways gap between them. ` +
      `Instead, use perspective foreshortening: the forward-stepping leg is moving straight at the ` +
      `viewer, so it must look visually SHORTER and more compressed than the support leg (its foot ` +
      `sits higher up, closer to the hip/body, not spread out to the side). The two arms must be ` +
      `CLEARLY DIFFERENT from each other in this frame - one swung forward and in toward the body ` +
      `(as described above), the other hanging straight down and away from the body - this contrast ` +
      `in ARM POSITION (not size) is what shows the arm swing; do NOT keep both arms hanging in the ` +
      `same identical resting position. Keep both hands close to their NORMAL size the whole time - ` +
      `no arm should look oversized or bigger than the head, only their position changes. The ` +
      `backward leg keeps its normal size. Both legs must still be clean, straight, undistorted ` +
      `shapes - no bent knees, no twisting, no merged limbs, just shorter vs. longer due to ` +
      `perspective.`;
  }

  const forwardSide = variant === 'A' ? 'LEFT' : 'RIGHT';
  const backSide = variant === 'A' ? 'RIGHT' : 'LEFT';

  return (
    `${PIXEL_ART_STYLE_CLAUSE}Using the exact same character shown in the reference image - ` +
    `identical colors, outfit, hairstyle, proportions, facing direction/camera angle, scale, and ` +
    `the same flat solid ${backgroundColor} background - change ONLY the pose to a mid-stride ` +
    `walking contact pose, described using image/screen coordinates (not anatomical body-relative ` +
    `left/right, since those are ambiguous once the character faces the camera or faces away): ` +
    `${poseClause}. ${geometryNote} The forward-swinging arm must always be on the opposite side of ` +
    `the image from the forward-stepping leg, never the same side (avoid an unnatural "same-side ` +
    `gait" / "顺拐"). CRITICAL, double-check before finalizing: in THIS image, the leg on the ` +
    `${forwardSide} SIDE OF THE IMAGE is the one forward/closer to the camera, and the leg on the ` +
    `${backSide} SIDE OF THE IMAGE is the one trailing/back - do not swap these, do not default to ` +
    `the same leg forward regardless of which variant this is. Keep everything else about the ` +
    `character and background completely unchanged from the reference image, same scale and ` +
    `margins. No gridlines, no labels, no extra characters, no text.${extra}`
  );
}

// A bust portrait (head/shoulders/upper chest) for dialogue-box UI use, one per emotion.
// Used to bootstrap the very first portrait (normal) from the original chibi sprite concept.
function buildPortraitPrompt(backgroundColor, emotion, extraPrompt) {
  const extra = typeof extraPrompt === 'string' && extraPrompt.trim() ? ` ${extraPrompt.trim()}` : '';
  return (
    `${PORTRAIT_STYLE_CLAUSE}Using the same character shown in the reference image - keep the ` +
    `same identity: hair color and style, eye color, outfit/colors, and any distinctive ` +
    `accessories - render a more detailed, higher-resolution pixel-art close-up of them. Draw a ` +
    `bust portrait (head, shoulders, and upper chest only, cropped just below the chest, front-` +
    `facing, looking directly at the viewer), on a flat solid ${backgroundColor} background. The ` +
    `facial expression should be: ` +
    `${EMOTION_DESCRIPTIONS[emotion]}. Centered in frame, leaving a small margin around the head ` +
    `and shoulders. No gridlines, no labels, no extra characters, no text.${extra}`
  );
}

// Used for every OTHER emotion once the "normal" portrait exists - edits that portrait directly
// (rather than re-deriving from the chibi sprite each time) so all 6 emotions share one exact
// art rendering baseline and only the expression changes, instead of drifting between calls.
function buildPortraitFromNormalPrompt(backgroundColor, emotion, extraPrompt) {
  const extra = typeof extraPrompt === 'string' && extraPrompt.trim() ? ` ${extraPrompt.trim()}` : '';
  return (
    `${PORTRAIT_STYLE_CLAUSE}Using the exact same character bust portrait shown in the reference ` +
    `image - identical art style and pixel-art rendering technique, identical colors, hairstyle, ` +
    `outfit, proportions, framing (bust: head/shoulders/upper chest), camera angle, and the same ` +
    `flat solid ${backgroundColor} background - change ONLY the facial expression to: ` +
    `${EMOTION_DESCRIPTIONS[emotion]}. Nothing else about the image should change. No gridlines, ` +
    `no labels, no extra characters, no text.${extra}`
  );
}

function buildLifeStoryPrompt(characterDescription, theme, seedPrompt) {
  const themeClause = theme && theme.trim() ? `游戏世界设定：${theme.trim()}\n` : '';
  const descClause = characterDescription && characterDescription.trim()
    ? `角色外观/初始设定：${characterDescription.trim()}\n`
    : '';
  const seedClause = seedPrompt && seedPrompt.trim()
    ? `关于这个角色，需要重点包含/围绕的内容：${seedPrompt.trim()}\n`
    : '';
  return (
    `你是一位游戏角色背景故事撰写者。请根据下面的信息，为这个游戏 NPC 撰写一段人生轨迹（背景故事），` +
    `用于游戏内 NPC 对话时的角色设定参考。\n\n` +
    `${themeClause}${descClause}${seedClause}\n` +
    `写作要求：\n` +
    `- 中文写作，第三人称\n` +
    `- 内容需要符合上面给出的游戏世界设定和角色外观设定，不要跑题\n` +
    `- 覆盖：出身背景、成长经历、来到当前场景/职位的原因、性格特点、说话习惯或口头禅、可能藏着的秘密或未了心愿\n` +
    `- 篇幅 300-600 字左右，文笔生动自然，避免空洞的形容词堆砌\n` +
    `- 只输出正文内容，不要标题、不要任何额外说明或前后缀`
  );
}

function buildChatSystemPrompt(characterDescription, lifeStoryText, theme, mood, intimacy) {
  const themeClause = theme && theme.trim() ? `游戏世界设定：${theme.trim()}\n` : '';
  const descClause = characterDescription && characterDescription.trim()
    ? `角色外观/初始设定：${characterDescription.trim()}\n`
    : '';
  const storyClause = lifeStoryText && lifeStoryText.trim()
    ? `角色人生轨迹（背景故事）：${lifeStoryText.trim()}\n`
    : '';
  return (
    `你正在扮演一个游戏 NPC，请完全代入这个角色的第一人称视角与玩家对话，符合角色的身份、性格、说话习惯。\n\n` +
    `${themeClause}${descClause}${storyClause}\n` +
    `当前状态：心情=${mood}，与玩家的关系亲密度=${intimacy}（范围 -100 到 100，越高越亲密友好，越低越冷淡或敌对）。` +
    `回复的语气要符合当前的心情和亲密度。\n\n` +
    `每次回复请同时给出：\n` +
    `1. reply：角色说的话，中文，第一人称，口语化，一般 1-3 句话，符合角色性格，不要长篇大论\n` +
    `2. mood：这句回复之后角色的心情，从 normal/happy/sad/shocked/angry/shy 中选一个\n` +
    `3. intimacyDelta：这轮对话让亲密度变化多少，一个 -10 到 10 之间的整数（友好/关心/有趣的话给正数，冒犯/无聊/敌意的话给负数或0，普通寒暄给0或小的正数）`
  );
}

async function zipSpritesheet(zipAbsPath, finalBuffer, frames) {
  await new Promise((resolve, reject) => {
    const output = fsSync.createWriteStream(zipAbsPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    archive.append(finalBuffer, { name: 'spritesheet_4x4.png' });
    frames.forEach((f) => archive.append(f.native, { name: `frames/${f.name}` }));
    archive.finalize();
  });
}

// GET /api/character/:id - rehydrate a session (e.g. after a page refresh)
router.get('/character/:id', async (req, res) => {
  const { id } = req.params;
  if (!store.isValidCharacterId(id) || !(await store.characterExists(id))) {
    return res.status(404).json({ error: 'character not found' });
  }
  try {
    const meta = await store.readMeta(id);
    res.json({ characterId: id, meta });
  } catch (err) {
    console.error('Failed to read character meta:', err);
    res.status(500).json({ error: 'failed to load character' });
  }
});

// PATCH /api/character/:id/name - rename a character
router.patch('/character/:id/name', async (req, res) => {
  const { id } = req.params;
  const { name } = req.body || {};
  if (!store.isValidCharacterId(id) || !(await store.characterExists(id))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (typeof name !== 'string' || name.length > 40) {
    return res.status(400).json({ error: 'name must be a string up to 40 characters' });
  }

  try {
    const finalName = await metaLock.withLock(id, async () => {
      const meta = await store.readMeta(id);
      meta.name = name.trim();
      await store.writeMeta(id, meta);
      return meta.name;
    });
    res.json({ characterId: id, name: finalName });
  } catch (err) {
    console.error('Failed to rename character:', err);
    res.status(500).json({ error: 'failed to rename character' });
  }
});

// DELETE /api/character/:id/concept/:file - remove a candidate the user doesn't want to keep
router.delete('/character/:id/concept/:file', async (req, res) => {
  const { id, file } = req.params;
  if (!store.isValidCharacterId(id) || !(await store.characterExists(id))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (!store.isValidConceptFile(file)) {
    return res.status(400).json({ error: 'invalid conceptFile' });
  }

  try {
    const found = await metaLock.withLock(id, async () => {
      const meta = await store.readMeta(id);
      const idx = meta.concepts.findIndex((c) => c.file === file);
      if (idx === -1) return false;

      const absPath = store.resolveConceptPath(id, file);
      await fs.unlink(absPath).catch(() => {});
      meta.concepts.splice(idx, 1);
      await store.writeMeta(id, meta);
      return true;
    });

    if (!found) return res.status(404).json({ error: 'concept not found' });
    res.json({ characterId: id, deleted: file });
  } catch (err) {
    console.error('Failed to delete concept:', err);
    res.status(500).json({ error: 'failed to delete concept' });
  }
});

const DEFAULT_CONCEPT_COUNT = 5;
const MAX_CONCEPT_COUNT = 8;

// POST /api/character/concept - generate a batch of standing concept candidates to choose from
router.post('/character/concept', async (req, res) => {
  const { characterId, prompt, backgroundColor, quality, theme, count } = req.body || {};

  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'prompt is required' });
  }
  if (prompt.length > 2000) {
    return res.status(400).json({ error: 'prompt is too long (max 2000 chars)' });
  }
  if (typeof theme === 'string' && theme.length > 300) {
    return res.status(400).json({ error: 'theme is too long (max 300 chars)' });
  }

  const bg = HEX_COLOR_PATTERN.test(backgroundColor || '') ? backgroundColor : DEFAULT_BG;
  const finalQuality = ALLOWED_QUALITY.has(quality) ? quality : 'low';
  const finalCount =
    Number.isInteger(count) && count >= 1 && count <= MAX_CONCEPT_COUNT ? count : DEFAULT_CONCEPT_COUNT;

  try {
    let id = characterId;
    if (!id || !store.isValidCharacterId(id) || !(await store.characterExists(id))) {
      const created = await store.createCharacter();
      id = created.id;
    }

    const finalPrompt = buildConceptPrompt(prompt, bg, theme);
    const result = await queue.schedule(() =>
      openai.images.generate({
        model: 'gpt-image-2',
        prompt: finalPrompt,
        size: '1024x2048',
        quality: finalQuality,
        n: finalCount,
      })
    );

    const nativeBuffers = await Promise.all(
      result.data.map((item) => spriteSheet.toNativePixelArt(Buffer.from(item.b64_json, 'base64')))
    );

    const concepts = await metaLock.withLock(id, async () => {
      const meta = await store.readMeta(id);
      const out = [];
      for (const buffer of nativeBuffers) {
        const seq = meta.concepts.length + 1;
        const fileName = `${pad3(seq)}.png`;
        await fs.writeFile(path.join(store.conceptsDir(id), fileName), buffer);

        const entry = {
          file: fileName,
          prompt: prompt.trim(),
          theme: typeof theme === 'string' ? theme.trim() : '',
          backgroundColor: bg,
          createdAt: new Date().toISOString(),
        };
        meta.concepts.push(entry);
        out.push({ ...entry, url: `/outputs/characters/${id}/concepts/${fileName}` });
      }
      await store.writeMeta(id, meta);
      return out;
    });

    res.json({ characterId: id, concepts });
  } catch (err) {
    console.error('Character concept generation failed:', err);
    const message = err?.error?.message || err?.message || 'Character concept generation failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

// POST /api/character/standing - generate/regenerate a single left or back standing draft
router.post('/character/standing', async (req, res) => {
  const { characterId, conceptFile, direction, extraPrompt, quality } = req.body || {};

  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (!store.isValidConceptFile(conceptFile)) {
    return res.status(400).json({ error: 'invalid conceptFile' });
  }
  if (direction !== 'left' && direction !== 'back') {
    return res.status(400).json({ error: 'direction must be "left" or "back"' });
  }
  if (typeof extraPrompt === 'string' && extraPrompt.length > 1000) {
    return res.status(400).json({ error: 'extraPrompt is too long (max 1000 chars)' });
  }

  const finalQuality = ALLOWED_QUALITY.has(quality) ? quality : 'low';

  try {
    const meta = await store.readMeta(characterId);
    const conceptEntry = meta.concepts.find((c) => c.file === conceptFile);
    if (!conceptEntry) {
      return res.status(404).json({ error: 'concept not found for this character' });
    }
    const bg = conceptEntry.backgroundColor;

    const conceptAbsPath = store.resolveConceptPath(characterId, conceptFile);
    const referenceBuffer = await fs.readFile(conceptAbsPath);
    const prompt =
      direction === 'left' ? buildStandingSidePrompt(bg, extraPrompt) : buildStandingBackPrompt(bg, extraPrompt);

    const result = await queue.schedule(async () =>
      openai.images.edit({
        model: 'gpt-image-2',
        image: await toFile(referenceBuffer, 'reference.png', { type: 'image/png' }),
        prompt,
        size: STANDING_SIZE,
        quality: finalQuality,
        n: 1,
      })
    );

    const native = await spriteSheet.toNativePixelArt(Buffer.from(result.data[0].b64_json, 'base64'));

    const dir = path.join(store.spritesheetDir(characterId), 'standing', direction);
    await fs.mkdir(dir, { recursive: true });

    const entry = await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      const drafts = freshMeta.standingDrafts[direction] || [];
      const seq = drafts.length + 1;
      const fileName = `${pad3(seq)}.png`;
      await fs.writeFile(path.join(dir, fileName), native);

      const draftEntry = { file: fileName, backgroundColor: bg, createdAt: new Date().toISOString() };
      freshMeta.standingDrafts[direction] = [...drafts, draftEntry];
      await store.writeMeta(characterId, freshMeta);
      return draftEntry;
    });

    res.json({
      characterId,
      direction,
      standing: {
        ...entry,
        url: `/outputs/characters/${characterId}/spritesheet/standing/${direction}/${entry.file}`,
      },
    });
  } catch (err) {
    console.error('Standing pose generation failed:', err);
    const message = err?.error?.message || err?.message || 'Standing pose generation failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

// POST /api/character/direction/confirm - lock in a direction's standing pose, then generate its 2 walk frames
router.post('/character/direction/confirm', async (req, res) => {
  const { characterId, direction, standingFile, extraPrompt, quality } = req.body || {};

  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (!DIRECTIONS.includes(direction)) {
    return res.status(400).json({ error: 'invalid direction' });
  }
  if (typeof standingFile !== 'string' || !standingFile) {
    return res.status(400).json({ error: 'standingFile is required' });
  }
  if (typeof extraPrompt === 'string' && extraPrompt.length > 1000) {
    return res.status(400).json({ error: 'extraPrompt is too long (max 1000 chars)' });
  }

  const finalQuality = ALLOWED_QUALITY.has(quality) ? quality : 'low';

  try {
    const meta = await store.readMeta(characterId);

    let referenceAbsPath;
    let bg;
    if (direction === 'front') {
      if (!store.isValidConceptFile(standingFile)) {
        return res.status(400).json({ error: 'invalid standingFile for front' });
      }
      const conceptEntry = meta.concepts.find((c) => c.file === standingFile);
      if (!conceptEntry) return res.status(404).json({ error: 'concept not found' });
      bg = conceptEntry.backgroundColor;
      referenceAbsPath = store.resolveConceptPath(characterId, standingFile);
    } else {
      const draftEntry = (meta.standingDrafts[direction] || []).find((d) => d.file === standingFile);
      if (!draftEntry) return res.status(404).json({ error: 'standing draft not found' });
      bg = draftEntry.backgroundColor;
      referenceAbsPath = store.resolveSpritesheetPath(characterId, path.join('standing', direction, standingFile));
    }

    const referenceBuffer = await fs.readFile(referenceAbsPath);

    const [resultA, resultB] = await Promise.all([
      queue.schedule(async () =>
        openai.images.edit({
          model: 'gpt-image-2',
          image: await toFile(referenceBuffer, 'reference.png', { type: 'image/png' }),
          prompt: buildWalkFramePrompt(bg, 'A', direction, extraPrompt),
          size: STANDING_SIZE,
          quality: finalQuality,
          n: 1,
        })
      ),
      queue.schedule(async () =>
        openai.images.edit({
          model: 'gpt-image-2',
          image: await toFile(referenceBuffer, 'reference.png', { type: 'image/png' }),
          prompt: buildWalkFramePrompt(bg, 'B', direction, extraPrompt),
          size: STANDING_SIZE,
          quality: finalQuality,
          n: 1,
        })
      ),
    ]);

    const nativeA = await spriteSheet.toNativePixelArt(Buffer.from(resultA.data[0].b64_json, 'base64'));
    const nativeB = await spriteSheet.toNativePixelArt(Buffer.from(resultB.data[0].b64_json, 'base64'));

    const dir = path.join(store.spritesheetDir(characterId), 'walkframes', direction);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'A.png'), nativeA);
    await fs.writeFile(path.join(dir, 'B.png'), nativeB);

    await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      freshMeta.confirmedStanding[direction] = { file: standingFile, backgroundColor: bg };
      freshMeta.walkFrames[direction] = { A: 'A.png', B: 'B.png', createdAt: new Date().toISOString() };
      await store.writeMeta(characterId, freshMeta);
    });

    const standingUrl =
      direction === 'front'
        ? `/outputs/characters/${characterId}/concepts/${standingFile}`
        : `/outputs/characters/${characterId}/spritesheet/standing/${direction}/${standingFile}`;
    const base = `/outputs/characters/${characterId}/spritesheet/walkframes/${direction}`;

    res.json({
      characterId,
      direction,
      standing: { file: standingFile, url: standingUrl },
      walkA: { url: `${base}/A.png` },
      walkB: { url: `${base}/B.png` },
    });
  } catch (err) {
    console.error('Direction confirm failed:', err);
    const message = err?.error?.message || err?.message || 'Direction confirm failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

// POST /api/character/sprite-assemble-auto - build the final 4x4 sheet once all 3 directions are confirmed
router.post('/character/sprite-assemble-auto', async (req, res) => {
  const { characterId } = req.body || {};
  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }

  try {
    const meta = await store.readMeta(characterId);
    const missing = DIRECTIONS.filter((d) => !meta.confirmedStanding[d] || !meta.walkFrames[d]);
    if (missing.length > 0) {
      return res.status(400).json({ error: `missing confirmed directions: ${missing.join(', ')}` });
    }

    const readStanding = async (direction) => {
      const info = meta.confirmedStanding[direction];
      const absPath =
        direction === 'front'
          ? store.resolveConceptPath(characterId, info.file)
          : store.resolveSpritesheetPath(characterId, path.join('standing', direction, info.file));
      return fs.readFile(absPath);
    };
    const readWalk = async (direction, variant) => {
      const absPath = store.resolveSpritesheetPath(characterId, path.join('walkframes', direction, `${variant}.png`));
      return fs.readFile(absPath);
    };

    const [frontStand, frontA, frontB, leftStand, leftA, leftB, backStand, backA, backB] = await Promise.all([
      readStanding('front'),
      readWalk('front', 'A'),
      readWalk('front', 'B'),
      readStanding('left'),
      readWalk('left', 'A'),
      readWalk('left', 'B'),
      readStanding('back'),
      readWalk('back', 'A'),
      readWalk('back', 'B'),
    ]);

    const [rightStand, rightA, rightB] = await Promise.all([
      spriteSheet.mirrorHorizontal(leftStand),
      spriteSheet.mirrorHorizontal(leftA),
      spriteSheet.mirrorHorizontal(leftB),
    ]);

    // row-major: down x4, left x4, right x4, up x4 - each row is [stand, A, stand, B]
    const orderedBuffers = [
      frontStand, frontA, frontStand, frontB,
      leftStand, leftA, leftStand, leftB,
      rightStand, rightA, rightStand, rightB,
      backStand, backA, backStand, backB,
    ];

    const backgroundColor = meta.confirmedStanding.front.backgroundColor;
    const nativeSheetBuffer = await spriteSheet.composeNativeSheet(orderedBuffers, backgroundColor);

    const frameNames = spriteSheet.ROW_ORDER.flatMap((dir) => [1, 2, 3, 4].map((i) => `${dir}_${i}.png`));
    const frames = frameNames.map((name, idx) => ({ name, native: orderedBuffers[idx] }));

    const seq = meta.spritesheets.length + 1;
    const seqTag = pad3(seq);
    const dir = store.spritesheetDir(characterId);
    const sheetFileName = `${seqTag}-4x4.png`;
    const framesDirName = `${seqTag}-frames`;
    const zipFileName = `${seqTag}-export.zip`;

    await fs.writeFile(path.join(dir, sheetFileName), nativeSheetBuffer);
    await fs.mkdir(path.join(dir, framesDirName), { recursive: true });
    await Promise.all(frames.map((f) => fs.writeFile(path.join(dir, framesDirName, f.name), f.native)));
    await zipSpritesheet(path.join(dir, zipFileName), nativeSheetBuffer, frames);

    const entry = {
      sheetFile: sheetFileName,
      framesDir: framesDirName,
      zipFile: zipFileName,
      createdAt: new Date().toISOString(),
    };
    await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      freshMeta.spritesheets.push(entry);
      await store.writeMeta(characterId, freshMeta);
    });

    const base = `/outputs/characters/${characterId}/spritesheet`;
    res.json({
      characterId,
      spritesheet: { ...entry, sheetUrl: `${base}/${sheetFileName}`, zipUrl: `${base}/${zipFileName}` },
    });
  } catch (err) {
    console.error('Sprite sheet auto-assembly failed:', err);
    const message = err?.error?.message || err?.message || 'Sprite sheet auto-assembly failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

// POST /api/character/portrait - generate/regenerate a single emotion's bust portrait
router.post('/character/portrait', async (req, res) => {
  const { characterId, conceptFile, emotion, extraPrompt, quality } = req.body || {};

  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (!store.isValidConceptFile(conceptFile)) {
    return res.status(400).json({ error: 'invalid conceptFile' });
  }
  if (!EMOTIONS.includes(emotion)) {
    return res.status(400).json({ error: `emotion must be one of: ${EMOTIONS.join(', ')}` });
  }
  if (typeof extraPrompt === 'string' && extraPrompt.length > 1000) {
    return res.status(400).json({ error: 'extraPrompt is too long (max 1000 chars)' });
  }

  const finalQuality = ALLOWED_QUALITY.has(quality) ? quality : 'medium';

  try {
    const meta = await store.readMeta(characterId);
    const conceptEntry = meta.concepts.find((c) => c.file === conceptFile);
    if (!conceptEntry) {
      return res.status(404).json({ error: 'concept not found for this character' });
    }
    const bg = conceptEntry.backgroundColor;

    // Once a "normal" portrait exists, build every other emotion from it instead of the chibi
    // sprite, so all 6 emotions share one exact art rendering baseline (better consistency).
    const normalPortrait = meta.portraits.normal;
    const useNormalAsReference = emotion !== 'normal' && normalPortrait;

    const referenceAbsPath = useNormalAsReference
      ? path.join(store.portraitsDir(characterId), normalPortrait.file)
      : store.resolveConceptPath(characterId, conceptFile);
    const referenceBuffer = await fs.readFile(referenceAbsPath);

    const prompt = useNormalAsReference
      ? buildPortraitFromNormalPrompt(bg, emotion, extraPrompt)
      : buildPortraitPrompt(bg, emotion, extraPrompt);

    const result = await queue.schedule(async () =>
      openai.images.edit({
        model: 'gpt-image-2',
        image: await toFile(referenceBuffer, 'reference.png', { type: 'image/png' }),
        prompt,
        size: '1024x1024',
        quality: finalQuality,
        n: 1,
      })
    );

    const native = await spriteSheet.toNativePixelArt(
      Buffer.from(result.data[0].b64_json, 'base64'),
      PORTRAIT_SIZE,
      PORTRAIT_SIZE
    );

    const dir = store.portraitsDir(characterId);
    await fs.mkdir(dir, { recursive: true });
    const fileName = `${emotion}.png`;
    await fs.writeFile(path.join(dir, fileName), native);

    await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      freshMeta.portraits[emotion] = { file: fileName, createdAt: new Date().toISOString() };
      await store.writeMeta(characterId, freshMeta);
    });

    res.json({
      characterId,
      emotion,
      portrait: { url: `/outputs/characters/${characterId}/portraits/${fileName}` },
    });
  } catch (err) {
    console.error('Portrait generation failed:', err);
    const message = err?.error?.message || err?.message || 'Portrait generation failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

// POST /api/character/life-story/generate - AI-write a backstory from a short seed prompt
router.post('/character/life-story/generate', async (req, res) => {
  const { characterId, conceptFile, seedPrompt, theme } = req.body || {};

  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (typeof seedPrompt !== 'string' || seedPrompt.length > 1000) {
    return res.status(400).json({ error: 'seedPrompt must be a string up to 1000 characters' });
  }
  if (typeof theme === 'string' && theme.length > 300) {
    return res.status(400).json({ error: 'theme is too long (max 300 chars)' });
  }

  try {
    const meta = await store.readMeta(characterId);
    const conceptEntry = conceptFile ? meta.concepts.find((c) => c.file === conceptFile) : meta.concepts[0];
    const characterDescription = conceptEntry?.prompt || '';

    const prompt = buildLifeStoryPrompt(characterDescription, theme, seedPrompt);
    const result = await queue.schedule(() => openai.responses.create({ model: TEXT_MODEL, input: prompt }));
    const text = (result.output_text || '').trim();

    const saved = await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      freshMeta.lifeStory = { text, seedPrompt: seedPrompt.trim(), updatedAt: new Date().toISOString() };
      await store.writeMeta(characterId, freshMeta);
      return freshMeta.lifeStory;
    });

    res.json({ characterId, lifeStory: saved });
  } catch (err) {
    console.error('Life story generation failed:', err);
    const message = err?.error?.message || err?.message || 'Life story generation failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

// PATCH /api/character/life-story - save a manually written/edited backstory
router.patch('/character/life-story', async (req, res) => {
  const { characterId, text } = req.body || {};

  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (typeof text !== 'string' || text.length > MAX_LIFE_STORY_CHARS) {
    return res.status(400).json({ error: `text must be a string up to ${MAX_LIFE_STORY_CHARS} characters` });
  }

  try {
    const saved = await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      freshMeta.lifeStory = {
        ...freshMeta.lifeStory,
        text: text.trim(),
        updatedAt: new Date().toISOString(),
      };
      await store.writeMeta(characterId, freshMeta);
      return freshMeta.lifeStory;
    });

    res.json({ characterId, lifeStory: saved });
  } catch (err) {
    console.error('Failed to save life story:', err);
    res.status(500).json({ error: 'failed to save life story' });
  }
});

const CHAT_REPLY_SCHEMA = {
  type: 'json_schema',
  name: 'npc_chat_reply',
  schema: {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      mood: { type: 'string', enum: MOODS },
      intimacyDelta: { type: 'integer' },
    },
    required: ['reply', 'mood', 'intimacyDelta'],
    additionalProperties: false,
  },
  strict: true,
};

function clampIntimacy(value) {
  return Math.max(-100, Math.min(100, value));
}

// POST /api/character/chat - one turn of NPC dialogue (uses the cheapest OpenAI text model)
const MAX_SYSTEM_PROMPT_OVERRIDE_CHARS = 8000;

router.post('/character/chat', async (req, res) => {
  const { characterId, message, theme, overrideSystemPrompt } = req.body || {};

  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }
  if (typeof message !== 'string' || !message.trim() || message.length > MAX_CHAT_MESSAGE_CHARS) {
    return res.status(400).json({ error: `message must be a non-empty string up to ${MAX_CHAT_MESSAGE_CHARS} characters` });
  }
  if (typeof theme === 'string' && theme.length > 300) {
    return res.status(400).json({ error: 'theme is too long (max 300 chars)' });
  }
  if (typeof overrideSystemPrompt === 'string' && overrideSystemPrompt.length > MAX_SYSTEM_PROMPT_OVERRIDE_CHARS) {
    return res.status(400).json({ error: `overrideSystemPrompt is too long (max ${MAX_SYSTEM_PROMPT_OVERRIDE_CHARS} chars)` });
  }

  try {
    const meta = await store.readMeta(characterId);
    const characterDescription = meta.concepts[0]?.prompt || '';
    const { history, mood, intimacy } = meta.chat;

    // Let the user hand-edit and take full control of the system prompt; otherwise auto-build it.
    const systemPrompt =
      typeof overrideSystemPrompt === 'string' && overrideSystemPrompt.trim()
        ? overrideSystemPrompt.trim()
        : buildChatSystemPrompt(characterDescription, meta.lifeStory.text, theme, mood, intimacy);
    const input = [
      { role: 'system', content: systemPrompt },
      ...history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: message.trim() },
    ];

    const result = await queue.schedule(() =>
      openai.responses.create({ model: CHAT_MODEL, input, text: { format: CHAT_REPLY_SCHEMA } })
    );
    const parsed = JSON.parse(result.output_text);
    const newIntimacy = clampIntimacy(intimacy + (Number.isInteger(parsed.intimacyDelta) ? parsed.intimacyDelta : 0));

    const saved = await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      const newHistory = [
        ...freshMeta.chat.history,
        { role: 'user', content: message.trim() },
        { role: 'assistant', content: parsed.reply },
      ].slice(-MAX_CHAT_HISTORY);
      freshMeta.chat = { history: newHistory, mood: parsed.mood, intimacy: newIntimacy };
      await store.writeMeta(characterId, freshMeta);
      return freshMeta.chat;
    });

    res.json({
      characterId,
      reply: parsed.reply,
      mood: saved.mood,
      intimacy: saved.intimacy,
      systemPrompt,
      sentInput: input,
    });
  } catch (err) {
    console.error('Chat reply failed:', err);
    const errMessage = err?.error?.message || err?.message || 'Chat reply failed';
    res.status(err?.status || 500).json({ error: errMessage });
  }
});

// POST /api/character/chat/reset - clear conversation history and reset mood/intimacy
router.post('/character/chat/reset', async (req, res) => {
  const { characterId } = req.body || {};
  if (!store.isValidCharacterId(characterId) || !(await store.characterExists(characterId))) {
    return res.status(400).json({ error: 'invalid or unknown characterId' });
  }

  try {
    const chat = await metaLock.withLock(characterId, async () => {
      const freshMeta = await store.readMeta(characterId);
      freshMeta.chat = { history: [], mood: 'normal', intimacy: 0 };
      await store.writeMeta(characterId, freshMeta);
      return freshMeta.chat;
    });
    res.json({ characterId, chat });
  } catch (err) {
    console.error('Failed to reset chat:', err);
    res.status(500).json({ error: 'failed to reset chat' });
  }
});

module.exports = router;
