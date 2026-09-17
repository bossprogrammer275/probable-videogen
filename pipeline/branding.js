const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const ffprobeInstaller = require('@ffprobe-installer/ffprobe');
const fs = require('fs');
const path = require('path');

ffmpeg.setFfmpegPath(ffmpegInstaller.path);
ffmpeg.setFfprobePath(ffprobeInstaller.path);

async function applyBranding(videoPath) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    console.warn('[Blur] Input video not found:', videoPath);
    return videoPath;
  }

  const blurredPath = videoPath.replace('.mp4', '-blurred.mp4');

  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(videoPath, (err, metadata) => {
      if (err) return reject(err);

      const stream = metadata.streams.find(s => s.codec_type === 'video');
      if (!stream) return reject(new Error('No video stream found'));

      const width = stream.width;
      const height = stream.height;

      const pad = Math.round(width * 0.02);
      const dw = Math.round(width * 0.40);
      const dh = Math.round(height * 0.12);
      const dx = width - dw - pad;
      const dy = height - dh - pad;

      ffmpeg(videoPath)
        .complexFilter([
          `[0:v]delogo=x=${dx}:y=${dy}:w=${dw}:h=${dh},split=2[interp1][interp2]`,
          `[interp1]crop=${dw}:${dh}:${dx}:${dy},boxblur=10:5[patch]`,
          `[interp2][patch]overlay=${dx}:${dy}[v]`
        ])
        .outputOptions([
          '-map [v]',
          '-map 0:a?',
          '-c:a copy',
          '-c:v libx264',
          '-crf 22',
          '-preset fast',
          '-pix_fmt yuv420p'
        ])
        .output(blurredPath)
        .on('end', () => resolve(blurredPath))
        .on('error', (e) => reject(e))
        .run();
    });
  });
}

async function applyImageBranding(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) {
    console.warn('[Blur] Input image not found:', imagePath);
    return imagePath;
  }

  const ext = path.extname(imagePath);
  const blurredPath = imagePath.replace(ext, `-blurred${ext}`);

  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(imagePath, (err, metadata) => {
      if (err) return reject(err);

      const stream = metadata.streams.find(s => s.codec_type === 'video');
      if (!stream) return reject(new Error('No image stream found'));

      const width = stream.width;
      const height = stream.height;

      const pad = Math.round(width * 0.02);
      const dw = Math.round(width * 0.40);
      const dh = Math.round(height * 0.12);
      const dx = width - dw - pad;
      const dy = height - dh - pad;

      ffmpeg(imagePath)
        .complexFilter([
          `[0:v]delogo=x=${dx}:y=${dy}:w=${dw}:h=${dh},split=2[interp1][interp2]`,
          `[interp1]crop=${dw}:${dh}:${dx}:${dy},boxblur=10:5[patch]`,
          `[interp2][patch]overlay=${dx}:${dy}[v]`
        ])
        .outputOptions(['-map [v]'])
        .output(blurredPath)
        .on('end', () => resolve(blurredPath))
        .on('error', (e) => reject(e))
        .run();
    });
  });
}

module.exports = { applyBranding, applyImageBranding };
