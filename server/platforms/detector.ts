import crypto from 'node:crypto';
import net from 'node:net';
import type { PlatformId } from '../../shared/types.js';

export interface DetectedUrl {
  valid: true;
  originalUrl: string;
  canonicalUrl: string;
  platform: PlatformId;
  platformLabel: string;
  videoId: string;
  cacheKey: string;
}

export interface InvalidUrl {
  valid: false;
  reason: string;
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^0\.0\.0\.0$/,
  /^127\./,
  /^10\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^::1$/,
  /^fc00:/i,
  /^fd[0-9a-f]{2}:/i,
  /^fe80:/i,
];

function isBlockedHostname(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(clean))) return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  }
  return false;
}

function sha1Short(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 16);
}

export function detectAndValidateVideoUrl(rawInput: string): DetectedUrl | InvalidUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Please enter a video URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'The URL format is invalid. Include https:// and a valid domain.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only http:// and https:// URLs are supported.' };
  }

  if (!parsed.hostname || !parsed.hostname.includes('.') || isBlockedHostname(parsed.hostname)) {
    return { valid: false, reason: 'Local, private-network, or malformed hostnames are not permitted.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  const pathname = parsed.pathname;

  // YouTube
  if (host === 'youtu.be') {
    const id = pathname.split('/').filter(Boolean)[0];
    if (!id) return { valid: false, reason: 'Missing YouTube video ID in youtu.be link.' };
    const canonicalUrl = `https://www.youtube.com/watch?v=${id}`;
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl,
      platform: 'youtube',
      platformLabel: 'YouTube',
      videoId: id,
      cacheKey: `youtube:${id}`,
    };
  }

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    let id = parsed.searchParams.get('v') || '';
    if (!id) {
      const segs = pathname.split('/').filter(Boolean);
      if (['shorts', 'live', 'embed', 'v'].includes(segs[0] || '') && segs[1]) {
        id = segs[1];
      }
    }
    if (!id) {
      return { valid: false, reason: 'Could not extract a YouTube video ID from this URL.' };
    }
    const canonicalUrl = `https://www.youtube.com/watch?v=${id}`;
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl,
      platform: 'youtube',
      platformLabel: pathname.startsWith('/shorts/') ? 'YouTube Shorts' : 'YouTube',
      videoId: id,
      cacheKey: `youtube:${id}`,
    };
  }

  // Vimeo
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const match = pathname.match(/\/(?:video\/)?(\d+)/);
    const id = match?.[1] || sha1Short(trimmed);
    const canonicalUrl = match ? `https://vimeo.com/${id}` : trimmed;
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl,
      platform: 'vimeo',
      platformLabel: 'Vimeo',
      videoId: id,
      cacheKey: `vimeo:${id}`,
    };
  }

  // TikTok
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const match = pathname.match(/\/video\/(\d+)/);
    const id = match?.[1] || sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'tiktok',
      platformLabel: 'TikTok',
      videoId: id,
      cacheKey: `tiktok:${id}`,
    };
  }

  // Instagram
  if (host === 'instagram.com') {
    const match = pathname.match(/\/(reel|reels|p|tv)\/([^/]+)/);
    const id = match?.[2] || sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'instagram',
      platformLabel: 'Instagram',
      videoId: id,
      cacheKey: `instagram:${id}`,
    };
  }

  // X / Twitter
  if (host === 'x.com' || host === 'twitter.com') {
    const match = pathname.match(/\/status\/(\d+)/);
    const id = match?.[1] || sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'x',
      platformLabel: 'X (Twitter)',
      videoId: id,
      cacheKey: `x:${id}`,
    };
  }

  // Facebook / Watch
  if (host === 'facebook.com' || host === 'fb.watch') {
    const id = parsed.searchParams.get('v') || sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'facebook',
      platformLabel: 'Facebook',
      videoId: id,
      cacheKey: `facebook:${id}`,
    };
  }

  // Twitch
  if (host === 'twitch.tv' || host === 'clips.twitch.tv') {
    const id = sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'twitch',
      platformLabel: 'Twitch',
      videoId: id,
      cacheKey: `twitch:${id}`,
    };
  }

  // Dailymotion
  if (host === 'dailymotion.com' || host === 'dai.ly') {
    const match = pathname.match(/\/video\/([a-zA-Z0-9]+)/) || pathname.match(/^\/([a-zA-Z0-9]+)/);
    const id = match?.[1] || sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'dailymotion',
      platformLabel: 'Dailymotion',
      videoId: id,
      cacheKey: `dailymotion:${id}`,
    };
  }

  // Bilibili
  if (host === 'bilibili.com' || host === 'b23.tv') {
    const match = pathname.match(/\/video\/(BV[a-zA-Z0-9]+|av\d+)/);
    const id = match?.[1] || sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'bilibili',
      platformLabel: 'Bilibili',
      videoId: id,
      cacheKey: `bilibili:${id}`,
    };
  }

  // SoundCloud
  if (host === 'soundcloud.com') {
    const id = sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'soundcloud',
      platformLabel: 'SoundCloud',
      videoId: id,
      cacheKey: `soundcloud:${id}`,
    };
  }

  // Direct media files
  if (/\.(mp4|webm|mov|mkv|mp3|wav|m4a|ogg|aac|flac)(\?.*)?$/i.test(pathname)) {
    const id = sha1Short(trimmed);
    return {
      valid: true,
      originalUrl: trimmed,
      canonicalUrl: trimmed,
      platform: 'direct_media',
      platformLabel: 'Direct Media',
      videoId: id,
      cacheKey: `direct:${id}`,
    };
  }

  // Generic video page (yt-dlp supports 1000+ extractors)
  const id = sha1Short(trimmed);
  return {
    valid: true,
    originalUrl: trimmed,
    canonicalUrl: trimmed,
    platform: 'generic',
    platformLabel: host,
    videoId: id,
    cacheKey: `generic:${host}:${id}`,
  };
}
