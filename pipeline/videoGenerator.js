const { Client } = require('magic-hour');
const { magicHourRotator } = require('../automation/keyRotator');
const { extractLastFrame } = require('./videoStitcher');
const path = require('path');
const fs = require('fs');

const MAX_NETWORK_RETRIES = 10;

const OUTPUTS_DIR = path.join(__dirname, '../outputs');
if (!fs.existsSync(OUTPUTS_DIR)) fs.mkdirSync(OUTPUTS_DIR, { recursive: true });

/**
 * Sanitize a prompt: strip newlines, normalize quotes, collapse whitespace.
 */
function sanitizePrompt(raw) {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/[""]/g, '"')
    .replace(/['']/g, "'")
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Magic Hour requires every named reference to be mentioned as @name in the prompt.
 * Add missing mentions automatically so users do not have to remember the syntax.
 */
function applyNamedReferences(prompt, references) {
  if (!Array.isArray(references) || references.length === 0) return prompt;

  const missing = references.filter((reference) => {
    const mention = `@${String(reference.name || '').toLowerCase()}`;
    return mention !== '@' && !prompt.toLowerCase().includes(mention);
  });

  if (missing.length === 0) return prompt;

  const mentions = missing.map((reference) => `@${reference.name}`).join(', ');
  return [
    prompt,
    '',
    `Visual references: ${mentions}. Use each referenced image as visual guidance for the matching subject, object, or environment. Preserve its recognizable visual details throughout the shot.`
  ].join('\n');
}

async function getApiErrorDetails(error) {
  if (error && error.body) return error.body;
  const response = error && error.response;
  if (!response) return null;

  try {
    const readable = typeof response.clone === 'function' ? response.clone() : response;
    return await readable.json();
  } catch (_) {
    try {
      const readable = typeof response.clone === 'function' ? response.clone() : response;
      const message = await readable.text();
      return message ? message.slice(0, 2000) : null;
    } catch (_) {
      return null;
    }
  }
}

/**
 * Generates Scene 1 via textToVideo (no reference frame).
 */
