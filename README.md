---
title: YT Transcripta
emoji: 🎬
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---

# YT Transcripta

Universal Multilingual Video-to-Text & Translation Engine.

## Flow
`PASTE VIDEO LINK → GET TRANSCRIPT → SELECT LANGUAGE → GET COMPLETE SCRIPT → COPY OR DOWNLOAD`

## Prerequisites
- Node.js 22+ (uses built-in `node:sqlite`)
- `pnpm`
- `yt-dlp` and `ffmpeg` available on `PATH`

## Setup & Run (Termux / Android)

```bash
cd yt-transcripta
cp .env.example .env
TERMUX__PREFIX=$PREFIX LD_PRELOAD=$PREFIX/lib/libtermux-exec.so pnpm install
TERMUX__PREFIX=$PREFIX LD_PRELOAD=$PREFIX/lib/libtermux-exec.so pnpm dev
```

- Web UI: `http://127.0.0.1:5178`
- API Server: `http://127.0.0.1:4178`

## Providers
Open **Providers & Keys** in the top bar to configure:
- **Translation & Study LLM**: Pre-configured for your local **FreeLLMAPI** proxy (`http://127.0.0.1:3001/v1`), or switch to Groq, Google Gemini, OpenRouter, or any OpenAI-compatible endpoint.
- **Audio Transcription (STT)**: Used when captions are unavailable and the user confirms permission to process audio (OpenAI Whisper, Groq Whisper, Deepgram, AssemblyAI, or local Whisper-compatible APIs).

## Verification
```bash
TERMUX__PREFIX=$PREFIX LD_PRELOAD=$PREFIX/lib/libtermux-exec.so pnpm typecheck
TERMUX__PREFIX=$PREFIX LD_PRELOAD=$PREFIX/lib/libtermux-exec.so pnpm test
TERMUX__PREFIX=$PREFIX LD_PRELOAD=$PREFIX/lib/libtermux-exec.so pnpm build
```
