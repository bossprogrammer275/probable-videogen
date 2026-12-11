const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const fs = require('fs');

const { generateImage } = require('./pipeline/imageGenerator');
const { generateFirstScene, generateChainedScene } = require('./pipeline/videoGenerator');
const { extractLastFrame } = require('./pipeline/videoStitcher');
const { uploadToCloudinary } = require('./cloud/cloudStorage');

const app = express();
const port = process.env.PORT || 9000;

app.use(cors());
app.use(express.json({ limit: '80mb' }));

app.use(express.static(path.join(__dirname, 'public')));


const IMAGE_MIME_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
  'image/tiff': 'tif'
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const VIDEO_MODELS = new Set(['ltx-2.5', 'minimax-h3']);

function createJobId() {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
}

function normalizeModel(value) {
  const model = String(value || 'ltx-2.5').trim().toLowerCase();
  if (!VIDEO_MODELS.has(model)) throw new Error('Unsupported video model. Choose LTX 2.5 or MiniMax H3.');
  return model;
}

function saveImageDataUrl(dataUrl, destination, label = 'image') {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw new Error(`A valid ${label} is required.`);
  }

  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex < 0) throw new Error(`The ${label} must be a base64 image.`);
  const [rawMimeType, encoding] = dataUrl.slice(5, commaIndex).split(';');
  const mimeType = String(rawMimeType || '').toLowerCase();
  if (encoding !== 'base64') throw new Error(`The ${label} must use base64 encoding.`);

  const extension = IMAGE_MIME_EXTENSIONS[mimeType];
  if (!extension) throw new Error(`Unsupported image format for ${label}: ${mimeType}.`);

  const base64 = dataUrl.slice(commaIndex + 1);
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error(`The ${label} contains invalid image data.`);
  }

  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error(`${label} must be smaller than 5 MB.`);
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const imagePath = `${destination}.${extension}`;
  fs.writeFileSync(imagePath, buffer);
  return imagePath;
}

function validateReferences(references, model) {
  if (!Array.isArray(references) || references.length === 0) return [];
  if (model !== 'minimax-h3') throw new Error('Image references are currently supported with MiniMax H3. Switch models to attach references.');
  if (references.length > 10) throw new Error('MiniMax H3 supports up to 10 image references.');
  const usedNames = new Set();
  return references.map((reference, index) => {
    const name = String(reference?.name || '').trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)) {
      throw new Error(`Reference ${index + 1} needs a name using letters, numbers, underscores or hyphens (max 40 characters).`);
    }
    const normalizedName = name.toLowerCase();
    if (usedNames.has(normalizedName)) throw new Error('Reference names must be unique.');
    usedNames.add(normalizedName);
    return { name, imageData: reference.imageData };
  });
}

const outputsDir = path.join(__dirname, 'outputs');
if (!fs.existsSync(outputsDir)) fs.mkdirSync(outputsDir, { recursive: true });

