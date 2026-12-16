# FreeHand Code

FreeHand Code is a macOS desktop app for working with a local Freehand agent runtime. It provides a chat workspace with queues, steering, model routing, usage tracking, and a timeline of agent steps.

## Features

- Chat with a local Freehand agent and keep long-running sessions alive.
- Queue follow-up messages, steer a running turn, edit or reorder queued items, and stop a turn.
- Automatic model routing with visibility into the selected model.
- Steps timeline with tool activity, total task time, and earlier-step navigation.
- Usage and account status from OpenCode Go.
- Chat links, bookmarks, archive, and per-project organization.
- Sandboxed Electron window with context isolation and no Node integration in the renderer.

## Requirements

- macOS on Apple Silicon.
- Node.js and npm.
- The Freehand Python runtime installed in the pipx environment expected by `core/runner.js` (`freehand-ai`).
- OpenCode Go credentials available through `opencode auth login`.

## Development

```bash
npm install
npm test
npm run build
npm start
```

`npm run build` creates a signed app bundle under `dist/FreeHand Code-darwin-arm64/`.

## Notes

This repository does not currently include a license. Unless you add one, the code is published for viewing and collaboration but is not automatically licensed for reuse.