async function generateFirstScene(scene, jobId, aspectRatio, onLog, retryWithoutAudio = false, networkRetries = 0) {
  const duration = Number(scene.duration_seconds) || 5;
  const model = scene.model === 'minimax-h3' ? 'minimax-h3' : 'ltx-2.5';
  const requiredCost = duration * 24;
  const apiKey = await magicHourRotator.getRichestKey(requiredCost);
  const client = new Client({ token: apiKey });

  const outputAspectRatio = ['16:9', '9:16', '1:1'].includes(aspectRatio) ? aspectRatio : '16:9';

  const clipDir = path.join(OUTPUTS_DIR, jobId, 'clips');
  if (!fs.existsSync(clipDir)) fs.mkdirSync(clipDir, { recursive: true });

  const prompt = applyNamedReferences(sanitizePrompt(scene.seedance_prompt), scene.references);
  const useAudio = retryWithoutAudio ? false : scene.audio !== false;
  // Duration already computed above

  if (onLog) onLog(`[Scene ${scene.scene_id}] 🎥 TEXT-TO-VIDEO · ${model} (${duration}s, audio: ${useAudio}, ${(scene.references || []).length} references)`);
  const previewStart = Math.min(200, Math.floor(prompt.length * 0.3));
  if (onLog) onLog(`[Scene ${scene.scene_id}] Prompt: ...${prompt.substring(previewStart, previewStart + 150)}...`);

  try {
    const references = model === 'minimax-h3' && Array.isArray(scene.references)
      ? await Promise.all(scene.references.map(async (reference) => ({
          name: reference.name,
          filePath: await client.v1.files.uploadFile(reference.filePath)
        })))
      : [];

    const request = {
      endSeconds: duration,
      style: { prompt },
      model,
      aspectRatio: outputAspectRatio,
      resolution: scene.resolution || '480p',
      audio: useAudio,
      name: `genace-${jobId}-scene-${scene.scene_id}`
    };
    if (references.length) request.references = references;

    const result = await client.v1.textToVideo.generate(request, {
      waitForCompletion: true,
      downloadOutputs: true,
      downloadDirectory: clipDir
    });

    if (onLog) onLog(`[Scene ${scene.scene_id}] ✅ Generation complete!`);
    magicHourRotator.deductCredits(apiKey, requiredCost);

    // Resolve downloaded clip path
    let downloadedPath = path.join(clipDir, 'output.mp4');
    if (!fs.existsSync(downloadedPath)) {
      const files = fs.readdirSync(clipDir);
      const mp4 = files.find(f => f.endsWith('.mp4'));
      if (mp4) downloadedPath = path.join(clipDir, mp4);
    }

    const scenePath = path.join(clipDir, `scene-${scene.scene_id}.mp4`);
    if (fs.existsSync(downloadedPath)) {
      fs.renameSync(downloadedPath, scenePath);
      if (onLog) onLog(`[Scene ${scene.scene_id}] Saved → scene-${scene.scene_id}.mp4`);
    }

    return { clipPath: fs.existsSync(scenePath) ? scenePath : downloadedPath, sceneId: scene.scene_id };
  } catch (err) {
    const errorStr = (err.message || '').toLowerCase();
    if (onLog) onLog(`[Scene ${scene.scene_id}] ❌ ERROR: ${err.message}`);
    const errorDetails = await getApiErrorDetails(err);
    if (errorDetails && onLog) onLog(`[Scene ${scene.scene_id}] ERROR DETAILS: ${JSON.stringify(errorDetails).slice(0, 3000)}`);

    // ECONNRESET / Transient Network Errors
    if (errorStr.includes('econnreset') || errorStr.includes('etimedout') || 
        errorStr.includes('enotfound') || errorStr.includes('socket hang up') ||
        errorStr.includes('fetch failed')) {
      networkRetries = (networkRetries || 0) + 1;
      if (networkRetries > MAX_NETWORK_RETRIES) {
        if (onLog) onLog(`[Scene ${scene.scene_id}] ❌ Network failure after ${MAX_NETWORK_RETRIES} retries. Giving up.`);
        throw err;
      }
      const backoff = Math.min(3000 * Math.pow(2, networkRetries - 1), 30000);
      if (onLog) onLog(`[Scene ${scene.scene_id}] ⚠️ Network error (${err.message}). Retry ${networkRetries}/${MAX_NETWORK_RETRIES} in ${backoff/1000}s...`);
      await new Promise(r => setTimeout(r, backoff));
      return await generateFirstScene(scene, jobId, aspectRatio, onLog, retryWithoutAudio, networkRetries);
    }

    if (errorStr.includes('401')) {
      if (onLog) onLog(`[Scene ${scene.scene_id}] ⚠️ Key dead (401 Unauthorized). Deleting & retrying...`);
      magicHourRotator.deleteUsedKey(apiKey);
      await new Promise(r => setTimeout(r, 2000));
      return await generateFirstScene(scene, jobId, aspectRatio, onLog, retryWithoutAudio, networkRetries);
    }

    if (errorStr.includes('402')) {
      if (onLog) onLog(`[Scene ${scene.scene_id}] ⚠️ 402 Payment Required. Adjusting tracked balance to skip & retrying...`);
      magicHourRotator.setCredits(apiKey, requiredCost - 1);
      await new Promise(r => setTimeout(r, 2000));
      return await generateFirstScene(scene, jobId, aspectRatio, onLog, retryWithoutAudio, networkRetries);
    }

    if (errorStr.includes('400') && !retryWithoutAudio) {
      if (onLog) onLog(`[Scene ${scene.scene_id}] ⚠️ 400 — retrying without audio...`);
      await new Promise(r => setTimeout(r, 1000));
      return await generateFirstScene(scene, jobId, aspectRatio, onLog, true, networkRetries);
    }

    if (errorStr.match(/50[0234]/)) {
      if (onLog) onLog(`[Scene ${scene.scene_id}] ⚠️ Server Error (5xx). Retrying in 1m...`);
      await new Promise(r => setTimeout(r, 60000));
      return await generateFirstScene(scene, jobId, aspectRatio, onLog, retryWithoutAudio, networkRetries);
    }

    throw err;
  }
}

