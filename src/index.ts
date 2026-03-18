import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import WebSocket from 'ws';

type VtsBase = {
  apiName: 'VTubeStudioPublicAPI';
  apiVersion: '1.0';
  requestID?: string;
  messageType: string;
  data?: any;
};

import { classifyGesture, DEFAULT_GESTURE_CONFIG, type GestureConfig } from './gesture';
import { DEFAULT_EMOJI_MAP } from './emoji-map';
import type { GestureKey, GestureResult } from './gesture';

type Config = {
  vts: {
    url: string;
    pluginName: string;
    pluginDeveloper: string;
    tokenFile: string;
    itemsLibraryDir?: string;
  };
  mapping: {
    scaleX: number;
    scaleY: number;
    offsetX: number;
    offsetY: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    smoothAlpha: number;
    fps: number;
    autoCenter?: boolean;
    inputCenterX?: number;
    inputCenterY?: number;
    deadzoneX?: number;
    deadzoneY?: number;
    invertX?: boolean;
    invertY?: boolean;
    entryAlpha?: number;
    entryBoostFrames?: number;
  };
  gesture?: Partial<GestureConfig>;
  emoji?: {
    assetsDir?: string;
    map?: Partial<Record<GestureKey, string>>;
  };
  debug?: {
    printGestures?: boolean;
    printEveryNFrames?: number;
  };
  hide: {
    offscreenX: number;
    offscreenY: number;
  };
  modelFollow?: {
    enabled?: boolean;
    scaleOffsetsByModelSize?: boolean;
    scaleCenterOffsetsByModelSize?: boolean;
    rotateOffsetsByModelRotation?: boolean;
    scaleItemsWithModel?: boolean;
    sizeSensitivity?: number;
    smallScaleExponent?: number;
    largeScaleExponent?: number;
    minScaleFactor?: number;
    maxScaleFactor?: number;
    centerOffsetX?: number;
    centerOffsetY?: number;
    baseItemSize?: number;
    minItemSize?: number;
    maxItemSize?: number;
    itemOrder?: number;
    emojiSizeRatio?: number;
  };
  vtsControls?: {
    enabled?: boolean;
    createIfMissing?: boolean;
    pollEveryNFrames?: number;
    params?: {
      inputCenterX?: string;
      inputCenterY?: string;
      centerOffsetX?: string;
      centerOffsetY?: string;
      scaleX?: string;
      scaleY?: string;
    };
  };
  emojiSwitch?: {
    enabled?: boolean;
    minScore?: number;
    holdFrames?: number;
    cooldownMs?: number;
    evalEveryNFrames?: number;
    preloadAllMappedEmojis?: boolean;
  };
  panel?: {
    enabled?: boolean;
    host?: string;
    port?: number;
  };
};

type ModelFollowConfig = {
  enabled: boolean;
  scaleOffsetsByModelSize: boolean;
  scaleCenterOffsetsByModelSize: boolean;
  rotateOffsetsByModelRotation: boolean;
  scaleItemsWithModel: boolean;
  sizeSensitivity: number;
  smallScaleExponent: number;
  largeScaleExponent: number;
  minScaleFactor: number;
  maxScaleFactor: number;
  centerOffsetX: number;
  centerOffsetY: number;
  baseItemSize: number;
  minItemSize: number;
  maxItemSize: number;
  itemOrder: number;
  emojiSizeRatio: number;
};

type ModelPose = {
  positionX: number;
  positionY: number;
  rotation: number;
  size: number;
};

type VtsControlsConfig = {
  enabled: boolean;
  createIfMissing: boolean;
  pollEveryNFrames: number;
  params: {
    inputCenterX: string;
    inputCenterY: string;
    centerOffsetX: string;
    centerOffsetY: string;
    scaleX: string;
    scaleY: string;
  };
};

type PanelConfig = {
  enabled: boolean;
  host: string;
  port: number;
};

type RuntimeTuning = {
  inputCenterX: number;
  inputCenterY: number;
  centerOffsetX: number;
  centerOffsetY: number;
  scaleX: number;
  scaleY: number;
  emojiSizeRatio: number;
  emojiOrder: number;
};

type EmojiSwitchConfig = {
  enabled: boolean;
  minScore: number;
  holdFrames: number;
  cooldownMs: number;
  evalEveryNFrames: number;
  preloadAllMappedEmojis: boolean;
};

type Side = 'left' | 'right';

type HandSwitchState = {
  activeGesture: GestureKey;
  activeItemID: string;
  pendingGesture: GestureKey | null;
  pendingFrames: number;
  lastSwitchAtMs: number;
  wasFoundLastFrame: boolean;
  entryFramesRemaining: number;
};

type GestureFileMonitorEntry = {
  gesture: GestureKey;
  fileName: string;
  inVts: boolean;
  inAssetsDir: boolean;
  preloadedLeft: boolean;
  preloadedRight: boolean;
  resolvedFileName: string | null;
};

type RuntimeMonitor = {
  left: {
    found: boolean;
    detectedGesture: GestureKey;
    detectedScore: number;
    activeGesture: GestureKey;
    activeFileName: string;
  };
  right: {
    found: boolean;
    detectedGesture: GestureKey;
    detectedScore: number;
    activeGesture: GestureKey;
    activeFileName: string;
  };
  preload: {
    loadedInstances: number;
    missingInVts: number;
    basenameMatched: number;
    absolutePathLoaded: number;
    presentInAssetsDirButMissingInVts: number;
  };
  files: GestureFileMonitorEntry[];
  availableFiles: string[];
  mapping: Partial<Record<GestureKey, string>>;
  updatedAtMs: number;
};

type ActionResult = {
  ok: boolean;
  message: string;
};

const PARAMS = {
  leftFound: 'HandLeftFound',
  leftX: 'HandLeftPositionX',
  leftY: 'HandLeftPositionY',
  rightFound: 'HandRightFound',
  rightX: 'HandRightPositionX',
  rightY: 'HandRightPositionY'
} as const;

const TUNING_LIMITS = {
  inputCenterMin: -8,
  inputCenterMax: 8,
  centerOffsetMin: -0.8,
  centerOffsetMax: 0.8,
  scaleMin: 0.01,
  scaleMax: 0.03,
  emojiSizeRatioMin: 0.2,
  emojiSizeRatioMax: 3.0,
  emojiOrderMin: -30,
  emojiOrderMax: 30
} as const;

const EMOJI_GESTURES = Object.keys(DEFAULT_EMOJI_MAP) as GestureKey[];

function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n));
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function resolveModelFollowConfig(cfg: Config): ModelFollowConfig {
  const raw = cfg.modelFollow ?? {};
  const minItemSize = clamp(raw.minItemSize ?? 0.05, 0, 1);
  const maxItemSize = clamp(raw.maxItemSize ?? 1.0, minItemSize, 1);
  const baseItemSize = clamp(raw.baseItemSize ?? 0.25, minItemSize, maxItemSize);

  return {
    enabled: raw.enabled ?? true,
    scaleOffsetsByModelSize: raw.scaleOffsetsByModelSize ?? true,
    scaleCenterOffsetsByModelSize: (raw as any).scaleCenterOffsetsByModelSize ?? true,
    rotateOffsetsByModelRotation: raw.rotateOffsetsByModelRotation ?? false,
    scaleItemsWithModel: raw.scaleItemsWithModel ?? false,
    sizeSensitivity: clamp((raw as any).sizeSensitivity ?? 1.2, 0, 5),
    smallScaleExponent: clamp((raw as any).smallScaleExponent ?? 1.8, 0.2, 6),
    largeScaleExponent: clamp((raw as any).largeScaleExponent ?? 1.0, 0.2, 6),
    minScaleFactor: clamp((raw as any).minScaleFactor ?? 0.05, 0.01, 20),
    maxScaleFactor: clamp((raw as any).maxScaleFactor ?? 3.0, 0.05, 20),
    centerOffsetX: Number((raw as any).centerOffsetX ?? 0),
    centerOffsetY: Number((raw as any).centerOffsetY ?? 0),
    baseItemSize,
    minItemSize,
    maxItemSize,
    itemOrder: Math.round(clamp(Number((raw as any).itemOrder ?? -10), TUNING_LIMITS.emojiOrderMin, TUNING_LIMITS.emojiOrderMax)),
    emojiSizeRatio: clamp(Number((raw as any).emojiSizeRatio ?? 1), TUNING_LIMITS.emojiSizeRatioMin, TUNING_LIMITS.emojiSizeRatioMax)
  };
}

function resolveVtsControlsConfig(cfg: Config): VtsControlsConfig {
  const raw = cfg.vtsControls ?? {};
  const params = raw.params ?? {};

  return {
    enabled: raw.enabled ?? false,
    createIfMissing: raw.createIfMissing ?? true,
    pollEveryNFrames: Math.max(1, raw.pollEveryNFrames ?? 10),
    params: {
      inputCenterX: params.inputCenterX ?? 'HEInputCenterX',
      inputCenterY: params.inputCenterY ?? 'HEInputCenterY',
      centerOffsetX: params.centerOffsetX ?? 'HECenterOffsetX',
      centerOffsetY: params.centerOffsetY ?? 'HECenterOffsetY',
      scaleX: params.scaleX ?? 'HEScaleX',
      scaleY: params.scaleY ?? 'HEScaleY'
    }
  };
}

function resolvePanelConfig(cfg: Config): PanelConfig {
  const raw = cfg.panel ?? {};
  return {
    enabled: raw.enabled ?? true,
    host: raw.host ?? '127.0.0.1',
    port: Math.max(1024, Math.min(65535, raw.port ?? 3939))
  };
}

function resolveEmojiSwitchConfig(cfg: Config): EmojiSwitchConfig {
  const raw = cfg.emojiSwitch ?? {};
  return {
    enabled: raw.enabled ?? true,
    minScore: clamp(raw.minScore ?? 0.7, 0, 1),
    holdFrames: Math.max(1, Math.floor(raw.holdFrames ?? 1)),
    cooldownMs: Math.max(0, Math.floor(raw.cooldownMs ?? 0)),
    evalEveryNFrames: Math.max(1, Math.floor(raw.evalEveryNFrames ?? 1)),
    preloadAllMappedEmojis: raw.preloadAllMappedEmojis ?? false
  };
}

function resolveEmojiFileMap(cfg: Config): Partial<Record<GestureKey, string>> {
  const fromCfg = cfg.emoji?.map ?? {};
  const out: Partial<Record<GestureKey, string>> = {};
  for (const gesture of EMOJI_GESTURES) {
    const candidate = String(fromCfg[gesture] ?? DEFAULT_EMOJI_MAP[gesture] ?? '').trim();
    out[gesture] = candidate;
  }
  return out;
}

function parseModelPose(resp: any): ModelPose | null {
  if (!resp?.data?.modelLoaded) return null;

  const pos = resp?.data?.modelPosition;
  if (!pos) return null;

  const modelPose: ModelPose = {
    positionX: Number(pos.positionX ?? 0),
    positionY: Number(pos.positionY ?? 0),
    rotation: Number(pos.rotation ?? 0),
    size: Number(pos.size ?? 0)
  };

  if (!Number.isFinite(modelPose.positionX) || !Number.isFinite(modelPose.positionY) || !Number.isFinite(modelPose.rotation) || !Number.isFinite(modelPose.size)) {
    return null;
  }

  return modelPose;
}

function getModelScaleFactor(currentSize: number, baseSize: number, cfg: ModelFollowConfig) {
  // Keep scaling stable near the min/max ends of VTS' [-100, 100] model-size range.
  const linear = 1 + ((currentSize - baseSize) / 100) * cfg.sizeSensitivity;
  const curved = linear < 1
    ? Math.pow(Math.max(0.001, linear), cfg.smallScaleExponent)
    : Math.pow(linear, cfg.largeScaleExponent);
  return clamp(curved, cfg.minScaleFactor, cfg.maxScaleFactor);
}

