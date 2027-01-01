# CodeConnect — Netlify deployment package

This package preserves the existing CodeConnect interface and adds the missing cloud-backed live collaboration features.

## Deploy once through Netlify

**Use Netlify's Git-based deployment for this package.** It contains Netlify Functions, and a plain drag-and-drop static deploy does not build or publish those functions.

1. Extract this ZIP and upload its contents to a new GitHub repository (keep `netlify.toml`, `package.json`, `package-lock.json`, `site/`, and `netlify/functions/` at the repository root).
2. In Netlify choose **Add new site → Import an existing project**, connect GitHub, and select that repository.
3. Keep the detected settings from `netlify.toml`: publish directory `site`, functions directory `netlify/functions`. Netlify runs the configured dependency-install command and bundles the function. No local Node.js installation is required.
4. Deploy. Netlify Blobs is used for cloud persistence. No manually supplied API token is needed in a normal Netlify deployment.

Do not deploy only the `site/` folder: the backend functions are required for accounts, storage, shared chat and call signaling.

## Included functionality

- Existing CodeConnect editor, preview, PWA shell, account screens and styling retained.
- Netlify Function API for registration, login, session tokens and cloud workspace storage.
- Netlify Blobs storage for accounts, workspaces, live project snapshots, shared chat, attachments and short-lived WebRTC signaling messages.
- Live-room shared text chat, file attachments and voice notes. Shared chat attachments are limited to about 2.5 MB each and 15 MB total per live room; normal account attachment storage also has its own limit.
- Explore Reels: signed-in users can publish captioned videos, scroll a snap-feed, like reels and remove their own posts. Uploads are chunked, so the app sets no total file-size cap; hosting storage quotas, network and device memory still apply.
- Shared message edit/delete with server-side ownership checks.
- One-to-one peer-to-peer voice/video calls and screen sharing using browser WebRTC. Calls require microphone/camera/screen permissions. Browser/device support and network NAT/firewall rules can affect connection success.
- WebRTC encrypts call media in transit between peers. After connection, the call panel shows a safety number derived from both DTLS fingerprints; users should compare it through a separate trusted channel to verify peer identity. The signaling service can see connection metadata, but it does not receive the decrypted media.
- Shared chat messages remain server-synced and are not end-to-end encrypted in this version.

## Important platform constraints

Netlify Functions are request/response functions and do not host a persistent WebSocket server. Therefore shared chat and WebRTC signaling use authenticated short-interval API polling backed by Netlify Blobs. This is near-real-time, but it is **not** a dedicated WebSocket transport. A true WebSocket chat service would require a separate realtime provider or persistent server.

WebRTC uses public STUN servers and direct peer-to-peer connections. No TURN relay is bundled, so some restrictive networks may prevent calls from connecting. One-to-one calling is implemented; this is not a group-call SFU.

## Optional payments

Paystack remains disabled until the appropriate environment variables are configured in Netlify. No payment secrets are included in this source package.
