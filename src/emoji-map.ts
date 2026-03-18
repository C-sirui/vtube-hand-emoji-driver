import type { GestureKey } from './gesture';

// Map gesture keys to Apple emoji PNG filenames in your hand_emojis folder.
export const DEFAULT_EMOJI_MAP: Partial<Record<GestureKey, string>> = {
  fist: 'raised-fist_270a.png',
  open_palm: 'raised-hand_270b.png',
  peace: 'victory-hand_270c-fe0f.png',
  horns: 'sign-of-the-horns_1f918.png',
  love_you: 'love-you-gesture_1f91f.png',
  call_me: 'call-me-hand_1f919.png',
  thumbs_up: 'thumbs-up_1f44d.png',
  thumbs_down: 'thumbs-down_1f44e.png',
  middle_finger: 'middle-finger_1f595.png',
  point: 'index-pointing-up_261d-fe0f.png',
  crossed_fingers: 'crossed-fingers_1f91e.png',
  ok: 'ok-hand_1f44c.png',
  pinch: 'pinching-hand_1f90f.png',
  vulcan: 'vulcan-salute_1f596.png'
};