function applyModelTransform(
  x: number,
  y: number,
  modelPose: ModelPose,
  cfg: ModelFollowConfig,
  baseModelSize: number
) {
  let cx = cfg.centerOffsetX;
  let cy = cfg.centerOffsetY;
  let tx = x;
  let ty = y;

  const scale = getModelScaleFactor(modelPose.size, baseModelSize, cfg);

  if (cfg.scaleOffsetsByModelSize) {
    tx *= scale;
    ty *= scale;
  }

  if (cfg.scaleCenterOffsetsByModelSize) {
    cx *= scale;
    cy *= scale;
  }

  if (cfg.rotateOffsetsByModelRotation) {
    const rad = (modelPose.rotation * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const rcx = cx * c - cy * s;
    const rcy = cx * s + cy * c;
    const rx = tx * c - ty * s;
    const ry = tx * s + ty * c;
    cx = rcx;
    cy = rcy;
    tx = rx;
    ty = ry;
  }

  return {
    x: modelPose.positionX + cx + tx,
    y: modelPose.positionY + cy + ty
  };
}

function normalizeHandAxis(rawValue: number, center: number, deadzone: number, invert: boolean) {
  let delta = rawValue - center;
  if (invert) delta = -delta;

  const dz = Math.max(0, deadzone);
  const abs = Math.abs(delta);
  if (abs <= dz) return 0;
  return Math.sign(delta) * (abs - dz);
}

function normalizeHandXToModelAxis(rawX: number, side: 'left' | 'right') {
  // VTS semantics:
  // - Left hand: +X is outwards (towards screen-left), -X is inwards (towards screen-right)
  // - Right hand: +X is outwards (towards screen-right), -X is inwards (towards screen-left)
  // Convert both to a shared model axis where positive means screen-right.
  return side === 'left' ? -rawX : rawX;
}

function normalizeHandAngleZ(rawAngleZ: number, side: 'left' | 'right') {
  // Hand angle sign is mirrored between left/right hand coordinate frames in VTS.
  // Normalize both hands to a shared convention before gesture classification.
  return side === 'left' ? -rawAngleZ : rawAngleZ;
}

function loadConfig(): Config {
  const configPath = path.resolve(process.cwd(), 'config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error(`Missing config.json. Copy config.example.json -> config.json (cwd: ${process.cwd()})`);
  }
  return JSON.parse(fs.readFileSync(configPath, 'utf8')) as Config;
}

function saveConfig(cfg: Config) {
  const configPath = path.resolve(process.cwd(), 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8');
}

function resolveFileWithinDir(rootDir: string, relativeFile: string) {
  if (!relativeFile || path.isAbsolute(relativeFile)) return null;
  const root = path.resolve(rootDir);
  const resolved = path.resolve(root, relativeFile.replace(/\\/g, '/'));
  const rel = path.relative(root, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

function mimeTypeForImage(filePath: string) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.avif') return 'image/avif';
  if (ext === '.bmp') return 'image/bmp';
  return 'application/octet-stream';
}

function detectVtsItemsLibraryDir() {
  const steamRoots = [
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'] as string, 'Steam') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles as string, 'Steam') : '',
    'C:/Program Files (x86)/Steam',
    'C:/Program Files/Steam',
    'C:/Steam',
    'D:/Steam',
    'E:/Steam',
    'F:/Steam'
  ];
  const steamRootSet = new Set<string>();
  for (const root of steamRoots) {
    if (!root) continue;
    const normalized = path.resolve(root);
    if (fs.existsSync(normalized) && fs.statSync(normalized).isDirectory()) {
      steamRootSet.add(normalized);
    }
  }

  const steamAppsRoots = new Set<string>();
  for (const steamRoot of steamRootSet) {
    const defaultSteamApps = path.join(steamRoot, 'steamapps');
    if (fs.existsSync(defaultSteamApps) && fs.statSync(defaultSteamApps).isDirectory()) {
      steamAppsRoots.add(defaultSteamApps);
    }

    const libraryVdf = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
    if (!fs.existsSync(libraryVdf) || !fs.statSync(libraryVdf).isFile()) continue;
    try {
      const raw = fs.readFileSync(libraryVdf, 'utf8');
      const re = /"path"\s+"([^"]+)"/g;
      for (let m = re.exec(raw); m; m = re.exec(raw)) {
        const libRoot = m[1].replace(/\\\\/g, '/');
        const steamApps = path.join(libRoot, 'steamapps');
        if (fs.existsSync(steamApps) && fs.statSync(steamApps).isDirectory()) {
          steamAppsRoots.add(path.resolve(steamApps));
        }
      }
    } catch {
      // Ignore parsing failures and continue with known roots.
    }
  }

  for (const steamApps of steamAppsRoots) {
    const candidate = path.join(steamApps, 'common', 'VTube Studio', 'VTube Studio_Data', 'StreamingAssets', 'Items');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  return null;
}

type TokenFile = { authenticationToken: string };

function readToken(tokenFile: string): string | null {
  const p = path.resolve(process.cwd(), tokenFile);
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as TokenFile;
    return parsed.authenticationToken || null;
  } catch {
    return null;
  }
}

function writeToken(tokenFile: string, token: string) {
  const p = path.resolve(process.cwd(), tokenFile);
  fs.writeFileSync(p, JSON.stringify({ authenticationToken: token }, null, 2), 'utf8');
}

class VtsClient {
  private ws: WebSocket | null = null;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void; timeout: NodeJS.Timeout }>();
  private reqSeq = 0;

  constructor(private readonly url: string) {}

  private rejectAllPending(error: Error) {
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  async connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    this.ws = new WebSocket(this.url);

    this.ws.on('message', (buf: WebSocket.RawData) => {
      let msg: any;
      try {
        msg = JSON.parse(buf.toString('utf8'));
      } catch {
        return;
      }
      const requestID = msg?.requestID;
      if (requestID && this.pending.has(requestID)) {
        const { resolve, timeout } = this.pending.get(requestID)!;
        clearTimeout(timeout);
        this.pending.delete(requestID);
        resolve(msg);
      }
    });

    this.ws.on('close', () => {
      this.rejectAllPending(new Error('VTube Studio websocket connection closed.'));
    });

    this.ws.on('error', (err: Error) => {
      this.rejectAllPending(err);
    });

    await new Promise<void>((resolve, reject) => {
      this.ws!.once('open', () => resolve());
      this.ws!.once('error', (err) => reject(err));
    });
  }

  async close() {
    if (!this.ws) return;

    const ws = this.ws;
    this.ws = null;

    this.rejectAllPending(new Error('VtsClient closed.'));

    if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
      return;
    }

    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        resolve();
      };

      ws.once('close', done);
      ws.once('error', done);
      ws.close();
      setTimeout(done, 300);
    });
  }

  async request<T = any>(messageType: string, data?: any, requestID?: string): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new Error('VTube Studio websocket is not connected.');
    }

    const id = requestID ?? `req_${++this.reqSeq}`;
    const payload: VtsBase = {
      apiName: 'VTubeStudioPublicAPI',
      apiVersion: '1.0',
      requestID: id,
      messageType,
      data
    };

    const p = new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`Timeout waiting for response to ${messageType} (${id})`));
        }
      }, 5000);
      this.pending.set(id, { resolve: resolve as any, reject, timeout });
    });

    ws.send(JSON.stringify(payload));
    const resp: any = await p;
    if (resp?.messageType === 'APIError') {
      const errorId = resp?.data?.errorID;
      const errorMsg = resp?.data?.message ?? resp?.data?.errorMessage ?? 'Unknown API error';
      throw new Error(`VTS APIError${errorId !== undefined ? ` ${errorId}` : ''}: ${String(errorMsg)}`);
    }
    return resp as T;
  }
}

async function ensureCustomParameter(
  vts: VtsClient,
  parameterName: string,
  explanation: string,
  min: number,
  max: number,
  defaultValue: number
) {
  try {
    await vts.request<any>('ParameterCreationRequest', {
      parameterName,
      explanation,
      min,
      max,
      defaultValue
    });
  } catch (err: any) {
    const msg = String(err?.message ?? err ?? '');
    // If it already exists or cannot be created, keep running and just try to read it.
    if (!msg.includes('exists')) {
      console.warn(`[vts-hand-emoji] warning: could not create custom parameter "${parameterName}": ${msg}`);
    }
  }
}