async function generateChainedScene(scene, jobId, aspectRatio, startImagePath, onLog, retryWithoutAudio = false, networkRetries = 0) {
  const sceneId = scene.scene_id;
  const duration = Number(scene.duration_seconds) || 5;
  const model = scene.model === 'minimax-h3' ? 'minimax-h3' : 'ltx-2.5';
  const requiredCost = duration * 24;
  const apiKey = await magicHourRotator.getRichestKey(requiredCost);
  const client = new Client({ token: apiKey });

  const clipDir = path.join(OUTPUTS_DIR, jobId, 'clips');
  if (!fs.existsSync(clipDir)) fs.mkdirSync(clipDir, { recursive: true });

  const prompt = sanitizePrompt(scene.seedance_prompt);
  const useAudio = retryWithoutAudio ? false : scene.audio !== false;

  try {
    // If startImagePath is a URL, download it or handle it. 
    // Magic Hour SDK might support URLs, but if it needs local file, we download.
    let localImagePath = startImagePath;
    if (startImagePath.startsWith('http')) {
      if (onLog) onLog(`[Scene ${sceneId}] ⬇️ Downloading reference frame...`);
      const fetch = require('node-fetch');
      const response = await fetch(startImagePath);
      const buffer = await response.buffer();
      localImagePath = path.join(clipDir, `start-frame-${sceneId}.jpg`);
      fs.writeFileSync(localImagePath, buffer);
    }

    if (onLog) onLog(`[Scene ${sceneId}] 🎥 IMAGE-TO-VIDEO (${duration}s, audio: ${useAudio}, ${prompt.length} chars)`);
    const previewStart = Math.min(200, Math.floor(prompt.length * 0.3));
    if (onLog) onLog(`[Scene ${sceneId}] Prompt: ...${prompt.substring(previewStart, previewStart + 150)}...`);

    const assets = { imageFilePath: localImagePath };
    if (scene.end_image_path) {
      assets.endImageFilePath = await client.v1.files.uploadFile(scene.end_image_path);
    }

    const result = await client.v1.imageToVideo.generate({
      assets,
      endSeconds: duration,
      style: { prompt },
      model,
      aspectRatio: ['16:9', '9:16', '1:1'].includes(aspectRatio) ? aspectRatio : '16:9',
      resolution: scene.resolution || '480p',
      audio: useAudio,
      name: `genace-${jobId}-scene-${sceneId}`
    }, {
      waitForCompletion: true,
      downloadOutputs: true,
      downloadDirectory: clipDir
    });

    if (onLog) onLog(`[Scene ${sceneId}] ✅ Generation complete!`);
    magicHourRotator.deductCredits(apiKey, requiredCost);

    // Resolve downloaded clip path
    let downloadedPath = path.join(clipDir, 'output.mp4');
    if (!fs.existsSync(downloadedPath)) {
      const files = fs.readdirSync(clipDir);
      const mp4 = files.find(f => f.endsWith('.mp4'));
      if (mp4) downloadedPath = path.join(clipDir, mp4);
    }

    const scenePath = path.join(clipDir, `scene-${sceneId}.mp4`);
    if (fs.existsSync(downloadedPath)) {
      fs.renameSync(downloadedPath, scenePath);
      if (onLog) onLog(`[Scene ${sceneId}] Saved → scene-${sceneId}.mp4`);
    }

    return { clipPath: fs.existsSync(scenePath) ? scenePath : downloadedPath, sceneId };
  } catch (err) {
    const errorStr = (err.message || '').toLowerCase();
    if (onLog) onLog(`[Scene ${sceneId}] ❌ ERROR: ${err.message}`);
    if (err.body) { if (onLog) onLog(`[Scene ${sceneId}] ERROR BODY: ${JSON.stringify(err.body)}`); }

    // ECONNRESET / Transient Network Errors
    if (errorStr.includes('econnreset') || errorStr.includes('etimedout') || 
        errorStr.includes('enotfound') || errorStr.includes('socket hang up') ||
        errorStr.includes('fetch failed')) {
      networkRetries = (networkRetries || 0) + 1;
      if (networkRetries > MAX_NETWORK_RETRIES) {
        if (onLog) onLog(`[Scene ${sceneId}] ❌ Network failure after ${MAX_NETWORK_RETRIES} retries. Giving up.`);
        throw err;
      }
      const backoff = Math.min(3000 * Math.pow(2, networkRetries - 1), 30000);
      if (onLog) onLog(`[Scene ${sceneId}] ⚠️ Network error (${err.message}). Retry ${networkRetries}/${MAX_NETWORK_RETRIES} in ${backoff/1000}s...`);
      await new Promise(r => setTimeout(r, backoff));
      return await generateChainedScene(scene, jobId, aspectRatio, startImagePath, onLog, retryWithoutAudio, networkRetries);
    }

    if (errorStr.includes('401')) {
      if (onLog) onLog(`[Scene ${sceneId}] ⚠️ Key dead (401 Unauthorized). Deleting & retrying...`);
      magicHourRotator.deleteUsedKey(apiKey);
      await new Promise(r => setTimeout(r, 2000));
      return await generateChainedScene(scene, jobId, aspectRatio, startImagePath, onLog, retryWithoutAudio, networkRetries);
    }

    if (errorStr.includes('402')) {
      if (onLog) onLog(`[Scene ${sceneId}] ⚠️ 402 Payment Required. Adjusting tracked balance to skip & retrying...`);
      magicHourRotator.setCredits(apiKey, requiredCost - 1);
      await new Promise(r => setTimeout(r, 2000));
      return await generateChainedScene(scene, jobId, aspectRatio, startImagePath, onLog, retryWithoutAudio, networkRetries);
    }

    if (errorStr.includes('400') && !retryWithoutAudio) {
      if (onLog) onLog(`[Scene ${sceneId}] ⚠️ 400 — retrying without audio...`);
      await new Promise(r => setTimeout(r, 1000));
      return await generateChainedScene(scene, jobId, aspectRatio, startImagePath, onLog, true, networkRetries);
    }

    if (errorStr.match(/50[0234]/)) {
      if (onLog) onLog(`[Scene ${sceneId}] ⚠️ Server Error (5xx). Retrying in 1m...`);
      await new Promise(r => setTimeout(r, 60000));
      return await generateChainedScene(scene, jobId, aspectRatio, startImagePath, onLog, retryWithoutAudio, networkRetries);
    }

    throw err;
  }
}

