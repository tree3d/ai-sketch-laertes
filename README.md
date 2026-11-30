# AI Sketch

A drawing app for a stylus tablet on your own network, with AI image generation built in. Sketch with pressure-sensitive brushes, then let an image model refine the canvas, fill a selection, or place new elements in labeled boxes. Every result lands on a new layer.

AI Sketch is a Vue 3 + TypeScript web app with an Express server. It runs in the tablet's browser over your LAN, installs as a web app on Android, and works with a mouse on the desktop too.

![The AI Sketch canvas with a skull-and-hand drawing](docs/screenshots/canvas.webp)

## Highlights

- **Brushes.** 38 presets across sketching, inking, painting, watercolor and blending. They respond to pressure, tilt and speed.
  - Graphite, charcoal, markers and other dry media use a GPU contact model. Paper grain shows through and pigment builds up where strokes cross.
  - Gouache and oil carry wet paint that mixes and runs dry.
- **Layers.** Up to 24 raster layers, with 26 blend modes, opacity and visibility. Reorder by drag and drop; merge the visible layers.
- **Selections.** Lasso, rectangle and ellipse, with add, subtract and invert. Painting stays inside the selection. The selection also becomes the edit mask for AI requests.
- **AI generation.** Each prompt uses the visible canvas as its reference:
  - **GPT Image 2** for edits;
  - **Krea 2 Inpaint**, run locally, with a strength slider and LoRA stacks;
  - **Flux 3**, with labeled bounding boxes that place new elements.
- **Live render.** A local SDXL model re-renders the sketch a moment after each stroke. Bake the result into a layer or merge it.
- **Text to image and image edit.** Text to image uses Krea 2, MOSS, Qwen 2.1 or GPT Image 2. Image edit gives instruction-based edits with Qwen 2.1 Edit or Flux 3 Klein.
- **Prompt assist.** Enhance or refine any prompt with a local LLM (Ollama in Docker, started and stopped from the app).
- **Touch-first canvas.** Pinch to zoom and rotate, then double-tap outside the canvas to straighten the view. There is also an eyedropper, a bucket fill and 8-step undo.
- **Your data stays local.**
  - Canvases autosave in the browser.
  - **Save to server** syncs layered canvases between devices, with revision conflict checks.
  - An image mailbox exchanges pictures with other apps on the same gateway.

## Screenshots

|                                                                                       |                                                                             |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| ![Layers panel with seven layers](docs/screenshots/layers.webp)                       | ![Brush picker showing the inking presets](docs/screenshots/brushes.webp)   |
| **Layers:** blend modes, opacity, drag to reorder, merge visible                      | **Brushes:** live GPU previews of each preset                               |
| ![Generate image panel with a prompt for GPT Image 2](docs/screenshots/generate.webp) | ![Flux 3 with two labeled bounding boxes](docs/screenshots/flux-boxes.webp) |
| **Generate image:** the canvas is the reference, and the result is a new layer        | **Flux 3 bounding boxes:** describe what goes where                         |
| ![Ellipse selection around the skull](docs/screenshots/selection.webp)                | ![Live render panel](docs/screenshots/live-render.webp)                     |
| **Selections:** limit brushes and AI edits to an area                                 | **Live render:** a fast SDXL pass after every stroke                        |

## Quick start

Requires **Node 24** and **pnpm 12**.

```sh
pnpm install
pnpm dev
```

- The app runs on port **47320** and the API on port **47321**. Both listen on all interfaces so a tablet on the LAN can connect.
- Open `http://localhost:47320`. With certificates in place (see below), use `https://`.

For production:

```sh
pnpm build
pnpm start
```

Express then serves the built app and the API together on port 47321.

### HTTPS and installing on a tablet

Chrome only installs web apps, and allows several device APIs, on a secure origin.

1. Run `pnpm cert`. It uses [mkcert](https://github.com/FiloSottile/mkcert) to create `certs/lan.pem` and `certs/lan-key.pem` for localhost and the machine's LAN addresses.
2. Restart the servers. Both pick the certificate up automatically.
3. Trust mkcert's `rootCA.pem` once on the tablet.
4. Open `https://<your-LAN-IP>:47320/` and choose **Install app** in Settings (or Chrome's install menu).

Certificates and keys are ignored by Git.

Browser storage belongs to the origin. Switching from `http` to `https`, or from `localhost` to the LAN address, starts with an empty device gallery. To move a canvas across, use **Save to server**.

## AI features

Generation goes through a separate image gateway, [**laertes-server-redux**](https://github.com/tree3d/laertes-server-redux). It provides:

- OpenAI and BFL access;
- a local ComfyUI queue;
- an LLM lane on a local Ollama Docker container, which it starts and stops;
- the app mailbox.

Set it up next to AI Sketch:

```sh
git clone https://github.com/tree3d/laertes-server-redux.git
cd laertes-server-redux
npm install
cp .env.example .env     # add the API keys you need
npm run build
npm start                # http://127.0.0.1:3780
```

Its [README](https://github.com/tree3d/laertes-server-redux#readme) lists what it needs: Node, a running ComfyUI with a few custom node packs, Docker with an Ollama container for prompt assist, and API keys only for the cloud providers you use.

AI Sketch's server calls the gateway over HTTP, at `http://127.0.0.1:3780` by default, which is where the gateway listens. Provider credentials stay in the gateway and are never sent to the browser.

Without a gateway, the drawing app works fully and the AI panels show an error.

Prompt assist needs a model. Pick an installed one in its settings, or type any Ollama tag. **Start** runs the container, downloads the model if it is missing and loads it. Chats never start the container or download anything.

> GPT Image and Flux requests are billed by their providers. Krea, SDXL, MOSS, Qwen and Klein jobs run on your own GPU through ComfyUI.

## Configuration

The server reads these environment variables:

| Variable                   | Default                 | Purpose                                          |
| -------------------------- | ----------------------- | ------------------------------------------------ |
| `PORT`                     | `47321`                 | Express port                                     |
| `SKETCH_DATA_DIR`          | `data/`                 | Server gallery, canvases and SQLite database     |
| `SKETCH_PASSCODE`          | none                    | Require an `x-sketch-passcode` header on the API |
| `SKETCH_IMAGE_GATEWAY_URL` | `http://127.0.0.1:3780` | Image gateway base URL                           |
| `SKETCH_MAILBOX_URL`       | the gateway URL         | Mailbox endpoint                                 |
| `SKETCH_MAILBOX_NAME`      | `ai-sketch`             | This app's name in the mailbox directory         |

The default ports live in `packages/shared/src/ports.ts`.

The passcode is entered in the app's Settings panel. AI Sketch is a single-user app for a trusted network. Do not expose it to the public internet.

## Project layout

| Path               | Contents                                                                |
| ------------------ | ----------------------------------------------------------------------- |
| `apps/web`         | Vue app: canvas, brushes (WebGL2 with a Canvas2D fallback), panels, PWA |
| `apps/server`      | Express API: gallery, layered canvas sync, gateway bridges, mailbox     |
| `packages/engine`  | Framework-free input pipeline and brush dynamics                        |
| `packages/brushes` | Default presets and procedural texture atlases                          |
| `packages/shared`  | Preset schema and blend-mode taxonomy                                   |
| `design`           | Icon sources and slicing scripts                                        |

## Checks

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
```

Server integration tests run against stub gateways and never call real providers. For example:

```sh
pnpm --filter @ai-sketch/server build
node --experimental-strip-types apps/server/test/imageGeneration.test.ts
```

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
