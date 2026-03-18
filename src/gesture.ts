export type FingerState = 'EXT' | 'MID' | 'CRL';

export type HandShape = {
  thumb: number;
  index: number;
  middle: number;
  ring: number;
  pinky: number;
};

export type HandAngles = {
  angleZ?: number;
};

export type GestureKey =
  | 'none'
  | 'fist'
  | 'open_palm'
  | 'peace'
  | 'horns'
  | 'love_you'
  | 'call_me'
  | 'thumbs_up'
  | 'thumbs_down'
  | 'middle_finger'
  | 'point'
  | 'ok'
  | 'pinch'
  | 'crossed_fingers'
  | 'vulcan';

export type GestureResult = {
  key: GestureKey;
  score: number; // 0..1
  states: { thumb: FingerState; index: FingerState; middle: FingerState; ring: FingerState; pinky: FingerState };
};

export type GestureConfig = {
  extOn: number; // >= => EXT
  crlOn: number; // <= => CRL
  // thumbs up/down angle threshold (degrees)
  thumbsAngleZUp: number; // >= => up
  thumbsAngleZDown: number; // <= => down
};

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  extOn: 0.8,
  crlOn: 0.35,
  thumbsAngleZUp: 20,
  thumbsAngleZDown: -20
};

function stateOf(v: number, cfg: GestureConfig): FingerState {
  if (v >= cfg.extOn) return 'EXT';
  if (v <= cfg.crlOn) return 'CRL';
  return 'MID';
}

function scoreMatch(expected: Partial<Record<keyof HandShape, FingerState>>, states: Record<keyof HandShape, FingerState>) {
  const keys = Object.keys(expected) as (keyof HandShape)[];
  if (keys.length === 0) return 0;
  let ok = 0;
  for (const k of keys) if (expected[k] === states[k]) ok++;
  return ok / keys.length;
}

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

function scoreExt(v: number, cfg: GestureConfig) {
  const span = Math.max(0.001, 1 - cfg.extOn);
  return clamp01((v - cfg.extOn) / span);
}

function scoreMid(v: number, cfg: GestureConfig) {
  const lo = cfg.crlOn;
  const hi = cfg.extOn;
  if (v <= lo || v >= hi) return 0;
  const mid = (lo + hi) / 2;
  const half = Math.max(0.001, (hi - lo) / 2);
  return clamp01(1 - Math.abs(v - mid) / half);
}

function scoreSimilarity(a: number, b: number, tolerance: number) {
  return clamp01(1 - Math.abs(a - b) / Math.max(0.001, tolerance));
}

