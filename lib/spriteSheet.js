const sharp = require('sharp');

// The true, game-ready sprite resolution. Everything the model generates is
// large/detailed for the AI to reason about, then hard-downsampled to this
// size so the end result is genuine chunky low-res pixel art, not just a
// smooth illustration with a "pixel art" filter over it.
const NATIVE_FRAME_W = 50;
const NATIVE_FRAME_H = 100;
const COLS = 4;

const ROW_ORDER = ['down', 'left', 'right', 'up'];

function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const clean = match ? match[1] : 'ffffff';
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

/** Hard-downscales to the true native pixel-art resolution (blocky, no anti-aliasing). */
async function toNativePixelArt(buffer, width = NATIVE_FRAME_W, height = NATIVE_FRAME_H) {
  return sharp(buffer).resize(width, height, { fit: 'fill' }).png().toBuffer();
}

/**
 * Composites 16 native-resolution frames (row-major: down x4, left x4, right x4, up x4) into
 * one true-to-scale 4x4 sheet (e.g. 200x400). Accepts raw buffers or {native} objects.
 */
async function composeNativeSheet(frames, backgroundColor) {
  const bg = hexToRgb(backgroundColor);
  const width = NATIVE_FRAME_W * COLS;
  const height = NATIVE_FRAME_H * ROW_ORDER.length;
  const composites = frames.map((f, idx) => ({
    input: f && f.native ? f.native : f,
    left: (idx % COLS) * NATIVE_FRAME_W,
    top: Math.floor(idx / COLS) * NATIVE_FRAME_H,
  }));
  return sharp({ create: { width, height, channels: 4, background: { ...bg, alpha: 1 } } })
    .composite(composites)
    .png()
    .toBuffer();
}

/** Horizontally mirrors an already-native-resolution image (e.g. to derive right-facing from left). */
async function mirrorHorizontal(buffer) {
  return sharp(buffer).flop().png().toBuffer();
}

module.exports = {
  NATIVE_FRAME_W,
  NATIVE_FRAME_H,
  COLS,
  ROW_ORDER,
  hexToRgb,
  toNativePixelArt,
  composeNativeSheet,
  mirrorHorizontal,
};
