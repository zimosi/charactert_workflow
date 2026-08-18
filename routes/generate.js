const express = require('express');
const openai = require('../lib/openaiClient');
const queue = require('../lib/queue');

const router = express.Router();

const PRESET_SIZES = new Set(['1024x1024', '1024x1536', '1536x1024', 'auto']);
const SIZE_PATTERN = /^\d+x\d+$/;
const ALLOWED_QUALITY = new Set(['low', 'medium', 'high', 'auto']);

router.post('/generate', async (req, res) => {
  const { prompt, size, quality, n } = req.body || {};

  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'prompt is required' });
  }
  if (prompt.length > 4000) {
    return res.status(400).json({ error: 'prompt is too long (max 4000 chars)' });
  }

  const finalSize =
    size === 'auto' || PRESET_SIZES.has(size) || SIZE_PATTERN.test(size) ? size : '1024x1024';
  const finalQuality = ALLOWED_QUALITY.has(quality) ? quality : 'low';
  const finalN = Number.isInteger(n) && n >= 1 && n <= 4 ? n : 1;

  try {
    const result = await queue.schedule(() =>
      openai.images.generate({
        model: 'gpt-image-2',
        prompt: prompt.trim(),
        size: finalSize,
        quality: finalQuality,
        n: finalN,
      })
    );

    const images = result.data.map((item) => `data:image/png;base64,${item.b64_json}`);
    res.json({ images });
  } catch (err) {
    console.error('Image generation failed:', err);
    const message = err?.error?.message || err?.message || 'Image generation failed';
    res.status(err?.status || 500).json({ error: message });
  }
});

module.exports = router;
