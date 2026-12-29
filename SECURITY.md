# Security Policy

## Reporting a vulnerability

Do not open a public issue containing credentials, private hostnames, inventory data, or exploit details. Use GitHub's private vulnerability reporting for this repository when available.

## Deployment guidance

- Create a dedicated HomeBox API key for this application.
- Keep the API key in a protected environment file or secret manager.
- HomeBox Importer has no built-in application authentication and acts with its configured `HOMEBOX_API_KEY` for every caller. Put every route behind an authenticated HTTPS reverse proxy; camera access also requires a secure context.
- Do not publish the container port on all host interfaces (`0.0.0.0`). Bind to `127.0.0.1` for a same-host reverse proxy (the default in `compose.example.yml`) or omit `ports` and attach the container only to a private proxy network, then verify that direct unauthenticated access is blocked.
- Built-in rate limiting on metadata lookup and cover-upload routes mitigates bursts and provider quota exhaustion, but does not replace reverse-proxy authentication.
- Rotate keys immediately if they appear in logs, shell history, screenshots, Compose files committed to Git, or support messages.
- Back up HomeBox independently; this application is not a backup system.

## Supported versions

Until the project reaches a stable release, security fixes are applied only to the latest published container and source on `main`.

Release `v0.3.8` updates the bundled DOMPurify dependency to `3.4.13`, resolving
the moderate XSS advisory affecting `3.4.12` and earlier. Because browser
dependencies are bundled during the build, release verification runs both the
full dependency audit and the production-only audit.