async function readNumberParam(vts: VtsClient, name: string, fallback: number) {
  try {
    const resp = await vts.request<any>('ParameterValueRequest', { name });
    const v = Number(resp?.data?.value);
    return Number.isFinite(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

async function tryLoadItemInstance(
  vts: VtsClient,
  fileName: string,
  offscreenX: number,
  offscreenY: number,
  defaultSize: number,
  order: number
) {
  const resp = await vts.request<any>('ItemLoadRequest', {
    fileName,
    positionX: offscreenX,
    positionY: offscreenY,
    size: defaultSize,
    rotation: 0,
    fadeTime: 0,
    order: Math.round(clamp(order, TUNING_LIMITS.emojiOrderMin, TUNING_LIMITS.emojiOrderMax)),
    failIfOrderTaken: false,
    smoothing: 0,
    censored: false,
    flipped: false,
    locked: false,
    unloadWhenPluginDisconnects: true
  });
  const id = String(resp?.data?.instanceID ?? '');
  if (!id) {
    throw new Error('ItemLoadResponse missing instanceID');
  }
  return id;
}

function updateSwitchState(
  state: HandSwitchState,
  candidateGesture: GestureKey,
  nowMs: number,
  cfg: EmojiSwitchConfig,
  sideItems: Map<GestureKey, string>,
  itemsToHide: Set<string>
) {
  if (candidateGesture === state.activeGesture) {
    state.pendingGesture = null;
    state.pendingFrames = 0;
    return;
  }

  if (state.pendingGesture === candidateGesture) {
    state.pendingFrames++;
  } else {
    state.pendingGesture = candidateGesture;
    state.pendingFrames = 1;
  }

  const requiredFrames = candidateGesture === 'none' ? 1 : cfg.holdFrames;
  if (state.pendingFrames < requiredFrames) return;

  if (candidateGesture === 'none') {
    if (state.activeItemID) {
      itemsToHide.add(state.activeItemID);
    }
    state.activeGesture = 'none';
    state.activeItemID = '';
    state.lastSwitchAtMs = nowMs;
    state.pendingGesture = null;
    state.pendingFrames = 0;
    return;
  }

  if (nowMs - state.lastSwitchAtMs < cfg.cooldownMs) return;

  const mappedItem = sideItems.get(candidateGesture);
  if (!mappedItem) {
    // Gesture detected but no loaded item exists yet; keep current active state.
    return;
  }

  const nextItem = mappedItem;
  if (nextItem !== state.activeItemID) {
    if (state.activeItemID) itemsToHide.add(state.activeItemID);
    state.activeItemID = nextItem;
  }

  state.activeGesture = candidateGesture;
  state.lastSwitchAtMs = nowMs;
  state.pendingGesture = null;
  state.pendingFrames = 0;
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
      if (body.length > 1024 * 32) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function renderSettingsPanelHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hand Emoji Control Panel</title>
  <style>
    :root { font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif; color-scheme: light; }
    body { margin: 16px; max-width: 1100px; font-size: 13px; color: #0f172a; background: #f3f5fb; }
    h1 { margin: 0; font-size: 22px; }
    h2 { margin: 0 0 10px; font-size: 15px; }
    .subtitle { margin: 4px 0 0; color: #475569; font-size: 12px; }
    .header { margin-bottom: 12px; }
    .layout { display: grid; gap: 12px; grid-template-columns: minmax(340px, 460px) minmax(440px, 1fr); align-items: start; }
    .card { border: 1px solid #d2dae8; border-radius: 12px; padding: 12px; background: #ffffff; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
    .row { margin: 10px 0; }
    .top { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; color: #1f2937; }
    .control { display: grid; grid-template-columns: 1fr 78px; gap: 8px; align-items: center; }
    input[type="range"] { width: 100%; margin: 0; accent-color: #2563eb; }
    input.number { width: 100%; box-sizing: border-box; padding: 4px 6px; font-size: 12px; border: 1px solid #aeb8c9; border-radius: 7px; }
    select.map-select { width: 100%; box-sizing: border-box; padding: 4px 6px; font-size: 12px; border: 1px solid #aeb8c9; border-radius: 7px; background: #fff; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    button { padding: 8px 11px; border: 1px solid #8ea3d0; border-radius: 8px; background: #ebf1ff; color: #0f172a; cursor: pointer; font-size: 12px; font-weight: 600; }
    button:hover { background: #dce8ff; }
    .btn-primary { background: #2563eb; border-color: #1d4ed8; color: #ffffff; }
    .btn-primary:hover { background: #1d4ed8; }
    #status { margin-top: 10px; font-size: 12px; color: #334155; min-height: 18px; font-weight: 600; }
    .monitor-grid { display: grid; gap: 8px; grid-template-columns: 1fr 1fr; margin-bottom: 10px; }
    .metric { border: 1px solid #d8dee9; border-radius: 8px; padding: 6px 8px; background: #ffffff; }
    .metric-title { font-size: 11px; color: #334155; margin-bottom: 3px; font-weight: 600; }
    .metric-main { font-size: 12px; font-weight: 700; color: #0f172a; }
    .muted { color: #64748b; font-size: 11px; }
    .mini-actions { display: flex; gap: 8px; margin-bottom: 8px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border-bottom: 1px solid #e3e8f0; padding: 5px 4px; text-align: left; vertical-align: middle; }
    th { font-size: 11px; color: #334155; font-weight: 700; }
    td { font-size: 11px; color: #1f2937; }
    .yes { color: #0f766e; font-weight: 600; }
    .no { color: #b91c1c; font-weight: 600; }
    .thumb { width: 30px; height: 30px; object-fit: contain; background: #f8fafc; border: 1px solid #dbe2ea; border-radius: 4px; }
    .nowrap { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: inline-block; max-width: 100%; }
    .pill { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
    .pill.above { color: #1d4ed8; background: #dbeafe; }
    .pill.below { color: #475569; background: #e2e8f0; }
    @media (max-width: 900px) {
      .layout { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>Hand Emoji Control Panel</h1>
    <p class="subtitle">Live tune movement, emoji size/layer, and map files to gestures without restart.</p>
  </div>
  <div class="layout">
    <section class="card">
      <h2>Live Controls</h2>
      <div class="row">
        <div class="top"><span>Input Center X</span><span id="v_inputCenterX">0.00</span></div>
        <div class="control">
          <input id="inputCenterX_range" type="range" min="${TUNING_LIMITS.inputCenterMin}" max="${TUNING_LIMITS.inputCenterMax}" step="0.01">
          <input id="inputCenterX_num" class="number" type="number" min="${TUNING_LIMITS.inputCenterMin}" max="${TUNING_LIMITS.inputCenterMax}" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top"><span>Input Center Y</span><span id="v_inputCenterY">0.00</span></div>
        <div class="control">
          <input id="inputCenterY_range" type="range" min="${TUNING_LIMITS.inputCenterMin}" max="${TUNING_LIMITS.inputCenterMax}" step="0.01">
          <input id="inputCenterY_num" class="number" type="number" min="${TUNING_LIMITS.inputCenterMin}" max="${TUNING_LIMITS.inputCenterMax}" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top"><span>Center Offset X</span><span id="v_centerOffsetX">0.00</span></div>
        <div class="control">
          <input id="centerOffsetX_range" type="range" min="${TUNING_LIMITS.centerOffsetMin}" max="${TUNING_LIMITS.centerOffsetMax}" step="0.01">
          <input id="centerOffsetX_num" class="number" type="number" min="${TUNING_LIMITS.centerOffsetMin}" max="${TUNING_LIMITS.centerOffsetMax}" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top"><span>Center Offset Y</span><span id="v_centerOffsetY">0.00</span></div>
        <div class="control">
          <input id="centerOffsetY_range" type="range" min="${TUNING_LIMITS.centerOffsetMin}" max="${TUNING_LIMITS.centerOffsetMax}" step="0.01">
          <input id="centerOffsetY_num" class="number" type="number" min="${TUNING_LIMITS.centerOffsetMin}" max="${TUNING_LIMITS.centerOffsetMax}" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top"><span>Scale X (1-3)</span><span id="v_scaleX">1.00</span></div>
        <div class="control">
          <input id="scaleX_range" type="range" min="1" max="3" step="0.01">
          <input id="scaleX_num" class="number" type="number" min="1" max="3" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top"><span>Scale Y (1-3)</span><span id="v_scaleY">1.00</span></div>
        <div class="control">
          <input id="scaleY_range" type="range" min="1" max="3" step="0.01">
          <input id="scaleY_num" class="number" type="number" min="1" max="3" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top"><span>Emoji Size Ratio</span><span id="v_emojiSizeRatio">1.00</span></div>
        <div class="control">
          <input id="emojiSizeRatio_range" type="range" min="${TUNING_LIMITS.emojiSizeRatioMin}" max="${TUNING_LIMITS.emojiSizeRatioMax}" step="0.01">
          <input id="emojiSizeRatio_num" class="number" type="number" min="${TUNING_LIMITS.emojiSizeRatioMin}" max="${TUNING_LIMITS.emojiSizeRatioMax}" step="0.01">
        </div>
      </div>
      <div class="row">
        <div class="top">
          <span>Emoji Layer Order</span>
          <span id="v_emojiOrder">0 (Above)</span>
        </div>
        <div class="control">
          <input id="emojiOrder_range" type="range" min="${TUNING_LIMITS.emojiOrderMin}" max="${TUNING_LIMITS.emojiOrderMax}" step="1">
          <input id="emojiOrder_num" class="number" type="number" min="${TUNING_LIMITS.emojiOrderMin}" max="${TUNING_LIMITS.emojiOrderMax}" step="1">
        </div>
        <div class="actions"><span id="layerBadge" class="pill above">Above</span></div>
      </div>
      <div class="actions">
        <button id="saveBtn" class="btn-primary">Save Settings</button>
        <button id="reloadBtn">Load Emojis Now</button>
      </div>
      <div id="status"></div>
    </section>

    <section class="card">
      <h2>Emoji Monitor & Mapping</h2>
      <div class="mini-actions">
        <button id="mapSaveBtn" class="btn-primary">Save Mapping + Load Emojis</button>
      </div>
      <div class="monitor-grid">
        <div class="metric">
          <div class="metric-title">Left Hand</div>
          <div id="leftState" class="metric-main">-</div>
          <div id="leftSub" class="muted"></div>
        </div>
        <div class="metric">
          <div class="metric-title">Right Hand</div>
          <div id="rightState" class="metric-main">-</div>
          <div id="rightSub" class="muted"></div>
        </div>
      </div>
      <div id="preloadSummary" class="muted"></div>
      <table>
        <thead>
          <tr>
            <th style="width: 86px;">Gesture</th>
            <th style="width: 46px;">Image</th>
            <th style="width: 44px;">Asset</th>
            <th style="width: 34px;">VTS</th>
            <th style="width: 34px;">L</th>
            <th style="width: 34px;">R</th>
            <th>Resolved</th>
          </tr>
        </thead>
        <tbody id="monitorRows">
          <tr><td colspan="7" class="muted">Loading...</td></tr>
        </tbody>
      </table>
      <div class="row">
        <div class="top"><span>Gesture File Mapping</span><span class="muted">select file per gesture</span></div>
        <div class="muted">Use left/default-facing emoji files here. Right hand is auto-flipped at runtime.</div>
        <table>
          <thead>
            <tr>
              <th style="width: 120px;">Gesture</th>
              <th>File</th>
            </tr>
          </thead>
          <tbody id="mapRows">
            <tr><td colspan="2" class="muted">Loading mapping...</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>

  <script>
    const fields = {
      inputCenterX: { dec: 2, isScale: false },
      inputCenterY: { dec: 2, isScale: false },
      centerOffsetX: { dec: 2, isScale: false },
      centerOffsetY: { dec: 2, isScale: false },
      scaleX: { dec: 2, isScale: true },
      scaleY: { dec: 2, isScale: true },
      emojiSizeRatio: { dec: 2, isScale: false },
      emojiOrder: { dec: 0, isScale: false }
    };
    const ids = Object.keys(fields);
    let applyTimer = null;
    let monitorTimer = null;
    let lastRowsSignature = '';
    let lastMapSignature = '';
    let mapDraft = {};
    const statusEl = document.getElementById('status');
    const rowsEl = document.getElementById('monitorRows');
    const mapRowsEl = document.getElementById('mapRows');
    const preloadSummaryEl = document.getElementById('preloadSummary');
    const leftStateEl = document.getElementById('leftState');
    const rightStateEl = document.getElementById('rightState');
    const leftSubEl = document.getElementById('leftSub');
    const rightSubEl = document.getElementById('rightSub');
    const layerBadgeEl = document.getElementById('layerBadge');
    const toUi = (id, runtimeValue) => fields[id].isScale ? runtimeValue * 100 : runtimeValue;
    const toRuntime = (id, uiValue) => fields[id].isScale ? uiValue / 100 : uiValue;
    const el = (id, kind) => document.getElementById(id + '_' + kind);
    const yesNo = (v) => v ? '<span class="yes">Y</span>' : '<span class="no">N</span>';
    const esc = (s) => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

    const renderValue = (id, uiValue) => {
      if (id === 'emojiOrder') {
        const order = Math.round(Number(uiValue));
        const layer = order >= 0 ? 'Above' : 'Below';
        document.getElementById('v_' + id).textContent = order + ' (' + layer + ')';
        layerBadgeEl.textContent = layer;
        layerBadgeEl.className = 'pill ' + (order >= 0 ? 'above' : 'below');
        return;
      }
      document.getElementById('v_' + id).textContent = Number(uiValue).toFixed(fields[id].dec);
    };
    const syncControl = (id, fromKind) => {
      const from = el(id, fromKind);
      const to = el(id, fromKind === 'range' ? 'num' : 'range');
      const parsed = Number(from.value);
      if (!Number.isFinite(parsed)) return false;
      to.value = String(parsed);
      renderValue(id, parsed);
      return true;
    };
    const readValues = () => {
      const values = {};
      ids.forEach((id) => {
        let uiValue = Number(el(id, 'num').value);
        if (!Number.isFinite(uiValue)) uiValue = Number(el(id, 'range').value);
        if (id === 'emojiOrder') uiValue = Math.round(uiValue);
        values[id] = toRuntime(id, uiValue);
      });
      return values;
    };
    const setValues = (s) => {
      ids.forEach((id) => {
        const runtimeValue = Number(s[id] ?? 0);
        const uiValue = id === 'emojiOrder' ? Math.round(toUi(id, runtimeValue)) : toUi(id, runtimeValue);
        el(id, 'range').value = String(uiValue);
        el(id, 'num').value = String(uiValue);
        renderValue(id, uiValue);
      });
    };
    const setStatus = (t) => { statusEl.textContent = t; };
    async function loadSettings() {
      const res = await fetch('/api/settings', { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to load settings');
      setValues(await res.json());
      setStatus('Live');
    }
    async function post(url, msg) {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(readValues()) });
      if (!res.ok) throw new Error(await res.text());
      const body = await res.json();
      setValues(body.settings);
      setStatus(msg || body.message || 'OK');
    }
    function scheduleApply() {
      if (applyTimer) clearTimeout(applyTimer);
      applyTimer = setTimeout(async () => {
        try {
          await post('/api/settings', 'Live');
        } catch (e) {
          setStatus(String(e));
        }
      }, 60);
    }
    function renderMapEditor(m) {
      const files = Array.isArray(m?.files) ? m.files : [];
      const available = Array.isArray(m?.availableFiles) ? m.availableFiles : [];
      const signature = files.map((f) => [f.gesture, f.fileName || ''].join('|')).join('||') + '::' + available.join('|');
      if (signature === lastMapSignature) return;

      const optionsHtml = (selected) => {
        const opts = new Set(available);
        if (selected) opts.add(selected);
        const list = [...opts.values()].sort((a, b) => a.localeCompare(b));
        const disabledOpt = '<option value=""' + (selected ? '' : ' selected') + '>' + '(disabled)' + '</option>';
        const rest = list.map((name) => {
          const selectedAttr = name === selected ? ' selected' : '';
          return '<option value="' + esc(name) + '"' + selectedAttr + '>' + esc(name) + '</option>';
        }).join('');
        return disabledOpt + rest;
      };

      mapDraft = {};
      mapRowsEl.innerHTML = files.map((row) => {
        const selected = String(row.fileName ?? '');
        mapDraft[row.gesture] = selected;
        return '<tr>' +
          '<td><span class="nowrap">' + esc(row.gesture) + '</span></td>' +
          '<td><select class="number map-select" data-gesture="' + esc(row.gesture) + '">' + optionsHtml(selected) + '</select></td>' +
          '</tr>';
      }).join('');

      mapRowsEl.querySelectorAll('.map-select').forEach((node) => {
        node.addEventListener('change', (ev) => {
          const target = ev.target;
          const gesture = target.getAttribute('data-gesture');
          if (!gesture) return;
          mapDraft[gesture] = target.value || '';
        });
      });

      lastMapSignature = signature;
    }

    function renderMonitor(m) {
      const left = m?.left ?? {};
      const right = m?.right ?? {};
      leftStateEl.textContent = left.found ? ('found | active: ' + (left.activeGesture ?? '-')) : 'not found';
      rightStateEl.textContent = right.found ? ('found | active: ' + (right.activeGesture ?? '-')) : 'not found';
      const leftScore = Number(left.detectedScore ?? 0);
      const rightScore = Number(right.detectedScore ?? 0);
      leftSubEl.textContent = 'detected: ' + (left.detectedGesture ?? 'none') + ' (' + leftScore.toFixed(2) + ') | file: ' + (left.activeFileName ?? '-');
      rightSubEl.textContent = 'detected: ' + (right.detectedGesture ?? 'none') + ' (' + rightScore.toFixed(2) + ') | file: ' + (right.activeFileName ?? '-');

      const p = m?.preload ?? {};
      preloadSummaryEl.textContent =
        'preload loaded=' + Number(p.loadedInstances ?? 0) +
        ' missingInVTS=' + Number(p.missingInVts ?? 0) +
        ' basenameMatched=' + Number(p.basenameMatched ?? 0) +
        ' absLoaded=' + Number(p.absolutePathLoaded ?? 0) +
        ' assetsOnly=' + Number(p.presentInAssetsDirButMissingInVts ?? 0);

      const files = Array.isArray(m?.files) ? m.files : [];
      if (files.length === 0) {
        const emptySig = 'empty';
        if (lastRowsSignature !== emptySig) {
          rowsEl.innerHTML = '<tr><td colspan="7" class="muted">No mapped gestures.</td></tr>';
          lastRowsSignature = emptySig;
        }
        return;
      }

      const signature = files.map((f) => [f.gesture, f.fileName, !!f.inAssetsDir, !!f.inVts, !!f.preloadedLeft, !!f.preloadedRight, f.resolvedFileName || ''].join('|')).join('||');
      if (signature !== lastRowsSignature) {
        rowsEl.innerHTML = files.map((f) => {
          const file = String(f.fileName ?? '');
          const img = file
            ? '<img class="thumb" loading="lazy" src="/api/emoji-image?file=' + encodeURIComponent(file) + '" alt="">'
            : '<span class="muted">-</span>';
          const resolved = f.resolvedFileName ? esc(f.resolvedFileName) : '-';
          return '<tr>' +
            '<td><span class="nowrap">' + esc(f.gesture) + '</span></td>' +
            '<td>' + img + '</td>' +
            '<td>' + yesNo(!!f.inAssetsDir) + '</td>' +
            '<td>' + yesNo(!!f.inVts) + '</td>' +
            '<td>' + yesNo(!!f.preloadedLeft) + '</td>' +
            '<td>' + yesNo(!!f.preloadedRight) + '</td>' +
            '<td><span class="nowrap" title="' + resolved + '">' + resolved + '</span></td>' +
            '</tr>';
        }).join('');
        lastRowsSignature = signature;
      }
      renderMapEditor(m);
    }
    async function refreshMonitor() {
      const res = await fetch('/api/monitor', { cache: 'no-store' });
      if (!res.ok) throw new Error('Monitor unavailable');
      renderMonitor(await res.json());
    }
    async function saveEmojiMap() {
      const res = await fetch('/api/emoji-map', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mapping: mapDraft, persist: true, reload: true })
      });
      if (!res.ok) throw new Error(await res.text());
      const body = await res.json();
      setStatus(body.message || 'Mapping saved');
      await refreshMonitor();
    }
    async function reloadEmojis() {
      const res = await fetch('/api/reload-emojis', { method: 'POST' });
      if (!res.ok) throw new Error(await res.text());
      const body = await res.json();
      setStatus(body.message || 'Emoji load complete');
      await refreshMonitor();
    }

    ids.forEach((id) => {
      el(id, 'range').addEventListener('input', () => {
        if (syncControl(id, 'range')) scheduleApply();
      });
      el(id, 'num').addEventListener('input', () => {
        if (syncControl(id, 'num')) scheduleApply();
      });
    });
    document.getElementById('saveBtn').onclick = async () => {
      try { await post('/api/save', 'Saved'); } catch (e) { setStatus(String(e)); }
    };
    document.getElementById('reloadBtn').onclick = async () => {
      try {
        setStatus('Loading emojis...');
        await reloadEmojis();
      } catch (e) {
        setStatus(String(e));
      }
    };
    document.getElementById('mapSaveBtn').onclick = async () => {
      try {
        setStatus('Saving mapping...');
        await saveEmojiMap();
      } catch (e) {
        setStatus(String(e));
      }
    };
    loadSettings().catch((e) => setStatus(String(e)));
    refreshMonitor().catch((e) => setStatus(String(e)));
    monitorTimer = setInterval(() => {
      refreshMonitor().catch(() => {});
    }, 450);
    window.addEventListener('beforeunload', () => {
      if (monitorTimer) clearInterval(monitorTimer);
    });
  </script>
</body>
</html>`;
}

function startSettingsPanel(
  panelCfg: PanelConfig,
  getRuntimeTuning: () => RuntimeTuning,
  applyRuntimeTuning: (patch: Partial<RuntimeTuning>, persist: boolean) => RuntimeTuning,
  getMonitorState: () => RuntimeMonitor,
  updateEmojiMap: (next: Partial<Record<GestureKey, string>>, persist: boolean, reload: boolean) => Promise<ActionResult>,
  reloadEmojis: () => Promise<ActionResult>,
  emojiAssetsDir?: string
) {
  if (!panelCfg.enabled) return null;

  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url ?? '/', `http://${panelCfg.host}:${panelCfg.port}`);
    const url = parsed.pathname;
    try {
      if (req.method === 'GET' && url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(renderSettingsPanelHtml());
        return;
      }

      if (req.method === 'GET' && url === '/api/settings') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(getRuntimeTuning()));
        return;
      }

      if (req.method === 'GET' && url === '/api/monitor') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(getMonitorState()));
        return;
      }

      if (req.method === 'GET' && url === '/api/emoji-image') {
        const requestFile = parsed.searchParams.get('file') ?? '';
        if (!requestFile.trim()) {
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Missing file');
          return;
        }

        const monitor = getMonitorState();
        const requestBase = path.basename(requestFile.replace(/\\/g, '/')).toLowerCase();
        const matched = monitor.files.find((entry) => {
          const base = path.basename(entry.fileName.replace(/\\/g, '/')).toLowerCase();
          return base === requestBase;
        });
        if (!matched) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Unknown file');
          return;
        }

        let sourcePath: string | null = null;
        if (emojiAssetsDir) {
          const candidate = resolveFileWithinDir(emojiAssetsDir, matched.fileName);
          if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            sourcePath = candidate;
          }
        }

        if (!sourcePath && matched.resolvedFileName && path.isAbsolute(matched.resolvedFileName)) {
          if (fs.existsSync(matched.resolvedFileName) && fs.statSync(matched.resolvedFileName).isFile()) {
            sourcePath = matched.resolvedFileName;
          }
        }

        if (!sourcePath) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Image not found');
          return;
        }

        const buf = fs.readFileSync(sourcePath);
        res.writeHead(200, {
          'content-type': mimeTypeForImage(sourcePath),
          'cache-control': 'public, max-age=3600, immutable'
        });
        res.end(buf);
        return;
      }

      if (req.method === 'POST' && url === '/api/emoji-map') {
        const body = await readJsonBody(req);
        const mapping = (body?.mapping ?? body ?? {}) as Partial<Record<GestureKey, string>>;
        const persist = body?.persist !== false;
        const reload = body?.reload !== false;
        const syncResult = await updateEmojiMap(mapping, persist, reload);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(syncResult));
        return;
      }

      if (req.method === 'POST' && url === '/api/reload-emojis') {
        const result = await reloadEmojis();
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === 'POST' && (url === '/api/settings' || url === '/api/save')) {
        const body = await readJsonBody(req);
        const next = applyRuntimeTuning(body as Partial<RuntimeTuning>, url === '/api/save');
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          message: url === '/api/save' ? 'Applied and saved' : 'Applied',
          settings: next
        }));
        return;
      }

      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err: any) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(String(err?.message ?? err));
    }
  });

  server.listen(panelCfg.port, panelCfg.host, () => {
    console.log(`[vts-hand-emoji] settings panel: http://${panelCfg.host}:${panelCfg.port}`);
  });

  server.on('error', (err) => {
    console.warn(`[vts-hand-emoji] settings panel disabled: ${String((err as Error).message)}`);
  });

  return server;
}

async function main() {
  const cfg = loadConfig();

  const vts = new VtsClient(cfg.vts.url);
  let panelServer: http.Server | null = null;
  let shouldStop = false;
  const stop = () => {
    if (!shouldStop) {
      shouldStop = true;
      console.log('[vts-hand-emoji] stop requested, shutting down...');
    }
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  try {
    console.log(`[vts-hand-emoji] connecting: ${cfg.vts.url}`);
    await vts.connect();

    // Check API active
    const state = await vts.request<any>('APIStateRequest', undefined, 'state');
    if (!state?.data?.active) {
      throw new Error('VTube Studio API is not active. In VTS, enable "Allow Plugin API access" and check port.');
    }

    // Auth
    let token = readToken(cfg.vts.tokenFile);
    if (!token) {
      console.log('[vts-hand-emoji] requesting authentication token (VTS will show a popup)...');
      const tokResp = await vts.request<any>('AuthenticationTokenRequest', {
        pluginName: cfg.vts.pluginName,
        pluginDeveloper: cfg.vts.pluginDeveloper,
        pluginIcon: ''
      }, 'auth_token');
      token = tokResp?.data?.authenticationToken;
      if (!token) throw new Error('Failed to obtain authentication token.');
      writeToken(cfg.vts.tokenFile, token);
      console.log(`[vts-hand-emoji] token saved to ${cfg.vts.tokenFile}`);
    }

    const authResp = await vts.request<any>('AuthenticationRequest', {
      pluginName: cfg.vts.pluginName,
      pluginDeveloper: cfg.vts.pluginDeveloper,
      authenticationToken: token
    }, 'auth');

    if (!authResp?.data?.authenticated) {
      throw new Error('Authentication failed. You may need to re-allow the plugin in VTS (or delete token file).');
    }

    console.log('[vts-hand-emoji] authenticated');
    if (!cfg.vts.itemsLibraryDir) {
      const detectedItems = detectVtsItemsLibraryDir();
      if (detectedItems) {
        cfg.vts.itemsLibraryDir = detectedItems;
        console.log(`[vts-hand-emoji] detected VTS Items folder: ${detectedItems}`);
      }
    }

    const hiddenXOffset = cfg.hide.offscreenX;
    const hiddenYOffset = Math.abs(cfg.hide.offscreenY);
    const offscreenFor = (modelPose: ModelPose | null) => {
      if (modelPose) {
        return {
          x: modelPose.positionX + runtimeCenterOffsetX + hiddenXOffset,
          y: modelPose.positionY + runtimeCenterOffsetY - hiddenYOffset
        };
      }
      return {
        x: hiddenXOffset,
        y: -hiddenYOffset
      };
    };

    let curLx = hiddenXOffset;
    let curLy = -hiddenYOffset;
    let curRx = hiddenXOffset;
    let curRy = -hiddenYOffset;

    const frameMs = Math.max(5, Math.floor(1000 / Math.max(1, cfg.mapping.fps)));

    const gestureCfg: GestureConfig = { ...DEFAULT_GESTURE_CONFIG, ...(cfg.gesture ?? {}) };
    const printGestures = cfg.debug?.printGestures ?? false;
    const printEveryNFrames = Math.max(1, cfg.debug?.printEveryNFrames ?? 10);
    const emojiSwitchCfg = resolveEmojiSwitchConfig(cfg);
    const modelFollow = resolveModelFollowConfig(cfg);
    const vtsControls = resolveVtsControlsConfig(cfg);
    const panelCfg = resolvePanelConfig(cfg);
    const autoCenter = cfg.mapping.autoCenter ?? true;
    const invertX = cfg.mapping.invertX ?? false;
    const invertY = cfg.mapping.invertY ?? false;
    const deadzoneX = Math.max(0, cfg.mapping.deadzoneX ?? 0);
    const deadzoneY = Math.max(0, cfg.mapping.deadzoneY ?? 0);
    const entryAlpha = clamp(cfg.mapping.entryAlpha ?? 0.72, 0, 1);
    const entryBoostFrames = Math.max(0, Math.floor(cfg.mapping.entryBoostFrames ?? 6));

    let runtimeScaleX = cfg.mapping.scaleX;
    let runtimeScaleY = cfg.mapping.scaleY;
    let runtimeInputCenterX = Number(cfg.mapping.inputCenterX ?? 0);
    let runtimeInputCenterY = Number(cfg.mapping.inputCenterY ?? 0);
    let runtimeCenterOffsetX = modelFollow.centerOffsetX;
    let runtimeCenterOffsetY = modelFollow.centerOffsetY;
    let runtimeEmojiSizeRatio = modelFollow.emojiSizeRatio;
    let runtimeEmojiOrder = modelFollow.itemOrder;

    let leftCenterX = runtimeInputCenterX;
    let leftCenterY = runtimeInputCenterY;
    let rightCenterX = runtimeInputCenterX;
    let rightCenterY = runtimeInputCenterY;
    let leftCentered = !autoCenter || (cfg.mapping.inputCenterX !== undefined && cfg.mapping.inputCenterY !== undefined);
    let rightCentered = !autoCenter || (cfg.mapping.inputCenterX !== undefined && cfg.mapping.inputCenterY !== undefined);

    const leftGestureItems = new Map<GestureKey, string>();
    const rightGestureItems = new Map<GestureKey, string>();
    const itemIdToFileName = new Map<string, string>();
    const emojiAssetsDir = cfg.emoji?.assetsDir;
    const loadWarningEmitted = new Set<string>();
    let runtimeEmojiMap = resolveEmojiFileMap(cfg);
    const mappedEmojis = () => EMOJI_GESTURES.map((gesture) => [gesture, String(runtimeEmojiMap[gesture] ?? '').trim()] as [GestureKey, string]);

    const leftSwitchState: HandSwitchState = {
      activeGesture: 'none',
      activeItemID: '',
      pendingGesture: null,
      pendingFrames: 0,
      lastSwitchAtMs: 0,
      wasFoundLastFrame: false,
      entryFramesRemaining: 0
    };
    const rightSwitchState: HandSwitchState = {
      activeGesture: 'none',
      activeItemID: '',
      pendingGesture: null,
      pendingFrames: 0,
      lastSwitchAtMs: 0,
      wasFoundLastFrame: false,
      entryFramesRemaining: 0
    };

    const runtimeMonitor: RuntimeMonitor = {
      left: {
        found: false,
        detectedGesture: 'none',
        detectedScore: 0,
        activeGesture: 'none',
        activeFileName: '-'
      },
      right: {
        found: false,
        detectedGesture: 'none',
        detectedScore: 0,
        activeGesture: 'none',
        activeFileName: '-'
      },
      preload: {
        loadedInstances: 0,
        missingInVts: 0,
        basenameMatched: 0,
        absolutePathLoaded: 0,
        presentInAssetsDirButMissingInVts: 0
      },
      files: EMOJI_GESTURES.map((gesture) => ({
        gesture,
        fileName: String(runtimeEmojiMap[gesture] ?? ''),
        inVts: false,
        inAssetsDir: false,
        preloadedLeft: false,
        preloadedRight: false,
        resolvedFileName: null
      })),
      availableFiles: [],
      mapping: { ...runtimeEmojiMap },
      updatedAtMs: Date.now()
    };

    let lastLeftDetectedGesture: GestureKey = 'none';
    let lastRightDetectedGesture: GestureKey = 'none';
    let lastLeftDetectedScore = 0;
    let lastRightDetectedScore = 0;

    const refreshLoadedCounters = () => {
      let loadedInstances = 0;
      let absolutePathLoaded = 0;
      for (const row of runtimeMonitor.files) {
        row.preloadedLeft = leftGestureItems.has(row.gesture);
        row.preloadedRight = rightGestureItems.has(row.gesture);
        if (row.preloadedLeft) loadedInstances++;
        if (row.preloadedRight) loadedInstances++;
        if (row.resolvedFileName && path.isAbsolute(row.resolvedFileName)) {
          if (row.preloadedLeft) absolutePathLoaded++;
          if (row.preloadedRight) absolutePathLoaded++;
        }
      }
      runtimeMonitor.preload.loadedInstances = loadedInstances;
      runtimeMonitor.preload.absolutePathLoaded = absolutePathLoaded;
      runtimeMonitor.updatedAtMs = Date.now();
    };

    const removeGestureEntryByItemID = (map: Map<GestureKey, string>, itemInstanceID: string) => {
      for (const [gesture, mappedID] of [...map.entries()]) {
        if (mappedID === itemInstanceID) {
          map.delete(gesture);
        }
      }
    };

    const detachLoadedItemInstance = (itemInstanceID: string) => {
      if (!itemInstanceID) return;
      removeGestureEntryByItemID(leftGestureItems, itemInstanceID);
      removeGestureEntryByItemID(rightGestureItems, itemInstanceID);
      itemIdToFileName.delete(itemInstanceID);
      if (leftSwitchState.activeItemID === itemInstanceID) {
        leftSwitchState.activeItemID = '';
        leftSwitchState.activeGesture = 'none';
      }
      if (rightSwitchState.activeItemID === itemInstanceID) {
        rightSwitchState.activeItemID = '';
        rightSwitchState.activeGesture = 'none';
      }
    };

    const tryHideItemInstance = async (itemInstanceID: string) => {
      if (!itemInstanceID) return false;
      const off = offscreenFor(null);
      try {
        await vts.request<any>('ItemMoveRequest', {
          itemsToMove: [{
            itemInstanceID,
            timeInSeconds: 0,
            fadeMode: 'linear',
            positionX: off.x,
            positionY: off.y,
            size: modelFollow.minItemSize,
            order: Math.round(clamp(runtimeEmojiOrder, TUNING_LIMITS.emojiOrderMin, TUNING_LIMITS.emojiOrderMax)),
            setFlip: false,
            flip: false,
            userCanStop: false
          }]
        });
        return true;
      } catch {
        return false;
      }
    };

    const tryUnloadItemInstance = async (itemInstanceID: string) => {
      if (!itemInstanceID) return { ok: true, error: null as string | null };
      let lastError: string | null = null;
      const payloads = [
        {
          unloadAllInScene: false,
          unloadAllLoadedByThisPlugin: false,
          allowUnloadingItemsLoadedByUserOrOtherPlugins: false,
          instanceIDs: [itemInstanceID]
        },
        {
          unloadAllInScene: false,
          unloadAllLoadedByThisPlugin: false,
          instanceIDs: [itemInstanceID]
        },
        { unloadAllLoadedByThisPlugin: false, instanceIDs: [itemInstanceID] },
        { instanceIDs: [itemInstanceID] },
        { itemInstanceID },
        { instanceID: itemInstanceID }
      ];
      for (const data of payloads) {
        try {
          await vts.request<any>('ItemUnloadRequest', data);
          return { ok: true, error: null as string | null };
        } catch (err: any) {
          lastError = String(err?.message ?? err);
        }
      }
      return { ok: false, error: lastError };
    };

    let lastUnloadWarningAtMs = 0;
    const unloadItemInstances = async (
      itemIDs: Iterable<string>,
      opts?: { forceDetachOnFailure?: boolean }
    ) => {
      const forceDetachOnFailure = opts?.forceDetachOnFailure ?? false;
      const uniqueIDs = [...new Set([...itemIDs].filter(Boolean))];
      let unloaded = 0;
      const failed: Array<{ id: string; error: string | null }> = [];

      for (const itemID of uniqueIDs) {
        const result = await tryUnloadItemInstance(itemID);
        if (result.ok) {
          detachLoadedItemInstance(itemID);
          unloaded++;
          continue;
        }

        const hidden = await tryHideItemInstance(itemID);
        if (forceDetachOnFailure) {
          detachLoadedItemInstance(itemID);
        }
        if (!hidden && !forceDetachOnFailure) {
          failed.push({ id: itemID, error: result.error });
        }
      }

      if (failed.length > 0) {
        const now = Date.now();
        if (now - lastUnloadWarningAtMs > 1200) {
          lastUnloadWarningAtMs = now;
          const sample = failed[0];
          console.warn(`[vts-hand-emoji] unload warning: ${failed.length} item(s) could not be unloaded/hidden (sample ${sample.id}: ${sample.error ?? 'unknown'})`);
        }
      }

      if (uniqueIDs.length > 0) {
        refreshLoadedCounters();
      }
      return { unloaded, failed };
    };

    const clearTrackedItems = () => {
      leftGestureItems.clear();
      rightGestureItems.clear();
      itemIdToFileName.clear();
      leftSwitchState.activeItemID = '';
      rightSwitchState.activeItemID = '';
      leftSwitchState.activeGesture = 'none';
      rightSwitchState.activeGesture = 'none';
      refreshLoadedCounters();
    };

    const tryUnloadAllPluginItems = async () => {
      const payloads = [
        {
          unloadAllInScene: false,
          unloadAllLoadedByThisPlugin: true,
          allowUnloadingItemsLoadedByUserOrOtherPlugins: false,
          instanceIDs: []
        },
        {
          unloadAllInScene: false,
          unloadAllLoadedByThisPlugin: true
        },
        { unloadAllLoadedByThisPlugin: true }
      ];
      for (const data of payloads) {
        try {
          await vts.request<any>('ItemUnloadRequest', data);
          clearTrackedItems();
          return true;
        } catch {
          // Try next payload shape.
        }
      }
      return false;
    };

    const isSceneFullLoadError = (errorText: string | null) => {
      const msg = String(errorText ?? '').toLowerCase();
      return msg.includes('apierror 754') || msg.includes('scene is already full');
    };

    const uniqueCandidates = (candidates: Array<string | null | undefined>) => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const raw of candidates) {
        if (!raw) continue;
        const normalized = String(raw).trim().replace(/\\/g, '/');
        if (!normalized) continue;
        const lower = normalized.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(normalized);
      }
      return out;
    };

    const buildGestureLoadCandidates = (
      gesture: GestureKey,
      opts?: {
        resolvedFileName?: string | null;
        mappedFileName?: string | null;
        assetPath?: string | null;
      }
    ) => {
      if (gesture === 'none') return [] as string[];
      const mapped = opts?.mappedFileName ?? DEFAULT_EMOJI_MAP[gesture] ?? null;
      const mappedBase = mapped ? path.basename(mapped.replace(/\\/g, '/')) : '';
      const itemsLib = cfg.vts.itemsLibraryDir?.trim() ?? '';
      const itemsLibPath = itemsLib && mappedBase ? path.join(itemsLib, mappedBase) : '';
      return uniqueCandidates([
        opts?.resolvedFileName ?? null,
        mappedBase || null,
        itemsLibPath || null,
        opts?.assetPath ?? null
      ]);
    };

    const tryLoadFromCandidates = async (
      candidates: string[],
      offscreenX: number,
      offscreenY: number
    ) => {
      let lastError: string | null = null;
      let sceneFull = false;
      for (const candidate of candidates) {
        try {
          const loaded = await tryLoadItemInstance(vts, candidate, offscreenX, offscreenY, modelFollow.baseItemSize, runtimeEmojiOrder);
          if (loaded) {
            return { id: loaded, usedCandidate: candidate, error: null as string | null, sceneFull: false };
          }
        } catch (err: any) {
          lastError = String(err?.message ?? err);
          if (isSceneFullLoadError(lastError)) {
            sceneFull = true;
          }
        }
      }
      return { id: null as string | null, usedCandidate: null as string | null, error: lastError, sceneFull };
    };

    const refreshEmojiMonitor = async (preloadMissing: boolean) => {
      const itemFilesResp = await vts.request<any>('ItemListRequest', {
        includeAvailableSpots: false,
        includeItemInstancesInScene: false,
        includeAvailableItemFiles: true
      }, 'available_item_files');

      const availableByLower = new Map<string, string>();
      const availableByBaseLower = new Map<string, string>();
      const availableBaseNames = new Set<string>();
      const files = itemFilesResp?.data?.availableItemFiles ?? [];
      for (const file of files) {
        let availableName = '';
        if (typeof file === 'string') {
          availableName = file;
        } else if (file?.fileName) {
          availableName = String(file.fileName);
        }
        if (!availableName) continue;
        const normalized = availableName.replace(/\\/g, '/');
        const lower = normalized.toLowerCase();
        if (!availableByLower.has(lower)) {
          availableByLower.set(lower, availableName);
        }
        const baseLower = path.basename(normalized).toLowerCase();
        const baseName = path.basename(normalized);
        if (baseName) {
          availableBaseNames.add(baseName);
        }
        if (!availableByBaseLower.has(baseLower)) {
          availableByBaseLower.set(baseLower, availableName);
        }
      }

      if (emojiAssetsDir && fs.existsSync(emojiAssetsDir) && fs.statSync(emojiAssetsDir).isDirectory()) {
        for (const name of fs.readdirSync(emojiAssetsDir)) {
          const lower = name.toLowerCase();
          if (!lower.endsWith('.png') && !lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.webp')) continue;
          availableBaseNames.add(name);
        }
      }

      const nextFiles: GestureFileMonitorEntry[] = [];
      let missingInVts = 0;
      let basenameMatched = 0;
      let presentInAssetsDirButMissingInVts = 0;
      const loadOffscreen = offscreenFor(null);
      const mappedEntries = mappedEmojis();

      for (const [gestureKey, fileName] of mappedEntries) {
        if (!fileName) {
          nextFiles.push({
            gesture: gestureKey,
            fileName: '',
            inVts: false,
            inAssetsDir: false,
            preloadedLeft: false,
            preloadedRight: false,
            resolvedFileName: null
          });
          leftGestureItems.delete(gestureKey);
          rightGestureItems.delete(gestureKey);
          continue;
        }

        const normalized = fileName.replace(/\\/g, '/');
        const lower = normalized.toLowerCase();
        const baseLower = path.basename(normalized).toLowerCase();
        const exact = availableByLower.get(lower) ?? null;
        const byBase = exact ? null : availableByBaseLower.get(baseLower) ?? null;
        const inVts = Boolean(exact || byBase);
        let resolvedFileName = exact ?? byBase ?? null;

        if (!exact && byBase) {
          basenameMatched++;
        }

        let inAssetsDir = false;
        let assetPath: string | null = null;
        if (emojiAssetsDir) {
          const candidate = resolveFileWithinDir(emojiAssetsDir, fileName);
          if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            inAssetsDir = true;
            assetPath = candidate;
          }
        }

        if (!resolvedFileName) {
          missingInVts++;
          if (assetPath) {
            presentInAssetsDirButMissingInVts++;
            resolvedFileName = assetPath.replace(/\\/g, '/');
          }
        }

        if (preloadMissing) {
          const leftLoadCandidates = buildGestureLoadCandidates(gestureKey, {
            resolvedFileName,
            mappedFileName: fileName,
            assetPath
          });
          const rightLoadCandidates = buildGestureLoadCandidates(gestureKey, {
            resolvedFileName,
            mappedFileName: fileName,
            assetPath
          });

          if (!leftGestureItems.has(gestureKey)) {
            const loaded = await tryLoadFromCandidates(leftLoadCandidates, loadOffscreen.x, loadOffscreen.y);
            if (loaded.id) {
              leftGestureItems.set(gestureKey, loaded.id);
              itemIdToFileName.set(loaded.id, fileName);
              if (loaded.usedCandidate) {
                resolvedFileName = loaded.usedCandidate;
              }
            }
          }
          if (!rightGestureItems.has(gestureKey)) {
            const loaded = await tryLoadFromCandidates(rightLoadCandidates, loadOffscreen.x, loadOffscreen.y);
            if (loaded.id) {
              rightGestureItems.set(gestureKey, loaded.id);
              itemIdToFileName.set(loaded.id, fileName);
              if (loaded.usedCandidate) {
                resolvedFileName = loaded.usedCandidate;
              }
            }
          }
        }

        nextFiles.push({
          gesture: gestureKey,
          fileName,
          inVts,
          inAssetsDir,
          preloadedLeft: leftGestureItems.has(gestureKey),
          preloadedRight: rightGestureItems.has(gestureKey),
          resolvedFileName
        });
      }

      let loadedInstances = 0;
      let absolutePathLoaded = 0;
      for (const row of nextFiles) {
        if (row.preloadedLeft) loadedInstances++;
        if (row.preloadedRight) loadedInstances++;
        if (row.resolvedFileName && path.isAbsolute(row.resolvedFileName)) {
          if (row.preloadedLeft) absolutePathLoaded++;
          if (row.preloadedRight) absolutePathLoaded++;
        }
      }

      runtimeMonitor.files = nextFiles;
      runtimeMonitor.availableFiles = [...availableBaseNames].sort((a, b) => a.localeCompare(b));
      runtimeMonitor.mapping = { ...runtimeEmojiMap };
      runtimeMonitor.preload = {
        loadedInstances,
        missingInVts,
        basenameMatched,
        absolutePathLoaded,
        presentInAssetsDirButMissingInVts
      };
      runtimeMonitor.updatedAtMs = Date.now();
    };

    const ensureGestureItemLoadedForSide = async (
      side: Side,
      gesture: GestureKey,
      offscreenX: number,
      offscreenY: number
    ) => {
      if (gesture === 'none') return;
      const sideItems = side === 'left' ? leftGestureItems : rightGestureItems;
      if (sideItems.has(gesture)) return;

      let monitorRow = runtimeMonitor.files.find((f) => f.gesture === gesture) ?? null;
      if (!monitorRow || !monitorRow.resolvedFileName) {
        try {
          await refreshEmojiMonitor(false);
          monitorRow = runtimeMonitor.files.find((f) => f.gesture === gesture) ?? null;
        } catch {
          // Keep going with fallback candidates below.
        }
      }

      const fileName = monitorRow?.fileName ?? DEFAULT_EMOJI_MAP[gesture] ?? `${gesture}.png`;
      let assetPath: string | null = null;
      if (emojiAssetsDir) {
        const candidate = resolveFileWithinDir(emojiAssetsDir, fileName);
        if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          assetPath = candidate;
        }
      }

      const loadCandidates = buildGestureLoadCandidates(gesture, {
        resolvedFileName: monitorRow?.resolvedFileName ?? null,
        mappedFileName: fileName,
        assetPath
      });
      if (loadCandidates.length === 0) {
        return;
      }

      const sideState = side === 'left' ? leftSwitchState : rightSwitchState;
      const tryLoadWithRecovery = async (candidates: string[]) => {
        let loaded = await tryLoadFromCandidates(candidates, offscreenX, offscreenY);
        if (!loaded.id && loaded.sceneFull) {
          const unloadSet = new Set<string>();
          for (const id of sideItems.values()) {
            unloadSet.add(id);
          }
          if (sideState.activeItemID) {
            unloadSet.add(sideState.activeItemID);
          }
          if (unloadSet.size > 0) {
            const unloadResult = await unloadItemInstances(unloadSet);
            if (unloadResult.unloaded > 0) {
              loaded = await tryLoadFromCandidates(candidates, offscreenX, offscreenY);
            }
          }
          if (!loaded.id && loaded.sceneFull) {
            const unloadedAll = await tryUnloadAllPluginItems();
            if (unloadedAll) {
              loaded = await tryLoadFromCandidates(candidates, offscreenX, offscreenY);
            }
          }
        }
        return loaded;
      };

      const loaded = await tryLoadWithRecovery(loadCandidates);
      const attemptedCandidates = [...loadCandidates];

      if (!loaded.id) {
        const warnKey = `${side}:${gesture}`;
        if (!loadWarningEmitted.has(warnKey)) {
          loadWarningEmitted.add(warnKey);
          const reason = loaded.error ? ` reason=${loaded.error}` : '';
          console.warn(`[vts-hand-emoji] could not load ${side} gesture "${gesture}" from candidates: ${attemptedCandidates.join(', ')}${reason}`);
        }
        return;
      }

      loadWarningEmitted.delete(`${side}:${gesture}`);
      sideItems.set(gesture, loaded.id);
      itemIdToFileName.set(loaded.id, fileName);

      if (monitorRow) {
        if (side === 'left') {
          monitorRow.preloadedLeft = true;
        } else {
          monitorRow.preloadedRight = true;
        }
        if (loaded.usedCandidate) {
          monitorRow.resolvedFileName = loaded.usedCandidate;
        }
      }
      refreshLoadedCounters();
    };
    const getRuntimeTuning = (): RuntimeTuning => ({
      inputCenterX: runtimeInputCenterX,
      inputCenterY: runtimeInputCenterY,
      centerOffsetX: runtimeCenterOffsetX,
      centerOffsetY: runtimeCenterOffsetY,
      scaleX: runtimeScaleX,
      scaleY: runtimeScaleY,
      emojiSizeRatio: runtimeEmojiSizeRatio,
      emojiOrder: runtimeEmojiOrder
    });

    const applyRuntimeTuning = (patch: Partial<RuntimeTuning>, persist: boolean): RuntimeTuning => {
      const inputCenterX = Number(patch.inputCenterX);
      const inputCenterY = Number(patch.inputCenterY);
      const centerOffsetX = Number(patch.centerOffsetX);
      const centerOffsetY = Number(patch.centerOffsetY);
      const scaleX = Number(patch.scaleX);
      const scaleY = Number(patch.scaleY);
      const emojiSizeRatio = Number(patch.emojiSizeRatio);
      const emojiOrder = Number(patch.emojiOrder);

      if (Number.isFinite(inputCenterX)) runtimeInputCenterX = clamp(inputCenterX, TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax);
      if (Number.isFinite(inputCenterY)) runtimeInputCenterY = clamp(inputCenterY, TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax);
      if (Number.isFinite(centerOffsetX)) runtimeCenterOffsetX = clamp(centerOffsetX, TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax);
      if (Number.isFinite(centerOffsetY)) runtimeCenterOffsetY = clamp(centerOffsetY, TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax);
      if (Number.isFinite(scaleX)) runtimeScaleX = clamp(scaleX, TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax);
      if (Number.isFinite(scaleY)) runtimeScaleY = clamp(scaleY, TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax);
      if (Number.isFinite(emojiSizeRatio)) runtimeEmojiSizeRatio = clamp(emojiSizeRatio, TUNING_LIMITS.emojiSizeRatioMin, TUNING_LIMITS.emojiSizeRatioMax);
      if (Number.isFinite(emojiOrder)) runtimeEmojiOrder = Math.round(clamp(emojiOrder, TUNING_LIMITS.emojiOrderMin, TUNING_LIMITS.emojiOrderMax));

      leftCenterX = runtimeInputCenterX;
      leftCenterY = runtimeInputCenterY;
      rightCenterX = runtimeInputCenterX;
      rightCenterY = runtimeInputCenterY;
      leftCentered = true;
      rightCentered = true;

      if (persist) {
        cfg.mapping.inputCenterX = runtimeInputCenterX;
        cfg.mapping.inputCenterY = runtimeInputCenterY;
        cfg.mapping.scaleX = runtimeScaleX;
        cfg.mapping.scaleY = runtimeScaleY;
        cfg.modelFollow = {
          ...(cfg.modelFollow ?? {}),
          centerOffsetX: runtimeCenterOffsetX,
          centerOffsetY: runtimeCenterOffsetY,
          emojiSizeRatio: runtimeEmojiSizeRatio,
          itemOrder: runtimeEmojiOrder
        };
        saveConfig(cfg);
      }

      return getRuntimeTuning();
    };

    let baseModelSize = 0;
    if (modelFollow.enabled) {
      const modelResp = await vts.request<any>('CurrentModelRequest', undefined, 'current_model_init');
      const pose = parseModelPose(modelResp);
      if (pose) {
        baseModelSize = pose.size;
        console.log(`[vts-hand-emoji] model follow: enabled (base model size=${baseModelSize.toFixed(2)})`);
      } else {
        modelFollow.enabled = false;
        console.warn('[vts-hand-emoji] model follow disabled: could not read current model position/size.');
      }
    } else {
      console.log('[vts-hand-emoji] model follow: disabled');
    }

    if (vtsControls.enabled) {
      if (vtsControls.createIfMissing) {
        await Promise.all([
          ensureCustomParameter(vts, vtsControls.params.inputCenterX, 'Hand input center X for vts-hand-emoji', TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax, runtimeInputCenterX),
          ensureCustomParameter(vts, vtsControls.params.inputCenterY, 'Hand input center Y for vts-hand-emoji', TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax, runtimeInputCenterY),
          ensureCustomParameter(vts, vtsControls.params.centerOffsetX, 'Model center offset X for vts-hand-emoji', TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax, runtimeCenterOffsetX),
          ensureCustomParameter(vts, vtsControls.params.centerOffsetY, 'Model center offset Y for vts-hand-emoji', TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax, runtimeCenterOffsetY),
          ensureCustomParameter(vts, vtsControls.params.scaleX, 'Hand mapping scale X for vts-hand-emoji', TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax, runtimeScaleX),
          ensureCustomParameter(vts, vtsControls.params.scaleY, 'Hand mapping scale Y for vts-hand-emoji', TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax, runtimeScaleY)
        ]);
      }

      const [inputCenterX, inputCenterY, centerOffsetX, centerOffsetY, scaleX, scaleY] = await Promise.all([
        readNumberParam(vts, vtsControls.params.inputCenterX, runtimeInputCenterX),
        readNumberParam(vts, vtsControls.params.inputCenterY, runtimeInputCenterY),
        readNumberParam(vts, vtsControls.params.centerOffsetX, runtimeCenterOffsetX),
        readNumberParam(vts, vtsControls.params.centerOffsetY, runtimeCenterOffsetY),
        readNumberParam(vts, vtsControls.params.scaleX, runtimeScaleX),
        readNumberParam(vts, vtsControls.params.scaleY, runtimeScaleY)
      ]);

      runtimeInputCenterX = clamp(inputCenterX, TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax);
      runtimeInputCenterY = clamp(inputCenterY, TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax);
      runtimeCenterOffsetX = clamp(centerOffsetX, TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax);
      runtimeCenterOffsetY = clamp(centerOffsetY, TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax);
      runtimeScaleX = clamp(scaleX, TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax);
      runtimeScaleY = clamp(scaleY, TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax);

      if (!autoCenter) {
        leftCenterX = runtimeInputCenterX;
        leftCenterY = runtimeInputCenterY;
        rightCenterX = runtimeInputCenterX;
        rightCenterY = runtimeInputCenterY;
      }

      console.log(`[vts-hand-emoji] VTS controls: enabled (poll every ${vtsControls.pollEveryNFrames} frames)`);
    }

    const updateEmojiMap = async (
      next: Partial<Record<GestureKey, string>>,
      persist: boolean,
      reload: boolean
    ): Promise<ActionResult> => {
      const normalized: Partial<Record<GestureKey, string>> = {};
      for (const gesture of EMOJI_GESTURES) {
        const candidate = String(next[gesture] ?? runtimeEmojiMap[gesture] ?? '').trim();
        normalized[gesture] = candidate;
      }
      runtimeEmojiMap = normalized;
      runtimeMonitor.mapping = { ...runtimeEmojiMap };
      loadWarningEmitted.clear();

      const idsToHide = new Set<string>();
      for (const id of leftGestureItems.values()) idsToHide.add(id);
      for (const id of rightGestureItems.values()) idsToHide.add(id);
      if (leftSwitchState.activeItemID) idsToHide.add(leftSwitchState.activeItemID);
      if (rightSwitchState.activeItemID) idsToHide.add(rightSwitchState.activeItemID);

      if (idsToHide.size > 0) {
        await unloadItemInstances(idsToHide, { forceDetachOnFailure: true });
      }

      leftGestureItems.clear();
      rightGestureItems.clear();
      leftSwitchState.activeGesture = 'none';
      rightSwitchState.activeGesture = 'none';
      leftSwitchState.activeItemID = '';
      rightSwitchState.activeItemID = '';
      itemIdToFileName.clear();

      if (persist) {
        cfg.emoji = {
          ...(cfg.emoji ?? {}),
          map: { ...runtimeEmojiMap }
        };
        saveConfig(cfg);
      }

      try {
        await refreshEmojiMonitor(false);
      } catch (err: any) {
        return {
          ok: false,
          message: `Mapping saved but reload failed: ${String(err?.message ?? err)}`
        };
      }

      return {
        ok: true,
        message: reload ? 'Mapping saved and runtime map refreshed.' : 'Mapping saved.'
      };
    };

    const reloadEmojis = async (): Promise<ActionResult> => {
      try {
        await refreshEmojiMonitor(false);
        const loaded = runtimeMonitor.preload.loadedInstances;
        return {
          ok: true,
          message: `Emoji map refreshed: ${loaded} instances currently loaded.`
        };
      } catch (err: any) {
        return {
          ok: false,
          message: `Emoji load failed: ${String(err?.message ?? err)}`
        };
      }
    };

    panelServer = startSettingsPanel(
      panelCfg,
      getRuntimeTuning,
      applyRuntimeTuning,
      () => runtimeMonitor,
      updateEmojiMap,
      reloadEmojis,
      emojiAssetsDir
    );

    try {
      const cleared = await tryUnloadAllPluginItems();
      if (cleared) {
        console.log('[vts-hand-emoji] cleared items previously loaded by this plugin.');
      }
    } catch {
      // Keep running if global cleanup is not supported by current VTS API version.
    }

    const shouldPreloadMapped = false;
    try {
      await refreshEmojiMonitor(shouldPreloadMapped);
      const preload = runtimeMonitor.preload;
      console.log(`[vts-hand-emoji] emoji monitor: loaded ${preload.loadedInstances} instances, missing-in-vts ${preload.missingInVts}, basename-matched ${preload.basenameMatched}, absolute-path-loaded ${preload.absolutePathLoaded}`);
      if (preload.presentInAssetsDirButMissingInVts > 0) {
        console.warn(`[vts-hand-emoji] ${preload.presentInAssetsDirButMissingInVts} emoji files exist in emoji.assetsDir but are not visible in VTS Items. Use "Load Emojis Now" after mapping/copying files.`);
      }
    } catch (err: any) {
      console.warn(`[vts-hand-emoji] emoji monitor init failed: ${String(err?.message ?? err)}`);
    }

    if (leftCentered) {
      console.log(`[vts-hand-emoji] input center: manual x=${leftCenterX.toFixed(3)} y=${leftCenterY.toFixed(3)}`);
    } else {
      console.log('[vts-hand-emoji] input center: auto (first detected hand frame per side)');
    }

    console.log(`[vts-hand-emoji] running @ ~${cfg.mapping.fps} fps (interval ${frameMs}ms)`);

    let frame = 0;
    let lastMoveErrorAtMs = 0;

    while (!shouldStop) {
      const frameStartMs = Date.now();
      frame++;

      if (vtsControls.enabled && frame % vtsControls.pollEveryNFrames === 0) {
        const [inputCenterX, inputCenterY, centerOffsetX, centerOffsetY, scaleX, scaleY] = await Promise.all([
          readNumberParam(vts, vtsControls.params.inputCenterX, runtimeInputCenterX),
          readNumberParam(vts, vtsControls.params.inputCenterY, runtimeInputCenterY),
          readNumberParam(vts, vtsControls.params.centerOffsetX, runtimeCenterOffsetX),
          readNumberParam(vts, vtsControls.params.centerOffsetY, runtimeCenterOffsetY),
          readNumberParam(vts, vtsControls.params.scaleX, runtimeScaleX),
          readNumberParam(vts, vtsControls.params.scaleY, runtimeScaleY)
        ]);

        runtimeInputCenterX = clamp(inputCenterX, TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax);
        runtimeInputCenterY = clamp(inputCenterY, TUNING_LIMITS.inputCenterMin, TUNING_LIMITS.inputCenterMax);
        runtimeCenterOffsetX = clamp(centerOffsetX, TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax);
        runtimeCenterOffsetY = clamp(centerOffsetY, TUNING_LIMITS.centerOffsetMin, TUNING_LIMITS.centerOffsetMax);
        runtimeScaleX = clamp(scaleX, TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax);
        runtimeScaleY = clamp(scaleY, TUNING_LIMITS.scaleMin, TUNING_LIMITS.scaleMax);

        if (!autoCenter) {
          leftCenterX = runtimeInputCenterX;
          leftCenterY = runtimeInputCenterY;
          rightCenterX = runtimeInputCenterX;
          rightCenterY = runtimeInputCenterY;
        }
      }

      const [modelResp, lf, lx, ly, rf, rx, ry] = await Promise.all([
        modelFollow.enabled ? vts.request<any>('CurrentModelRequest') : Promise.resolve(null),
        vts.request<any>('ParameterValueRequest', { name: PARAMS.leftFound }),
        vts.request<any>('ParameterValueRequest', { name: PARAMS.leftX }),
        vts.request<any>('ParameterValueRequest', { name: PARAMS.leftY }),
        vts.request<any>('ParameterValueRequest', { name: PARAMS.rightFound }),
        vts.request<any>('ParameterValueRequest', { name: PARAMS.rightX }),
        vts.request<any>('ParameterValueRequest', { name: PARAMS.rightY })
      ]);
      const modelPose = modelFollow.enabled ? parseModelPose(modelResp) : null;
      const offscreen = offscreenFor(modelPose);

      const leftFound = (lf?.data?.value ?? 0) >= 0.5;
      const rightFound = (rf?.data?.value ?? 0) >= 0.5;
      const modelFollowRuntime = runtimeCenterOffsetX === modelFollow.centerOffsetX && runtimeCenterOffsetY === modelFollow.centerOffsetY
        ? modelFollow
        : { ...modelFollow, centerOffsetX: runtimeCenterOffsetX, centerOffsetY: runtimeCenterOffsetY };

      let targetLx = offscreen.x;
      let targetLy = offscreen.y;
      if (leftFound) {
        const hxRaw = Number(lx?.data?.value ?? 0);
        const hy = Number(ly?.data?.value ?? 0);
        const hx = normalizeHandXToModelAxis(hxRaw, 'left');
        if (autoCenter && !leftCentered) {
          leftCenterX = hx;
          leftCenterY = hy;
          leftCentered = true;
          console.log(`[vts-hand-emoji] auto-centered LEFT at x=${hx.toFixed(3)} y=${hy.toFixed(3)}`);
        }

        const nx = normalizeHandAxis(hx, leftCenterX, deadzoneX, invertX);
        const ny = normalizeHandAxis(hy, leftCenterY, deadzoneY, invertY);
        const localX = clamp(nx * runtimeScaleX + cfg.mapping.offsetX, cfg.mapping.minX, cfg.mapping.maxX);
        const localY = clamp(ny * runtimeScaleY + cfg.mapping.offsetY, cfg.mapping.minY, cfg.mapping.maxY);
        if (modelPose) {
          const transformed = applyModelTransform(localX, localY, modelPose, modelFollowRuntime, baseModelSize);
          targetLx = transformed.x;
          targetLy = transformed.y;
        } else {
          targetLx = localX;
          targetLy = localY;
        }
      }

      let targetRx = offscreen.x;
      let targetRy = offscreen.y;
      if (rightFound) {
        const hxRaw = Number(rx?.data?.value ?? 0);
        const hy = Number(ry?.data?.value ?? 0);
        const hx = normalizeHandXToModelAxis(hxRaw, 'right');
        if (autoCenter && !rightCentered) {
          rightCenterX = hx;
          rightCenterY = hy;
          rightCentered = true;
          console.log(`[vts-hand-emoji] auto-centered RIGHT at x=${hx.toFixed(3)} y=${hy.toFixed(3)}`);
        }

        const nx = normalizeHandAxis(hx, rightCenterX, deadzoneX, invertX);
        const ny = normalizeHandAxis(hy, rightCenterY, deadzoneY, invertY);
        const localX = clamp(nx * runtimeScaleX + cfg.mapping.offsetX, cfg.mapping.minX, cfg.mapping.maxX);
        const localY = clamp(ny * runtimeScaleY + cfg.mapping.offsetY, cfg.mapping.minY, cfg.mapping.maxY);
        if (modelPose) {
          const transformed = applyModelTransform(localX, localY, modelPose, modelFollowRuntime, baseModelSize);
          targetRx = transformed.x;
          targetRy = transformed.y;
        } else {
          targetRx = localX;
          targetRy = localY;
        }
      }

      if (leftFound && !leftSwitchState.wasFoundLastFrame) {
        curLx = targetLx;
        curLy = offscreen.y;
        leftSwitchState.entryFramesRemaining = entryBoostFrames;
      }
      if (rightFound && !rightSwitchState.wasFoundLastFrame) {
        curRx = targetRx;
        curRy = offscreen.y;
        rightSwitchState.entryFramesRemaining = entryBoostFrames;
      }

      const a = clamp(cfg.mapping.smoothAlpha, 0, 1);
      const leftAlpha = leftSwitchState.entryFramesRemaining > 0 ? Math.max(a, entryAlpha) : a;
      const rightAlpha = rightSwitchState.entryFramesRemaining > 0 ? Math.max(a, entryAlpha) : a;
      curLx = lerp(curLx, targetLx, leftAlpha);
      curLy = lerp(curLy, targetLy, leftAlpha);
      curRx = lerp(curRx, targetRx, rightAlpha);
      curRy = lerp(curRy, targetRy, rightAlpha);

      if (leftSwitchState.entryFramesRemaining > 0) leftSwitchState.entryFramesRemaining--;
      if (rightSwitchState.entryFramesRemaining > 0) rightSwitchState.entryFramesRemaining--;
      leftSwitchState.wasFoundLastFrame = leftFound;
      rightSwitchState.wasFoundLastFrame = rightFound;

      const modelScale = modelFollow.scaleItemsWithModel
        ? (modelPose ? getModelScaleFactor(modelPose.size, baseModelSize, modelFollow) : 1)
        : 1;
      const itemSize = clamp(
        modelFollow.baseItemSize * modelScale * runtimeEmojiSizeRatio,
        modelFollow.minItemSize,
        modelFollow.maxItemSize
      );

      const shouldPrintGesture = printGestures && frame % printEveryNFrames === 0;
      const shouldEvalGesture = emojiSwitchCfg.enabled && frame % emojiSwitchCfg.evalEveryNFrames === 0;

      let leftResult: GestureResult | null = null;
      let rightResult: GestureResult | null = null;
      if ((leftFound || rightFound) && (shouldPrintGesture || shouldEvalGesture)) {
        [leftResult, rightResult] = await Promise.all([
          leftFound ? (async () => {
            const [laZ, lThumb, lIndex, lMid, lRing, lPinky] = await Promise.all([
              vts.request<any>('ParameterValueRequest', { name: 'HandLeftAngleZ' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandLeftFinger_1_Thumb' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandLeftFinger_2_Index' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandLeftFinger_3_Middle' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandLeftFinger_4_Ring' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandLeftFinger_5_Pinky' })
            ]);
            return classifyGesture(
              {
                thumb: Number(lThumb?.data?.value ?? 0),
                index: Number(lIndex?.data?.value ?? 0),
                middle: Number(lMid?.data?.value ?? 0),
                ring: Number(lRing?.data?.value ?? 0),
                pinky: Number(lPinky?.data?.value ?? 0)
              },
              { angleZ: normalizeHandAngleZ(Number(laZ?.data?.value ?? 0), 'left') },
              gestureCfg
            );
          })() : Promise.resolve(null),
          rightFound ? (async () => {
            const [raZ, rThumb, rIndex, rMid, rRing, rPinky] = await Promise.all([
              vts.request<any>('ParameterValueRequest', { name: 'HandRightAngleZ' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandRightFinger_1_Thumb' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandRightFinger_2_Index' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandRightFinger_3_Middle' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandRightFinger_4_Ring' }),
              vts.request<any>('ParameterValueRequest', { name: 'HandRightFinger_5_Pinky' })
            ]);
            return classifyGesture(
              {
                thumb: Number(rThumb?.data?.value ?? 0),
                index: Number(rIndex?.data?.value ?? 0),
                middle: Number(rMid?.data?.value ?? 0),
                ring: Number(rRing?.data?.value ?? 0),
                pinky: Number(rPinky?.data?.value ?? 0)
              },
              { angleZ: normalizeHandAngleZ(Number(raZ?.data?.value ?? 0), 'right') },
              gestureCfg
            );
          })() : Promise.resolve(null)
        ]);
      }

      if (shouldPrintGesture) {
        if (leftFound && leftResult) {
          const emoji = DEFAULT_EMOJI_MAP[leftResult.key];
          console.log(`[L] ${leftResult.key} score=${leftResult.score.toFixed(2)} fingers=${leftResult.states.thumb}${leftResult.states.index}${leftResult.states.middle}${leftResult.states.ring}${leftResult.states.pinky} emoji=${emoji ?? '-'}`);
        } else {
          console.log('[L] not found');
        }
        if (rightFound && rightResult) {
          const emoji = DEFAULT_EMOJI_MAP[rightResult.key];
          console.log(`[R] ${rightResult.key} score=${rightResult.score.toFixed(2)} fingers=${rightResult.states.thumb}${rightResult.states.index}${rightResult.states.middle}${rightResult.states.ring}${rightResult.states.pinky} emoji=${emoji ?? '-'}`);
        } else {
          console.log('[R] not found');
        }
      }

      const itemsToUnload = new Set<string>();
      if (shouldEvalGesture) {
        const nowMs = Date.now();
        const leftCandidate: GestureKey = leftFound && leftResult
          ? (leftResult.score >= emojiSwitchCfg.minScore ? leftResult.key : (leftSwitchState.activeGesture !== 'none' ? leftSwitchState.activeGesture : 'open_palm'))
          : 'none';
        const rightCandidate: GestureKey = rightFound && rightResult
          ? (rightResult.score >= emojiSwitchCfg.minScore ? rightResult.key : (rightSwitchState.activeGesture !== 'none' ? rightSwitchState.activeGesture : 'open_palm'))
          : 'none';
        lastLeftDetectedGesture = leftFound && leftResult ? leftResult.key : 'none';
        lastRightDetectedGesture = rightFound && rightResult ? rightResult.key : 'none';
        lastLeftDetectedScore = leftFound && leftResult ? leftResult.score : 0;
        lastRightDetectedScore = rightFound && rightResult ? rightResult.score : 0;

        await Promise.all([
          ensureGestureItemLoadedForSide('left', leftCandidate, offscreen.x, offscreen.y),
          ensureGestureItemLoadedForSide('right', rightCandidate, offscreen.x, offscreen.y)
        ]);

        updateSwitchState(leftSwitchState, leftCandidate, nowMs, emojiSwitchCfg, leftGestureItems, itemsToUnload);
        updateSwitchState(rightSwitchState, rightCandidate, nowMs, emojiSwitchCfg, rightGestureItems, itemsToUnload);
      }

      runtimeMonitor.left.found = leftFound;
      runtimeMonitor.right.found = rightFound;
      runtimeMonitor.left.detectedGesture = leftFound ? lastLeftDetectedGesture : 'none';
      runtimeMonitor.right.detectedGesture = rightFound ? lastRightDetectedGesture : 'none';
      runtimeMonitor.left.detectedScore = leftFound ? lastLeftDetectedScore : 0;
      runtimeMonitor.right.detectedScore = rightFound ? lastRightDetectedScore : 0;
      runtimeMonitor.left.activeGesture = leftSwitchState.activeGesture;
      runtimeMonitor.right.activeGesture = rightSwitchState.activeGesture;
      runtimeMonitor.left.activeFileName = leftSwitchState.activeItemID ? (itemIdToFileName.get(leftSwitchState.activeItemID) ?? '-') : '-';
      runtimeMonitor.right.activeFileName = rightSwitchState.activeItemID ? (itemIdToFileName.get(rightSwitchState.activeItemID) ?? '-') : '-';
      runtimeMonitor.updatedAtMs = Date.now();

      // Keep exactly the active left/right emoji items loaded (max two total).
      const keepLoadedIDs = new Set<string>();
      if (leftSwitchState.activeItemID) keepLoadedIDs.add(leftSwitchState.activeItemID);
      if (rightSwitchState.activeItemID) keepLoadedIDs.add(rightSwitchState.activeItemID);
      for (const id of leftGestureItems.values()) {
        if (id && !keepLoadedIDs.has(id)) itemsToUnload.add(id);
      }
      for (const id of rightGestureItems.values()) {
        if (id && !keepLoadedIDs.has(id)) itemsToUnload.add(id);
      }
      for (const id of [...itemsToUnload]) {
        if (keepLoadedIDs.has(id)) {
          itemsToUnload.delete(id);
        }
      }
      if (itemsToUnload.size > 0) {
        await unloadItemInstances(itemsToUnload);
      }

      const moveById = new Map<string, any>();
      const activeLeftOrder = Math.round(clamp(runtimeEmojiOrder, TUNING_LIMITS.emojiOrderMin, TUNING_LIMITS.emojiOrderMax));
      const activeRightOrder = Math.round(clamp(
        runtimeEmojiOrder === TUNING_LIMITS.emojiOrderMin ? runtimeEmojiOrder + 1 : runtimeEmojiOrder - 1,
        TUNING_LIMITS.emojiOrderMin,
        TUNING_LIMITS.emojiOrderMax
      ));

      const pushMove = (itemInstanceID: string, x: number, y: number, size: number, order: number, flip: boolean) => {
        if (!itemInstanceID) return;
        moveById.set(itemInstanceID, {
          itemInstanceID,
          timeInSeconds: 0,
          fadeMode: 'linear',
          positionX: x,
          positionY: y,
          size,
          order,
          setFlip: true,
          flip,
          userCanStop: false
        });
      };

      pushMove(leftSwitchState.activeItemID, curLx, curLy, itemSize, activeLeftOrder, false);
      pushMove(rightSwitchState.activeItemID, curRx, curRy, itemSize, activeRightOrder, true);

      if (moveById.size > 0) {
        try {
          await vts.request<any>('ItemMoveRequest', { itemsToMove: [...moveById.values()] });
        } catch (err: any) {
          const now = Date.now();
          if (now - lastMoveErrorAtMs > 1200) {
            lastMoveErrorAtMs = now;
            console.warn(`[vts-hand-emoji] move warning: ${String(err?.message ?? err)}`);
          }
        }
      }

      const elapsedMs = Date.now() - frameStartMs;
      const sleepMs = Math.max(0, frameMs - elapsedMs);
      if (sleepMs > 0) {
        await new Promise((r) => setTimeout(r, sleepMs));
      }
    }

    console.log('[vts-hand-emoji] stopped');
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (panelServer) {
      await new Promise<void>((resolve) => {
        try {
          panelServer?.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    await vts.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
