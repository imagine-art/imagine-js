# Contributing

Thanks for helping improve the ImagineArt JavaScript SDK.

## Reporting a bug

[Open an issue](https://github.com/imagine-art/imagine-js/issues/new). Include:
- the SDK version and your Node.js version (`node -v`), or your browser;
- a minimal snippet that shows the problem;
- what you expected and what happened instead.

Never paste API keys. For anything security-related, follow [SECURITY.md](./SECURITY.md) instead.

## Suggesting a feature

Open an issue describing what you were trying to build and where the SDK got in the way. A code sample of the API you wish existed helps most.

## Making a change

You need Node.js 22.18 or newer to build. The published package supports Node.js 18 and newer.

```bash
npm install
npm run typecheck
npm run build
npm test           # unit tests, mocked fetch
npm run test:live  # one real generation (5 credits); needs IMAGINE_API_KEY
```

- Keep the public API typed: no `any` in exported types.
- Never commit a real `.env`. Copy `.env.example` instead.
- CI runs the typecheck, build and unit tests on every pull request.

By contributing, you agree your changes are licensed under the [Apache License 2.0](./LICENSE).
