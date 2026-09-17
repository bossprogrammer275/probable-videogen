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
app.use(express.json({ limit: '50mb' }));

app.use(express.static(path.join(__dirname, 'public')));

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
  const { prompt, duration, aspectRatio } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Prompt required' });

  const jobId = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
  console.log(`[Video] Starting: ${jobId} | ${duration}s | ${aspectRatio} | "${prompt.substring(0, 60)}..."`);

  try {
    const scene = {
      scene_id: 1,
      seedance_prompt: prompt,
      duration_seconds: Number(duration) || 5
    };
    const result = await generateFirstScene(scene, jobId, aspectRatio || '16:9', (msg) => console.log(msg));
    const videoUrl = await uploadToCloudinary(result.clipPath, jobId, 'scene-1');
    if (fs.existsSync(result.clipPath)) fs.unlinkSync(result.clipPath);
    console.log(`[Video] Done: ${jobId}`);
    res.json({ success: true, url: videoUrl, prompt, duration, aspectRatio });
  } catch (err) {
    console.error(`[Video] Error:`, err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── IMAGE TO VIDEO ──
app.post('/api/image-to-video', async (req, res) => {
  const { prompt, duration, imageUrl } = req.body;
  if (!prompt || !imageUrl) return res.status(400).json({ error: 'Prompt and imageUrl required' });

  const jobId = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
  console.log(`[Img2Video] Starting: ${jobId} | ${duration}s | "${prompt.substring(0, 60)}..."`);

  try {
    const scene = {
      scene_id: 1,
      seedance_prompt: prompt,
      duration_seconds: Number(duration) || 5
    };
    const result = await generateChainedScene(scene, jobId, '16:9', imageUrl, (msg) => console.log(msg));
    const videoUrl = await uploadToCloudinary(result.clipPath, jobId, 'scene-1');
    if (fs.existsSync(result.clipPath)) fs.unlinkSync(result.clipPath);
    console.log(`[Img2Video] Done: ${jobId}`);
    res.json({ success: true, url: videoUrl, prompt, duration });
  } catch (err) {
    console.error(`[Img2Video] Error:`, err.message);
    res.status(500).json({ error: err.message });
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
