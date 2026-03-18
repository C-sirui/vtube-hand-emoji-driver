# VTube Hand Emoji Driver

Real-time hand-gesture emoji control for VTube Studio.

This Node/TypeScript app reads VTube Studio hand tracking data and drives left/right emoji items live on your model.

## Recommended Repo Name

Use this as your GitHub repo name:

`vtube-hand-emoji-driver`

Backup options:

- `vts-hand-emoji-driver`
- `vtuber-hand-emoji-controller`

## Features

- Reads built-in VTS hand tracking parameters each frame.
- Classifies gestures from finger curl plus angle signals.
- Maps gestures to emoji PNG files.
- Keeps only active left and right emoji instances loaded to reduce scene-limit issues.
- Includes local settings panel for live tuning.
- Supports optional model-follow behavior (position, size, order).

## Requirements

- VTube Studio running.
- In VTube Studio, enable Plugin API access.
- In VTube Studio webcam settings, enable hand tracking.
- Node.js 20+ recommended.

## Quick Start

```bash
npm install
copy config.example.json config.json
npm run typecheck
npm test
npm run start
```

First run will prompt API permission in VTube Studio. Accept it and a token file is saved to `./.vts-token.json`.

## Settings Panel

1. Start plugin: `npm run start`
2. Open: `http://127.0.0.1:3939`
3. Tune values live, then click save to write `config.json`

Panel capabilities:

- Scale and center tuning.
- Emoji size and render order.
- Live gesture and file monitor.
- Gesture to file remapping.
- Runtime emoji reload.

## Gesture-to-Emoji Mapping

Default mapping is defined in [src/emoji-map.ts](src/emoji-map.ts).  
Place mapped PNG files in your VTube Studio `Items` directory (or set `emoji.assetsDir` in config).

## Config Highlights

Edit `config.json` to tune behavior:

- `mapping.scaleX/scaleY`: sensitivity.
- `mapping.offsetX/offsetY`: global position offset.
- `mapping.minX/maxX/minY/maxY`: clamp bounds.
- `mapping.smoothAlpha`: movement smoothing.
- `mapping.deadzoneX/deadzoneY`: anti-jitter near center.
- `mapping.autoCenter`: optional first-detect calibration.
- `modelFollow.*`: anchor to model motion and scale.
- `emojiSwitch.*`: switch stability and responsiveness.
- `vtsControls.*`: optional live parameter sync from VTS custom params.
- `panel.*`: local web panel host and port.

## Steam Publishing Notes

This project can fit Steam's non-game software category as a "Player Tool" if your store page and behavior match policy.

Current Steamworks requirements to plan around:

- Steam Direct fee is `$100` per product.
- Valve review is required before release.
- A 30-day wait applies after paying the app fee before release.
- Your Coming Soon page must be public for at least 2 weeks.
- Store presence review and build review typically take 3-5 business days each.

### Suggested Steam Release Plan

1. Package a clean Windows build (single folder users can launch).
2. Include first-run setup for VTube Studio item paths.
3. Create Steam app as software (Player Tools category).
4. Publish Coming Soon page early to satisfy timing requirements.
5. Submit store and build checklists, then mark ready for review.
6. Release via Steamworks "Release App" when both are approved.

### Build Steam Package

```bash
npm run package:steam
```

Output folder:

`release/steam/VTubeHandEmojiDriver`

Use `Launch VTube Hand Emoji Driver.bat` as your Steam launch target.  
The package includes its own `node.exe` runtime, so end users do not need Node installed.

## Development

```bash
npm run dev
```

## License

MIT
