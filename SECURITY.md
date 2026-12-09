# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue. Use [**Report a vulnerability**](https://github.com/imagine-art/imagine-js/security/advisories/new) on this repo's Security tab. Only the maintainers can see the report.

Include the SDK version, your Node.js version or browser, and the steps to reproduce. Never include your API key.

We'll acknowledge the report, keep you posted while we fix it, and credit you in the advisory if you'd like.

## Supported versions

The SDK isn't released yet. Once it is, fixes will go into the latest release on npm.

## Handling your API key

- Read the key from the environment (`IMAGINE_API_KEY`), never hard-code it.
- Keep it out of browser bundles and client-side code: call ImagineArt from your server.
- `.env` is in `.gitignore`. Only `.env.example`, with an empty value, belongs in the repo.
