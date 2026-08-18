# Contributing

Thanks for helping improve this small local monitor.

## Accepted changes

- reliability fixes for the local dashboard or Chrome companion;
- clearer status, notification, setup, and accessibility improvements;
- conservative selector updates for the supported Italy-in-China appointment page;
- tests, documentation, and privacy improvements.

## Out of scope

Please do not submit CAPTCHA or OTP automation, credential storage, proxy or account rotation, fingerprint evasion, direct private-API polling, automatic booking, form submission, or payment automation.

## Before opening a pull request

1. Keep the change local-only and dependency-light.
2. Do not include `config.json`, `logs/`, `runtime/`, `.vfs-profile/`, screenshots with personal data, or browser-session files.
3. Run:

   ```powershell
   npm test
   npm run check
   node --check chrome-companion\background.js
   node --check chrome-companion\content.js
   ```

4. Describe any live-site validation precisely; do not claim a flow was verified when only static tests were run.
