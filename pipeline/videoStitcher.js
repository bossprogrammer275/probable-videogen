const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const ffprobeInstaller = require('@ffprobe-installer/ffprobe');
const fs = require('fs');
const path = require('path');

ffmpeg.setFfmpegPath(ffmpegInstaller.path);
ffmpeg.setFfprobePath(ffprobeInstaller.path);

const OUTPUTS_DIR = path.join(__dirname, '../outputs');

/**
 * Extracts the last frame of a video clip.
 * Used for last-frame chaining (visual continuity between scenes).
 *
 * @param {string} clipPath - Path to the video clip
 * @returns {string} Path to the extracted frame image
 */
function extractLastFrame(clipPath) {
  return new Promise(async (resolve, reject) => {
    const os = require('os');
    const tempDir = os.tmpdir();
    const fileName = `frame_${Date.now()}_${Math.random().toString(36).substring(7)}.jpg`;
    const outputPath = path.join(tempDir, fileName);

    let localClipPath = clipPath;
    let isTempClip = false;

    if (clipPath.startsWith('http')) {
      try {
        console.log(`[Stitcher] Downloading clip from URL: ${clipPath}`);
        const fetch = require('node-fetch');
        const response = await fetch(clipPath);
        const buffer = await response.buffer();
        const tempVideoName = `temp_clip_${Date.now()}_${Math.random().toString(36).substring(7)}.mp4`;
        localClipPath = path.join(tempDir, tempVideoName);
        fs.writeFileSync(localClipPath, buffer);
        isTempClip = true;
      } catch (dlErr) {
        console.error('[Stitcher] Failed to download clip for last frame extraction:', dlErr.message);
        return reject(dlErr);
      }
    }

    const cleanup = () => {
      if (isTempClip && fs.existsSync(localClipPath)) {
        try { fs.unlinkSync(localClipPath); } catch (e) {}
      }
    };

    ffmpeg.ffprobe(localClipPath, (err, metadata) => {
      let duration = 0;
      let seekTime = 0.5;

      if (err) {
        console.warn('[Stitcher] ffprobe failed (using fallback seek 4.5s before end):', err.message);
        seekTime = 4.5;
      } else {
        duration = metadata.format.duration || 5;
        seekTime = Math.max(0, duration - 0.1); // 100ms before end
      }

      ffmpeg(localClipPath)
        .seekInput(seekTime)
        .frames(1)
        .output(outputPath)
        .outputOptions(['-q:v', '2'])
        .on('end', () => {
          console.log(`[Stitcher] Extracted last frame locally: ${outputPath}`);
          cleanup();
          resolve(outputPath);
        })
        .on('error', (ffmpegErr) => {
          console.error('[Stitcher] ffmpeg extraction failed:', ffmpegErr.message);
          cleanup();
          reject(ffmpegErr);
        })
        .run();
    });
  });
}

/**
 * Stitches an array of video clips into a single final video.
 * Uses FFmpeg concat demuxer for clean joining + optional crossfade transitions.
 *
 * @param {string[]} clipPaths - Ordered array of clip file paths
 * @param {string} jobId - Unique job identifier
 * @param {object[]} scenes - Scene objects (for transition info)
 * @returns {string} Path to the final stitched video
 */
function stitchClips(clipPaths, jobId, scenes = [], onLog) {
  return new Promise((resolve, reject) => {
    const jobDir = path.join(OUTPUTS_DIR, jobId);
    const finalPath = path.join(jobDir, `genace-${jobId}-final.mp4`);
    const fileListPath = path.join(jobDir, 'filelist.txt');

    const validClips = clipPaths.filter(p => p && fs.existsSync(p));
    if (validClips.length === 0) {
      if (onLog) onLog('[Stitcher] ERROR: No valid clips to stitch');
      return reject(new Error('No valid clips to stitch'));
    }

    if (validClips.length === 1) {
      fs.copyFileSync(validClips[0], finalPath);
      if (onLog) onLog(`[Stitcher] Only 1 clip generated, saved as final video.`);
      return resolve(finalPath);
    }

    if (onLog) onLog(`[Stitcher] Found ${validClips.length} valid clips to concatenate.`);
    
    // Write safe concat filelist
    const fileListContent = validClips.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n');
    fs.writeFileSync(fileListPath, fileListContent);

    // Using safe filters to force uniform size, framerate, and pixel format before concatenation
    // This strictly prevents "Non-monotonous DTS in output stream" and format mismatch errors
    if (onLog) onLog(`[Stitcher] Executing FFmpeg with strict safety parameters (24fps, yuv420p)`);

    ffmpeg()
      .input(fileListPath)
      .inputOptions(['-f', 'concat', '-safe', '0'])
      .outputOptions([
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '23',
        '-r', '24',
        '-vf', 'scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-shortest'
      ])
      .output(finalPath)
      .on('start', () => {
        if (onLog) onLog(`[Stitcher] Started FFmpeg encoding`);
      })
      .on('end', () => {
        if (onLog) onLog(`[Stitcher] FFmpeg stitching complete!`);
        try { fs.unlinkSync(fileListPath); } catch (e) {}
        resolve(finalPath);
      })
      .on('error', (err) => {
        if (onLog) onLog(`[Stitcher] FFmpeg ERROR: ${err.message}`);
        reject(err);
      })
      .run();
  });
}

module.exports = { extractLastFrame, stitchClips };