export function classifyGesture(shape: HandShape, angles: HandAngles, cfg: GestureConfig = DEFAULT_GESTURE_CONFIG): GestureResult {
  const states: Record<keyof HandShape, FingerState> = {
    thumb: stateOf(shape.thumb, cfg),
    index: stateOf(shape.index, cfg),
    middle: stateOf(shape.middle, cfg),
    ring: stateOf(shape.ring, cfg),
    pinky: stateOf(shape.pinky, cfg)
  };

  // Candidate rules. Order matters: more specific first.
  const candidates: Array<{ key: GestureKey; score: number }> = [];

  // Middle finger
  candidates.push({
    key: 'middle_finger',
    score: scoreMatch(
      { middle: 'EXT', index: 'CRL', ring: 'CRL', pinky: 'CRL' },
      states
    )
  });

  // Love you (ILY): thumb + index + pinky extended, middle+ring curled
  candidates.push({
    key: 'love_you',
    score: scoreMatch({ thumb: 'EXT', index: 'EXT', pinky: 'EXT', middle: 'CRL', ring: 'CRL' }, states)
  });

  // Call me: thumb + pinky extended, others curled
  candidates.push({
    key: 'call_me',
    score: scoreMatch({ thumb: 'EXT', pinky: 'EXT', index: 'CRL', middle: 'CRL', ring: 'CRL' }, states)
  });

  // Horns: index + pinky extended, middle+ring curled (thumb anything)
  candidates.push({
    key: 'horns',
    score: scoreMatch({ index: 'EXT', pinky: 'EXT', middle: 'CRL', ring: 'CRL' }, states)
  });

  // Vulcan: no split landmarks in VTS hand params, so this remains an approximation.
  candidates.push({
    key: 'vulcan',
    score: scoreMatch({ index: 'EXT', middle: 'EXT', ring: 'EXT', pinky: 'EXT' }, states) * 0.7
  });

  // Peace: index+middle extended, ring+pinky curled.
  // Middle finger should be clearly extended or this falls back toward crossed_fingers.
  const peaceBase = scoreMatch({ index: 'EXT', middle: 'EXT', ring: 'CRL', pinky: 'CRL' }, states);
  candidates.push({
    key: 'peace',
    score: peaceBase * (0.6 + 0.4 * scoreExt(shape.middle, cfg))
  });

  // Crossed fingers: index out, middle partially bent across, ring+pinky curled.
  const crossedBase = scoreMatch({ index: 'EXT', ring: 'CRL', pinky: 'CRL' }, states);
  const crossedMiddle = scoreMid(shape.middle, cfg);
  const crossedGap = clamp01((shape.index - shape.middle + 0.05) / 0.35);
  candidates.push({
    key: 'crossed_fingers',
    score: crossedBase * 0.55 + crossedMiddle * 0.3 + crossedGap * 0.15
  });

  // Open palm: require all five fingers extended.
  candidates.push({
    key: 'open_palm',
    score: scoreMatch({ thumb: 'EXT', index: 'EXT', middle: 'EXT', ring: 'EXT', pinky: 'EXT' }, states)
  });

  // Fist. Include thumb to avoid ties with thumbs up/down when thumb is extended.
  candidates.push({
    key: 'fist',
    score: scoreMatch({ thumb: 'CRL', index: 'CRL', middle: 'CRL', ring: 'CRL', pinky: 'CRL' }, states)
  });

  // Point: index extended, middle/ring/pinky curled.
  // Thumb MID is penalized because it commonly overlaps with pinch-like shapes.
  const pointBase = scoreMatch({ index: 'EXT', middle: 'CRL', ring: 'CRL', pinky: 'CRL' }, states);
  candidates.push({
    key: 'point',
    score: pointBase * (states.thumb === 'MID' ? 0.78 : 1)
  });

  // OK: thumb/index form ring (both not fully extended and close to each other), others extended.
  const okFingers = scoreMatch({ middle: 'EXT', ring: 'EXT', pinky: 'EXT' }, states);
  const okThumbIndexNotExt = ((1 - scoreExt(shape.thumb, cfg)) + (1 - scoreExt(shape.index, cfg))) / 2;
  candidates.push({
    key: 'ok',
    score: okFingers * (0.25 + 0.75 * okThumbIndexNotExt)
  });

  // Pinch: thumb/index close and not fully extended, other fingers curled.
  const pinchFoldedOthers = scoreMatch({ middle: 'CRL', ring: 'CRL', pinky: 'CRL' }, states);
  const pinchThumbIndexNotExt = ((1 - scoreExt(shape.thumb, cfg)) + (1 - scoreExt(shape.index, cfg))) / 2;
  const pinchThumbIndexClose = scoreSimilarity(shape.thumb, shape.index, 0.26);
  const pinchThumbIndexMid = (scoreMid(shape.thumb, cfg) + scoreMid(shape.index, cfg)) / 2;
  candidates.push({
    key: 'pinch',
    score: pinchFoldedOthers
      * (0.45 + 0.55 * pinchThumbIndexNotExt)
      * (0.6 + 0.4 * pinchThumbIndexClose)
      * (0.55 + 0.45 * pinchThumbIndexMid)
  });

  // Thumbs up/down: thumb extended, other fingers curled, plus angle hint.
  const thumbBase = scoreMatch({ thumb: 'EXT', index: 'CRL', middle: 'CRL', ring: 'CRL', pinky: 'CRL' }, states);
  const az = angles.angleZ ?? 0;
  const upBoost = az >= cfg.thumbsAngleZUp ? 1 : 0.5;
  const downBoost = az <= cfg.thumbsAngleZDown ? 1 : 0.5;
  candidates.push({ key: 'thumbs_up', score: thumbBase * upBoost });
  candidates.push({ key: 'thumbs_down', score: thumbBase * downBoost });

  // Pick best
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const score = best?.score ?? 0;
  const key: GestureKey = score >= 0.6 ? best.key : 'none';

  return { key, score, states };
}
