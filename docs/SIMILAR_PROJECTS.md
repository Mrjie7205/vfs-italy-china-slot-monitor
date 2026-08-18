# Similar open-source projects

Checked on 2026-08-18. Repository behavior can change; inspect the latest source and terms before using any project.

| Project | Approach | Main difference from this project |
| --- | --- | --- |
| [hnavidan/VFSBot](https://github.com/hnavidan/VFSBot) | Selenium, undetected-chromedriver, Tesseract CAPTCHA OCR, Telegram | Heavier setup and automated CAPTCHA attempts; originally made for Belgium |
| [ranjan-mohanty/vfs-appointment-bot](https://github.com/ranjan-mohanty/vfs-appointment-bot) | Python package, Playwright, credentials in configuration, email/Twilio/Telegram alerts | Broader country support and remote notifications, but requires more dependencies and sensitive configuration |
| [cahitihac/vfs-visa-robot](https://github.com/cahitihac/vfs-visa-robot) | Browser userscript plus local Express/mail service | Architecturally close to a browser companion, but requires script copying and mail credentials |
| [kaven0667/VFS-appointment-bot-Telegram](https://github.com/kaven0667/VFS-appointment-bot-Telegram) | Playwright/Camoufox, account and proxy rotation, Gmail OTP, Telegram, booking | A much broader automation system; outside this project's safety and privacy boundary |

This project intentionally uses the user's existing, manually authenticated Chrome session. It does not read email, solve verification challenges, store credentials, rotate proxies or accounts, or book appointments.

VFS terms vary by route and may change. Official terms describe the website as being for personal use, allow suspension of access, and prohibit bypassing or interfering with website security features. Users remain responsible for checking the terms applicable to their route and using a conservative interval.
