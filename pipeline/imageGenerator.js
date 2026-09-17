const { Client } = require('magic-hour');
const { magicHourRotator } = require('../automation/keyRotator');
const path = require('path');
const fs = require('fs');

const OUTPUTS_DIR = path.join(__dirname, '../outputs');
if (!fs.existsSync(OUTPUTS_DIR)) fs.mkdirSync(OUTPUTS_DIR, { recursive: true });

async function generateImage(prompt, aspectRatio, jobId, clipId, onLog) {
  const requiredCost = 5;
  const apiKey = await magicHourRotator.getRichestKey(requiredCost);
  const client = new Client({ token: apiKey });

  const imageDir = path.join(OUTPUTS_DIR, jobId, clipId);
  if (!fs.existsSync(imageDir)) fs.mkdirSync(imageDir, { recursive: true });

  if (onLog) onLog(`[Image] 🎨 GENERATING (${aspectRatio}, ${prompt.length} chars)`);

  try {
    const result = await client.v1.aiImageGenerator.generate({
      imageCount: 1,
      style: { prompt },
      model: 'default',
      aspectRatio,
      name: `genace-${jobId}`
    }, {
      waitForCompletion: true,
      downloadOutputs: true,
      downloadDirectory: imageDir
    });

    if (onLog) onLog(`[Image] ✅ Generation complete!`);
    magicHourRotator.deductCredits(apiKey, requiredCost);

    let downloadedPath = path.join(imageDir, 'output.png');
    if (!fs.existsSync(downloadedPath)) {
      const files = fs.readdirSync(imageDir);
      const img = files.find(f => f.endsWith('.png') || f.endsWith('.jpg') || f.endsWith('.webp'));
      if (img) downloadedPath = path.join(imageDir, img);
    }

    return downloadedPath;
  } catch (err) {
    if (onLog) onLog(`[Image] ❌ ERROR: ${err.message}`);
    throw err;
  }
}

async function editImage(imagePath, prompt, jobId, onLog) {
  const requiredCost = 5;
  const apiKey = await magicHourRotator.getRichestKey(requiredCost);
  const client = new Client({ token: apiKey });

  const imageDir = path.join(OUTPUTS_DIR, jobId);
  if (!fs.existsSync(imageDir)) fs.mkdirSync(imageDir, { recursive: true });

  if (onLog) onLog(`[Image Edit] 🖌️ EDITING (${prompt.length} chars)`);

  try {
    const result = await client.v1.aiImageEditor.generate({
      assets: { imageFilePaths: [imagePath] },
      style: { prompt },
      model: 'default',
      name: `genace-edit-${jobId}`
    }, {
      waitForCompletion: true,
      downloadOutputs: true,
      downloadDirectory: imageDir
    });

    if (onLog) onLog(`[Image Edit] ✅ Edit complete!`);
    magicHourRotator.deductCredits(apiKey, requiredCost);

    let downloadedPath = path.join(imageDir, 'output.png');
    if (!fs.existsSync(downloadedPath)) {
      const files = fs.readdirSync(imageDir);
      const img = files.find(f => f.endsWith('.png') || f.endsWith('.jpg') || f.endsWith('.webp'));
      if (img) downloadedPath = path.join(imageDir, img);
    }

    return downloadedPath;
  } catch (err) {
    if (onLog) onLog(`[Image Edit] ❌ ERROR: ${err.message}`);
    throw err;
  }
}

module.exports = { generateImage, editImage };