/**
 * Generates all clips sequentially with last-frame chaining.
 * Scene 1 = textToVideo, Scenes 2+ = imageToVideo (chained from previous scene's last frame).
 */
async function generateAllClips(sceneJSON, jobId, aspectRatio, onProgress) {
  const clips = [];
  const log = (msg) => { if (onProgress) onProgress(clips.length, sceneJSON.scenes.length, 'generating', msg); };

  for (let i = 0; i < sceneJSON.scenes.length; i++) {
    const scene = sceneJSON.scenes[i];
    if (onProgress) onProgress(i, sceneJSON.scenes.length, 'generating', `Starting Scene ${scene.scene_id}...`);

    let result;

    if (i === 0 || scene.last_frame_carry === false) {
      // Use text-to-video if it's the first scene OR if it's a hard cut to a new subject
      if (i > 0 && onProgress) onProgress(i, sceneJSON.scenes.length, 'generating', `[Scene ${scene.scene_id}] Hard cut (Text-to-Video) - No chaining`);
      result = await generateFirstScene(scene, jobId, aspectRatio, log);
    } else {
      // Chained scenes: image-to-video (using last frame of previous clip)
      const previousClipPath = clips[i - 1];
      if (onProgress) onProgress(i, sceneJSON.scenes.length, 'generating', `[Scene ${scene.scene_id}] 🔗 Extracting last frame...`);
      const lastFramePath = await extractLastFrame(previousClipPath);
      result = await generateChainedScene(scene, jobId, aspectRatio, lastFramePath, log);
    }

    clips.push(result.clipPath);
  }

  if (onProgress) onProgress(sceneJSON.scenes.length, sceneJSON.scenes.length, 'complete', 'All scenes generated.');
  return clips;
}

module.exports = { generateFirstScene, generateChainedScene, generateAllClips };
