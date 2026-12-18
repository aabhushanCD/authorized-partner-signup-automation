# Authorized Partner — Signup Automation

**QA Task · JavaScript + Playwright · End-to-end, zero manual steps**

[Public GitHub repository](https://github.com/aabhushanCD/authorized-partner-signup-automation) · [Test report](test_report.pdf) · [Demo video](demo_video.mp4) · [Execution steps](README_execution_steps.md)

> One command (`npm run signup`) creates a disposable inbox, completes every page of the agency signup — including automatic email OTP and document upload — verifies the final `/admin/profile` page, and generates `test_report.pdf` + `demo_video.mp4`.

**Latest verified run:** 18 Dec 2026 · **PASS** · 7/7 flow steps · 12/12 API calls returned 2xx · OTP fetched in 5.5 s · 41.3 s total (Run `QA-20261218-sy04bb2da6`)

---

## Deliverables

| File | Purpose |
|---|---|
| [`signup_automation_script.js`](signup_automation_script.js) | Main automation script — runs the complete signup flow |
| [`README_execution_steps.md`](README_execution_steps.md) / [`README.md`](README.md) | Setup, run instructions, environment, test data |
| [`test_report.pdf`](test_report.pdf) | Test evidence: step results, environment, test data, API activity, screenshots |
| [`demo_video.mp4`](demo_video.mp4) | Full 40-second screen recording of a real passing run (H.264, 1280×800) |
| [`assets/qa-sample-business-registration.pdf`](assets/qa-sample-business-registration.pdf) | Synthetic sample document uploaded during verification |
| [`package.json`](package.json) / [`package-lock.json`](package-lock.json) | Dependencies and npm scripts |
| [`.env.example`](.env.example) | Optional configuration (safe defaults; no real secrets) |

---

## Automated signup flow

| # | Page / Step | What the script does | Verification |
|---|---|---|---|
| 1 | Terms & conditions (`/register`) | Opens the registration page, checks the Terms & Privacy checkbox, clicks **Continue** | URL moves to `/register?step=setup`; personal-details heading is visible |
| 2 | Account details (Step 1) | Fills first name, last name, disposable email, generated +977 phone number, password and confirmation; submits | `POST /tempuser/` returns 201; OTP screen appears |
| 3 | Email OTP verification | Polls the Mail.tm inbox, extracts the 6-digit OTP, fills it and clicks **Verify Code** | `POST /tempuser/verify-otp/` returns 200; Agency Details page appears |
| 4 | Agency details (Step 2) | Fills agency name, role, agency email, website, address; selects region of operation; submits | `POST /agencydetail/` returns 201; Professional Experience page appears |
| 5 | Professional experience (Step 3) | Selects years of experience; fills students recruited, focus area and success metric; selects services; submits | `POST /professional-experience/` returns 201; Verification page appears |
| 6 | Verification & preferences (Step 4) | Fills business registration number, selects preferred countries and institution types, enters certification, uploads sample PDF, clicks **Submit** | `POST /verification-preferences/` returns 201; `POST /document/` returns 201; redirects to `/admin/profile` |
| 7 | Profile verification | Confirms the completed profile is displayed | `/admin/profile` shows **My Profile**, `QA Automation`, `QA Automation Agency`, `India` and the uploaded document |

Each step waits for both the UI state and the expected API response. Every step captures a screenshot. Any failure stops the flow, captures a failure screenshot, generates the PDF report, and exits with code `1`.

---

## Prerequisites

- **Node.js 22 LTS** — tested with `v22.16.0`
- **npm** — tested with `11.4.2`
- **Internet access** to:
  - `https://authorized-partner.vercel.app`
  - `https://stage.cloudedu.com.au` (application API used by the site)
  - `https://api.mail.tm` (disposable email inbox used for OTP)
- ~350 MB free disk for the Playwright Chromium browser
- No system FFmpeg is required (`ffmpeg-static` provides it)
- No SMTP/IMAP account, API key, phone or manual OTP entry is needed
- Tested on **Windows 11 Pro x64**; the code is plain cross-platform Node.js and should also run on macOS/Linux

---

## Setup and run

```bash
npm install
npx playwright install chromium
npm run signup
```

After setup, **`npm run signup` is the only command required**. It runs fully headless and needs no clicks, typing, OTP entry or other manual intervention.

Optional commands:

```bash
npm run signup:headed     # watch the run in a visible browser window
node signup_automation_script.js --headed    # same, without npm
```

Optional configuration (not required — defaults work out of the box):

```powershell
# Windows PowerShell
Copy-Item .env.example .env
```

```bash
# macOS / Linux
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `BASE_URL` | `https://authorized-partner.vercel.app` | Target application URL |
| `HEADLESS` | `true` | `false` shows the browser; `--headed` / `--headless` override it |
| `SLOW_MO` | `100` | Playwright slow-motion in ms (keeps the demo recording readable) |
| `STEP_BEAT_MS` | `350` | Pause after major page transitions in ms |
| `OTP_TIMEOUT_MS` | `90000` | Maximum wait for the OTP email in ms |
| `SIGNUP_PASSWORD` | `QaPass@123456` | Test-only password for throwaway accounts; never use a real password |
| `MAIL_TM_BASE_URL` | `https://api.mail.tm` | Disposable inbox API base URL |
| `MAIL_TM_DOMAIN` | *(auto)* | Optional fixed Mail.tm domain; blank auto-selects an active public domain |

**Expected result:** the console finishes with `Overall result: PASS`, exits with code `0`, and writes `test_report.pdf` + `demo_video.mp4`. A typical run takes about 40 seconds, mostly waiting for the site and OTP email.

Each run creates a **new** temp inbox and account, so repeat runs do not collide with previous signups. Existing root deliverables (`test_report.pdf`, `demo_video.mp4`) and the ignored `artifacts/` folder are replaced on every run.

---

## What the run produces

| Output | Details |
|---|---|
| `test_report.pdf` | Multi-page report: pass/fail badge, step results, environment, test data, API activity, embedded screenshots, scope notes |
| `demo_video.mp4` | Real run recorded by Playwright and converted to H.264 MP4 (1280×800, 25 fps, ~40 s, no audio); ends holding the completed profile page |
| `artifacts/screenshots/*.png` | Raw screenshots for all seven steps (and `99-failure.png` if a run fails) |
| `artifacts/run-summary.json` | Sanitized run summary: status, timings, API calls, generated test data, console/page errors |
| `artifacts/report.html` | Printable HTML source of the PDF report |
| `artifacts/signup-run.webm` | Original browser recording before MP4 conversion |

`artifacts/` is ignored by Git. The final `test_report.pdf` and `demo_video.mp4` are committed at the repository root.

---

## Environment and versions

| Item | Version / detail |
|---|---|
| Language | JavaScript (ES modules), Node.js `v22.16.0` |
| Package manager | npm `11.4.2` |
| Automation framework | Playwright `1.66.1` (`playwright` library, plain Node script) |
| Browser / driver | Playwright-bundled Chromium `161.0.8219.4` (Playwright build 1260); no separate ChromeDriver/Selenium |
| Browser mode | Headless by default; viewport + recording 1280×800; `slowMo` 100 ms |
| Dependencies | `playwright@1.66.1`, `dotenv@18.0.10`, `ffmpeg-static@5.3.0` |
| PDF rendering | Same Playwright Chromium, headless, printing a self-contained HTML report to A4 PDF |
| Video conversion | `ffmpeg-static@5.3.0` → H.264 MP4 (`yuv420p`, `+faststart`) |
| Operating system tested | Windows 11 Pro (10.0.26300), x64 |

---

## Test data and accounts used

No permanent account or pre-existing mailbox is required. All identities, phone numbers, agency details, registration numbers and the uploaded document are **synthetic QA data**. The latest verified run used the values below; generated values change on every run.

| Item | Value / generation rule |
|---|---|
| Account type | Throwaway agency account created fresh on each run; remains **Pending** for admin approval |
| Temporary inbox | Auto-created via Mail.tm, e.g. `qaagentmxsy051rc143fc@euploading.com` in the latest run |
| OTP email | Subject `Signup Confirm OTP`; 6-digit code read automatically from the Mail.tm API (5.5 s in the latest run) |
| First / last name | `QA` / `Automation` |
| Account password | Default `QaPass@123456` (test-only; override with `SIGNUP_PASSWORD`) |
| Phone number | Nepal (`+977`) default country; `98` + 8 random digits, e.g. `+977 9807384840`; retried automatically up to 3 times if the site reports a duplicate |
| Agency name / role | `QA Automation Agency` / `QA Lead` |
| Agency email | `agency.<runTag>@<mail.tm-domain>`, e.g. `agency.sy04bb2da6@euploading.com` |
| Agency website | `www.qaautomationagency.com` (fictional) |
| Agency address / region | `123 QA Street, Kathmandu, Nepal` / `India` |
| Experience | `5 years`, `120` students recruited annually, focus `Undergraduate and postgraduate admissions to Canada and the UK`, `90`% success metric |
| Services provided | `Career Counseling`, `Admission Applications`, `Visa Processing` |
| Business registration no. | `QA-REG-<RUN_TAG>`, e.g. `QA-REG-SY04BB2DA6` |
| Preferred countries | `Canada`, `United Kingdom` |
| Institution types | `Universities`, `Colleges` |
| Certification details | `ICEF Certified Education Agent (sample)` |
| Uploaded document | `assets/qa-sample-business-registration.pdf` — 47 KB synthetic sample; the server may append a unique suffix to the stored filename, so the final check matches the readable filename stem |

The disposable inbox password and API token exist only in memory for the current run and are never written to the repository, summary or report. `.env` and `artifacts/` are excluded by `.gitignore`.

---

## How it works

1. **Temporary inbox** — creates a Mail.tm account (`POST /accounts`), gets a bearer token (`POST /token`), and resolves an active public domain automatically.
2. **Browser session** — launches Playwright Chromium, sets a 1280×800 viewport, and starts video recording.
3. **Flow execution** — runs seven step functions in order. Form fields use accessible labels, input names and visible text; API submissions are awaited via `page.waitForResponse` so the script verifies real server responses as well as page state.
4. **OTP automation** — after account creation, polls the inbox every 1.8 s, reads the incoming email, extracts the six-digit code, fills it and verifies. No code is entered by a human.
5. **Document upload** — supplies the synthetic PDF to the verification form’s first file input, waits for `POST /document/` to return 201, and waits for the redirect to `/admin/profile`.
6. **Evidence capture** — saves a full-page screenshot per step (final profile uses a viewport screenshot), attaches page/console/network listeners, then closes the context so the WebM recording is finalized.
7. **Artifacts** — converts WebM → H.264 MP4 with `ffmpeg-static`, builds a self-contained HTML report with embedded screenshots, prints it to `test_report.pdf` using Chromium, and writes `artifacts/run-summary.json`.
8. **Failure handling** — any broken assertion or API status produces a failure screenshot, a readable error, a PDF/video for diagnosis, and exit code `1`.

---

## Scope and limitations

- **In scope:** successful end-to-end **signup** path only — terms, account registration, email OTP, agency details, professional experience, verification & document upload, final profile check.
- **Out of scope:** negative/invalid-input tests, admin approval of the Pending account, and post-signup **Payment Details / bank** setup (a separate profile tab outside the signup wizard).
- **CAPTCHA:** none was encountered; the script does not attempt to bypass CAPTCHA or anti-bot controls. If the site adds one, the run fails with a clear error rather than trying to circumvent it.
- **Third-party dependency:** Mail.tm is used to create throwaway inboxes; if it is unavailable or rate-limited, OTP retrieval fails and the script exits with an error after `OTP_TIMEOUT_MS`.
- **Site changes:** selectors are tied to the current public UI labels/input names. If the site changes, update the step functions in `buildStepDefinitions()` inside `signup_automation_script.js`.
- **No site code was modified.** The automation behaves like a normal browser user and calls the same API endpoints the UI calls.

---

## Project structure

```text
.
├── signup_automation_script.js            # Main Playwright automation (flow + OTP + report + video)
├── package.json                           # Dependencies and npm scripts
├── package-lock.json
├── .env.example                           # Optional overrides (safe defaults)
├── .gitignore                             # Excludes node_modules, .env, artifacts, logs
├── assets/
│   └── qa-sample-business-registration.pdf
├── README.md                              # Same instructions (GitHub landing page)
├── README_execution_steps.md              # Execution steps / README
├── test_report.pdf                        # Generated evidence from the latest passing run
├── demo_video.mp4                         # Generated recording of the latest passing run
└── artifacts/                             # Ignored scratch output: screenshots, raw video, report.html, summary
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Executable doesn't exist` / browser missing | Run `npx playwright install chromium` (on Linux CI use `npx playwright install --with-deps chromium`) |
| OTP not received before timeout | Check internet access to `api.mail.tm`; Mail.tm may be rate-limiting or temporarily down. Retry, or raise `OTP_TIMEOUT_MS`. See the latest run in `artifacts/run-summary.json` |
| `Mail.tm did not return any active public domain` | Mail.tm domain list changed or was temporarily unavailable; retry or set `MAIL_TM_DOMAIN=euploading.com` in `.env` |
| Account form says mobile number already exists | The script already retries with a new random number up to 3 times; re-run if all three collide (very unlikely) |
| Site UI text changed | Update the relevant locator in `buildStepDefinitions()`; the failure screenshot (`artifacts/screenshots/99-failure.png`) and `run-summary.json` show where it stopped |
| Want to watch the flow | Run `npm run signup:headed`; video is still recorded and converted |
| FFmpeg conversion fails | `ffmpeg-static` downloads its binary during `npm install`; reinstall dependencies or install `ffmpeg` on PATH as a fallback |
| Need to share the results | Upload/push the repository and ensure it is public; the generated `test_report.pdf` and `demo_video.mp4` are at the repository root |

---

## Security and cleanup

- Do not put real passwords, real company documents or personal data into `.env` or `assets/` — this project is a QA demo.
- `.env` is ignored by Git; only `.env.example` (placeholder defaults) is committed.
- The generated test account is disposable and left in **Pending** status; delete or ignore it on the target site as appropriate.
- The Mail.tm inbox, password and token are throwaway; the token is not persisted anywhere.
- To reset output, delete `artifacts/`, `test_report.pdf` and `demo_video.mp4`, then run `npm run signup` again.

---

## Acceptance checklist

- [x] Entire signup flow fully automated from one command
- [x] No manual intervention — OTP fetched from a disposable inbox automatically
- [x] All signup pages submitted and verified, including document upload and final profile
- [x] Clean, clearly named deliverables: `signup_automation_script.js`, `README_execution_steps.md`, `test_report.pdf`, `demo_video.mp4`
- [x] README documents how to run, prerequisites, environment/versions and test data
- [x] Public GitHub repository link shared with “Anyone with the link can view”
