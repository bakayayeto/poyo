import type { DeviceType } from '../types';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

export function generateRoomCode(): string {
  const rand = (alphabet: string) => alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${rand(LETTERS)}${rand(LETTERS)}-${rand(DIGITS)}${rand(DIGITS)}`;
}

export function normalizeRoomCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
}

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function detectDeviceType(): DeviceType {
  if (typeof navigator === 'undefined') return 'desktop';

  const nav = navigator as Navigator & {
    userAgentData?: { mobile?: boolean };
  };
  if (typeof nav.userAgentData?.mobile === 'boolean') {
    return nav.userAgentData.mobile ? 'mobile' : 'desktop';
  }

  const ua = navigator.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua)) {
    return 'mobile';
  }

  // iPadOS 13+ reports Macintosh UA with touch points
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) {
    return 'mobile';
  }

  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(pointer: coarse)').matches &&
    window.innerWidth <= 900
  ) {
    return 'mobile';
  }

  return 'desktop';
}

export function formatIndex(index: number): string {
  return String(index).padStart(2, '0');
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 100 || exp === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exp]}`;
}

export function formatSpeed(speedMbps: number): string {
  if (!Number.isFinite(speedMbps) || speedMbps <= 0) return '0.0 MB/s';
  return `${speedMbps >= 100 ? speedMbps.toFixed(0) : speedMbps.toFixed(1)} MB/s`;
}

export function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function buildRoomUrl(roomCode: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('room', roomCode);
  return url.toString();
}
