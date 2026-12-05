# Contributing to Media Licker

Thank you for helping improve **Media Licker**!

## Development Setup

```bash
cd bot
npm install
npm --prefix web install
npm --prefix worker install
```

## Before Submitting a Pull Request

1. Run the backend test suite:
   ```bash
   cd bot && npm test
   ```
2. Typecheck the Cloudflare Worker:
   ```bash
   cd bot && npm run typecheck:worker
   ```
3. Verify the frontend TypeScript check and production Vite build:
   ```bash
   cd bot && npm run build:web
   ```
4. Keep changes focused, avoid committing `.env`, `cookies*.txt`, `.railway/`, or build artifacts (`web/dist`), and preserve SSRF/rate-limit safeguards.
