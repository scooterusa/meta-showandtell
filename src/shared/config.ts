/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */

/** Worker origin with no trailing slash. Set VITE_API_BASE at build time. */
export const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '');

/** Camera/mic settings used on the glasses. Tune these if the glasses run warm. */
export const HOST_VIDEO: MediaTrackConstraints = {
  width: {ideal: 1280},
  height: {ideal: 720},
  frameRate: {ideal: 20, max: 30},
};
export const HOST_AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};
/** Upper bound for the outgoing video bitrate, in bits per second. */
export const MAX_VIDEO_BITRATE = 1_800_000;
