const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const cloudinary = require('cloudinary').v2;

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

/**
 * Uploads a local file to Cloudinary
 * @param {string} localFilePath - Path to the local file
 * @param {string} folder - Folder name
 * @param {string} assetId - Unique ID for the asset
 * @returns {Promise<string>} The secure Cloudinary URL
 */
async function uploadToCloudinary(localFilePath, folder, assetId) {
  const isVideo = localFilePath.toLowerCase().endsWith('.mp4');
  console.log(`[Cloud] Uploading ${isVideo ? 'video' : 'image'} to Cloudinary...`);
  try {
    const result = await cloudinary.uploader.upload(localFilePath, {
      resource_type: isVideo ? "video" : "image",
      public_id: `genace_pro/${folder}/${assetId}`,
      chunk_size: isVideo ? 6000000 : undefined,
    });
    console.log(`[Cloud] Upload complete: ${result.secure_url}`);
    return result.secure_url;
  } catch (error) {
    console.error('[Cloud] Upload failed:', error.message);
    throw error;
  }
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

/**
 * Extracts Cloudinary public ID from a URL
 * @param {string} url 
 * @returns {string|null}
 */
function extractPublicId(url) {
  if (!url || !url.includes('cloudinary.com')) return null;
  try {
    const parts = url.split('/');
    const uploadIndex = parts.indexOf('upload');
    if (uploadIndex === -1) return null;
    // Public ID starts after the version (v12345678) or right after 'upload' if no version
    const afterUpload = parts.slice(uploadIndex + 1);
    if (afterUpload[0].startsWith('v') && !isNaN(afterUpload[0].substring(1))) {
      afterUpload.shift();
    }
    const publicIdWithExt = afterUpload.join('/');
    return publicIdWithExt.split('.')[0];
  } catch (e) {
    return null;
  }
}

async function destroyAsset(publicId, resourceType) {
  try {
    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true
    });
    console.log(`[Cloud] Delete ${resourceType}: ${publicId} (${result.result})`);
    return result;
  } catch (error) {
    console.error(`[Cloud] Delete failed for ${publicId}:`, error.message);
    return null;
  }
}

async function deleteResourcesByPrefix(prefix, resourceType) {
  try {
    const result = await cloudinary.api.delete_resources_by_prefix(prefix, {
      resource_type: resourceType,
      invalidate: true
    });
    const count = Object.keys(result.deleted || {}).length;
    console.log(`[Cloud] Prefix delete ${resourceType}: ${prefix} (${count} assets)`);
    return result;
  } catch (error) {
    console.error(`[Cloud] Prefix delete failed for ${prefix}:`, error.message);
    return null;
  }
}

async function deleteProjectFolder(projectId, clips = [], projectUrl = null) {
  const folderPrefix = `genace_pro/${projectId}`;
  const videoIds = [folderPrefix, `${folderPrefix}/final`];
  const imageIds = [];

  // Scrape from URLs for extra thoroughness (works for existing projects)
  if (projectUrl) {
    const pid = extractPublicId(projectUrl);
    if (pid) videoIds.push(pid);
  }

  for (const clip of clips) {
    const clipId = clip.$id || clip.id;
    if (clipId) {
      videoIds.push(`${folderPrefix}/${clipId}`);
      imageIds.push(`${folderPrefix}/${clipId}_last`);
    }
    
    if (clip.video_url) {
      const pid = extractPublicId(clip.video_url);
      if (pid) videoIds.push(pid);
    }
    if (clip.start_frame_url) {
      const pid = extractPublicId(clip.start_frame_url);
      if (pid) imageIds.push(pid);
    }
  }

  await Promise.allSettled([
    ...unique(videoIds).map(publicId => destroyAsset(publicId, 'video')),
    ...unique(imageIds).map(publicId => destroyAsset(publicId, 'image')),
    deleteResourcesByPrefix(`${folderPrefix}/`, 'video'),
    deleteResourcesByPrefix(`${folderPrefix}/`, 'image')
  ]);

  try {
    await cloudinary.api.delete_folder(folderPrefix);
    console.log(`[Cloud] Deleted folder: ${folderPrefix}`);
  } catch (error) {
    // Cloudinary keeps non-empty folders, so this is not fatal.
    console.log(`[Cloud] Folder delete skipped for ${folderPrefix}:`, error.message);
  }
}

async function deleteClipAssets(projectId, clip) {
  const clipId = clip?.$id || clip?.id;
  if (!projectId || !clipId) return;
  const folderPrefix = `genace_pro/${projectId}`;
  
  const videoIds = [`${folderPrefix}/${clipId}`];
  const imageIds = [`${folderPrefix}/${clipId}_last`];

  if (clip.video_url) {
    const pid = extractPublicId(clip.video_url);
    if (pid) videoIds.push(pid);
  }
  if (clip.start_frame_url) {
    const pid = extractPublicId(clip.start_frame_url);
    if (pid) imageIds.push(pid);
  }

  await Promise.allSettled([
    ...unique(videoIds).map(pid => destroyAsset(pid, 'video')),
    ...unique(imageIds).map(pid => destroyAsset(pid, 'image'))
  ]);
}

/**
 * Backward-compatible helper for old callers.
 * @param {string} projectId - Project folder id
 */
async function deleteFromCloudinary(projectId) {
  return deleteProjectFolder(projectId);
}

module.exports = {
  uploadToCloudinary,
  deleteFromCloudinary,
  deleteProjectFolder,
  deleteClipAssets
};
