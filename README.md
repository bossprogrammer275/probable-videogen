# Probable VideoGen

A Magic Hour-powered AI video studio with two selectable video models:

- **LTX 2.5** for text-to-video and image-to-video.
- **MiniMax H3** for text-to-video and image-to-video, including named image references in text-to-video.

## Studio features

- Text-to-video with model selection, aspect ratio, duration and audio controls.
- MiniMax H3 named image references (up to 10). Give each image a short name and refer to it in the prompt with `@name`.
- Image-to-video with a starting image and optional ending frame.
- Local result gallery with downloads and prompt copying.

Reference images are shown for MiniMax H3 because LTX 2.5 is not listed as a reference-capable model by the current Text-to-Video API.

## Requirements

- Node.js 22 or newer
- pnpm
- Magic Hour API keys
- Cloudinary credentials
- Appwrite credentials when `USE_APPWRITE_KEYS=true`

## Environment

```env
PORT=9000
APPWRITE_ENDPOINT=
APPWRITE_PROJECT_ID=
APPWRITE_API_KEY=
USE_APPWRITE_KEYS=true
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
```

When Appwrite key syncing is disabled, provide local Magic Hour keys through `data/magichour-keys.json`.

## Run

```bash
pnpm install
pnpm start
```

The studio is served from `public/index.html`.