// ── IMAGE GENERATION ──
app.post('/api/image-generate', async (req, res) => {
  const { prompt, aspectRatio } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Prompt required' });

  const jobId = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
  console.log(`[Image] Starting: ${jobId} | ${aspectRatio} | "${prompt.substring(0, 60)}..."`);

  try {
    const localPath = await generateImage(prompt, aspectRatio || '1:1', jobId, null, (msg) => console.log(msg));
    const imageUrl = await uploadToCloudinary(localPath, jobId, 'final');
    if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
    console.log(`[Image] Done: ${jobId}`);
    res.json({ success: true, url: imageUrl, prompt, aspectRatio });
  } catch (err) {
    console.error(`[Image] Error:`, err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── TEXT TO VIDEO ──
app.post('/api/text-to-video', async (req, res) => {
  const { prompt, duration, aspectRatio, model: requestedModel, references: rawReferences, audio } = req.body;
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) return res.status(400).json({ error: 'Prompt required' });

  let model;
  let references;
  try {
    model = normalizeModel(requestedModel);
    references = validateReferences(rawReferences, model);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const clipDuration = Number(duration) || 5;
  const maxDuration = model === 'minimax-h3' ? 30 : 60;
  if (!Number.isInteger(clipDuration) || clipDuration < 1 || clipDuration > maxDuration) {
    return res.status(400).json({ error: `${model} supports durations from 1 to ${maxDuration} seconds.` });
  }

  const jobId = createJobId();
  const referencesDir = path.join(outputsDir, jobId, 'references');
  const referenceFiles = [];

  try {
    references.forEach((reference, index) => {
      const imagePath = saveImageDataUrl(reference.imageData, path.join(referencesDir, `reference-${index + 1}`), `Reference image ${index + 1}`);
      referenceFiles.push({ name: reference.name, filePath: imagePath });
    });

    const scene = {
      scene_id: 1,
      seedance_prompt: prompt.trim(),
      duration_seconds: clipDuration,
      model,
      resolution: '480p',
      audio: audio !== false,
      references: referenceFiles
    };

    console.log(`[Video] Starting: ${jobId} | ${model} | ${clipDuration}s | ${aspectRatio || '16:9'} | ${referenceFiles.length} references`);
    const result = await generateFirstScene(scene, jobId, aspectRatio || '16:9', (msg) => console.log(msg));
    const videoUrl = await uploadToCloudinary(result.clipPath, jobId, 'scene-1');
    if (fs.existsSync(result.clipPath)) fs.unlinkSync(result.clipPath);
    console.log(`[Video] Done: ${jobId}`);
    res.json({ success: true, url: videoUrl, prompt: prompt.trim(), duration: clipDuration, aspectRatio: aspectRatio || '16:9', model, referenceCount: referenceFiles.length });
  } catch (err) {
    console.error('[Video] Error:', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    fs.rmSync(referencesDir, { recursive: true, force: true });
  }
});

// ── IMAGE TO VIDEO ──
app.post('/api/image-to-video', async (req, res) => {
  const { prompt, duration, imageData, endImageData, imageUrl, aspectRatio, model: requestedModel, audio } = req.body;
  if (!prompt || typeof prompt !== 'string' || !prompt.trim() || (!imageData && !imageUrl)) {
    return res.status(400).json({ error: 'Prompt and a starting image are required.' });
  }

  let model;
  try {
    model = normalizeModel(requestedModel);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const clipDuration = Number(duration) || 5;
  const maxDuration = model === 'minimax-h3' ? 30 : 60;
  if (!Number.isInteger(clipDuration) || clipDuration < 1 || clipDuration > maxDuration) {
    return res.status(400).json({ error: `${model} supports durations from 1 to ${maxDuration} seconds.` });
  }

  const jobId = createJobId();
  const inputsDir = path.join(outputsDir, jobId, 'inputs');
  let startImagePath = imageUrl || null;
  let endImagePath = null;

  try {
    if (imageData) startImagePath = saveImageDataUrl(imageData, path.join(inputsDir, 'start-frame'), 'Starting image');
    if (endImageData) endImagePath = saveImageDataUrl(endImageData, path.join(inputsDir, 'end-frame'), 'Ending image');

    const scene = {
      scene_id: 1,
      seedance_prompt: prompt.trim(),
      duration_seconds: clipDuration,
      model,
      resolution: '480p',
      audio: audio !== false,
      end_image_path: endImagePath
    };

    console.log(`[Img2Video] Starting: ${jobId} | ${model} | ${clipDuration}s | ${aspectRatio || '16:9'} | end frame: ${Boolean(endImagePath)}`);
    const result = await generateChainedScene(scene, jobId, aspectRatio || '16:9', startImagePath, (msg) => console.log(msg));
    const videoUrl = await uploadToCloudinary(result.clipPath, jobId, 'scene-1');
    if (fs.existsSync(result.clipPath)) fs.unlinkSync(result.clipPath);
    console.log(`[Img2Video] Done: ${jobId}`);
    res.json({ success: true, url: videoUrl, prompt: prompt.trim(), duration: clipDuration, aspectRatio: aspectRatio || '16:9', model, hasEndFrame: Boolean(endImagePath) });
  } catch (err) {
    console.error('[Img2Video] Error:', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    fs.rmSync(inputsDir, { recursive: true, force: true });
  }
});

// ── HEALTH ──
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(port, () => {
  console.log(`[AI Video Generator] Running on port ${port}`);

  const SELF_URL = process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`;
  setInterval(() => {
    fetch(SELF_URL).then(r => console.log(`[Ping] ${r.status}`)).catch(e => console.log(`[Ping] Error: ${e.message}`));
  }, 35000);
});
