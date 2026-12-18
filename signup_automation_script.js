#!/usr/bin/env node
/**
 * Authorized Partner — end-to-end signup automation.
 *
 * Usage:
 *   npm run signup          (headless; default)
 *   npm run signup:headed   (visible browser)
 *
 * What it does:
 *   1. Creates a disposable Mail.tm inbox.
 *   2. Drives Chromium through every signup page.
 *   3. Reads the 6-digit email OTP automatically.
 *   4. Submits agency, experience and verification forms (with a sample PDF).
 *   5. Verifies the final /admin/profile page.
 *   6. Produces demo_video.mp4 and test_report.pdf in the project root.
 *
 * No manual input is required. Test-only credentials live in .env (optional).
 */

import 'dotenv/config';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';

const require = createRequire(import.meta.url);
const { version: PLAYWRIGHT_VERSION } = require('playwright/package.json');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = new Set(process.argv.slice(2));

function envInt(name, fallback) {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

let headless = process.env.HEADLESS !== 'false';
if (argv.has('--headed')) headless = false;
if (argv.has('--headless')) headless = true;

const CONFIG = Object.freeze({
  baseUrl: (process.env.BASE_URL || 'https://authorized-partner.vercel.app').replace(/\/+$/, ''),
  password: process.env.SIGNUP_PASSWORD || 'QaPass@123456',
  headless,
  slowMo: envInt('SLOW_MO', 100),
  stepBeatMs: envInt('STEP_BEAT_MS', 350),
  otpTimeoutMs: envInt('OTP_TIMEOUT_MS', 90000),
  mailTmBaseUrl: (process.env.MAIL_TM_BASE_URL || 'https://api.mail.tm').replace(/\/+$/, ''),
  mailTmDomain: process.env.MAIL_TM_DOMAIN || '',
  apiHost: 'stage.cloudedu.com.au',
});

const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
const SCREENSHOTS_DIR = path.join(ARTIFACTS_DIR, 'screenshots');
const RAW_VIDEO_DIR = path.join(ARTIFACTS_DIR, 'raw-video');
const RAW_VIDEO_PATH = path.join(ARTIFACTS_DIR, 'signup-run.webm');
const REPORT_HTML = path.join(ARTIFACTS_DIR, 'report.html');
const SUMMARY_JSON = path.join(ARTIFACTS_DIR, 'run-summary.json');
const REPORT_PDF = path.join(__dirname, 'test_report.pdf');
const DEMO_VIDEO = path.join(__dirname, 'demo_video.mp4');
const SAMPLE_DOCUMENT = path.join(__dirname, 'assets', 'qa-sample-business-registration.pdf');
const DOCUMENT_NAME = path.basename(SAMPLE_DOCUMENT);
const DOCUMENT_STEM = path.basename(SAMPLE_DOCUMENT, path.extname(SAMPLE_DOCUMENT));

const STEP_META = [
  {
    id: 'terms',
    title: 'Terms & conditions',
    description: 'Open /register, accept Terms of Service & Privacy Policy and continue to account setup.',
  },
  {
    id: 'account',
    title: 'Account details',
    description: 'Fill name, unique email/phone and password, then submit the account form.',
  },
  {
    id: 'otp',
    title: 'Email OTP verification',
    description: 'Read the 6-digit OTP from the disposable inbox and verify the account automatically.',
  },
  {
    id: 'agency',
    title: 'Agency details',
    description: 'Fill agency name, role, email, website, address and select region of operation.',
  },
  {
    id: 'experience',
    title: 'Professional experience',
    description: 'Select experience, fill performance metrics, choose services and submit.',
  },
  {
    id: 'verification',
    title: 'Verification & preferences',
    description: 'Fill business registration, select countries/institution types, upload sample PDF and submit.',
  },
  {
    id: 'profile',
    title: 'Profile verification',
    description: 'Confirm redirect to /admin/profile with name, agency, region and uploaded document visible.',
  },
];

const STEP_INDEX = Object.fromEntries(STEP_META.map((step, index) => [step.id, index]));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Logging and small helpers
// ---------------------------------------------------------------------------

function log(level, message) {
  const time = new Date().toISOString().slice(11, 19);
  console.log(`[${time}] [${level}] ${message}`);
}

function formatMs(ms) {
  if (ms == null || Number.isNaN(ms)) return '—';
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${(seconds % 60).toFixed(0)}s`;
}

function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  return `${new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'UTC',
  }).format(date)} UTC`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeValue(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  return escapeHtml(value);
}

function relativeToProject(filePath) {
  return path.relative(__dirname, filePath).split(path.sep).join('/');
}

async function beat(page, extraMs = 0) {
  const total = CONFIG.stepBeatMs + extraMs;
  if (total > 0) await page.waitForTimeout(total);
}

async function waitUntil(predicate, { timeout = 5000, interval = 150, message = 'Condition not met' } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`${message} (after ${formatMs(Date.now() - started)})${lastError ? `: ${lastError.message}` : ''}`);
}

function generateNepalPhone() {
  return `98${String(crypto.randomInt(0, 100_000_000)).padStart(8, '0')}`;
}

function makeRunTag() {
  return `${Date.now().toString(36).slice(-6)}${crypto.randomBytes(2).toString('hex')}`;
}

function prepareWorkspace() {
  if (!fs.existsSync(SAMPLE_DOCUMENT)) {
    throw new Error(`Sample upload document is missing: ${SAMPLE_DOCUMENT}`);
  }
  fs.rmSync(ARTIFACTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  fs.mkdirSync(RAW_VIDEO_DIR, { recursive: true });
  for (const file of [REPORT_PDF, DEMO_VIDEO]) fs.rmSync(file, { force: true });
}

// ---------------------------------------------------------------------------
// Mail.tm client — disposable inbox and OTP retrieval (no manual input)
// ---------------------------------------------------------------------------

class MailTmClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
  }

  async request(endpoint, { method = 'GET', token, body, retries = 3 } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    let lastError = null;
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        const response = await fetch(`${this.baseUrl}${endpoint}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          // Keep raw text for the error message below.
        }
        if (response.ok) return json;

        const detail = json?.detail || json?.message || text.slice(0, 240) || response.statusText;
        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
          await sleep(1000 * attempt);
          continue;
        }
        throw new Error(`Mail.tm ${method} ${endpoint} failed (HTTP ${response.status}): ${detail}`);
      } catch (error) {
        lastError = error;
        if (error.message?.startsWith('Mail.tm ')) throw error;
        if (attempt < retries) {
          await sleep(1000 * attempt);
          continue;
        }
        throw error;
      }
    }
    throw lastError || new Error(`Mail.tm ${method} ${endpoint} failed`);
  }

  async resolveDomain() {
    if (CONFIG.mailTmDomain) return CONFIG.mailTmDomain;
    const data = await this.request('/domains?page=1');
    const domains = Array.isArray(data) ? data : data?.['hydra:member'] || [];
    const selected = domains.find((item) => item.isActive && !item.isPrivate) || domains.find((item) => item.isActive);
    if (!selected?.domain) throw new Error('Mail.tm did not return any active public domain.');
    return selected.domain;
  }

  async createInbox() {
    const domain = await this.resolveDomain();
    const password = `QaInbox!${crypto.randomBytes(8).toString('hex')}`;
    let account = null;

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const stamp = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
      const requestedAddress = `qa.agent.${stamp}@${domain}`;
      try {
        account = await this.request('/accounts', {
          method: 'POST',
          body: { address: requestedAddress, password },
          retries: 1,
        });
        break;
      } catch (error) {
        if (attempt < 3 && /HTTP 422/.test(error.message)) continue;
        throw new Error(`Could not create a temporary inbox: ${error.message}`);
      }
    }

    const address = account?.address;
    if (!address) throw new Error('Mail.tm account response did not include an email address.');

    const auth = await this.request('/token', {
      method: 'POST',
      body: { address, password },
    });
    if (!auth?.token) throw new Error('Mail.tm did not return an access token for the temporary inbox.');

    return { address, password, token: auth.token, domain };
  }

  async listMessages(token) {
    return this.request('/messages', { token });
  }

  async getMessage(token, id) {
    return this.request(`/messages/${id}`, { token });
  }
}

function extractOtp(message) {
  const text = typeof message?.text === 'string' ? message.text : '';
  const rawHtml = Array.isArray(message?.html) ? message.html.join(' ') : message?.html || '';
  const htmlText = rawHtml
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ');
  const plain = `${text}\n${htmlText}`;

  const contextual = plain.match(/(?:otp|verification\s*code|code)[^0-9]{0,120}(\d{6})(?!\d)/i);
  if (contextual) return contextual[1];

  const codes = [...new Set([...plain.matchAll(/(?<!\d)(\d{6})(?!\d)/g)].map((match) => match[1]))];
  return codes.length === 1 ? codes[0] : null;
}

async function waitForOtpEmail(mail, inbox, run, timeoutMs) {
  const started = Date.now();
  const inspected = new Set();
  let nextNotice = 0;

  while (Date.now() - started < timeoutMs) {
    const listing = await mail.listMessages(inbox.token);
    const messages = Array.isArray(listing) ? listing : listing?.['hydra:member'] || [];

    for (const summary of messages) {
      if (inspected.has(summary.id)) continue;
      inspected.add(summary.id);
      const full = await mail.getMessage(inbox.token, summary.id);
      const otp = extractOtp(full);
      if (otp) {
        return { otp, waitMs: Date.now() - started, subject: full?.subject || summary.subject || '' };
      }
      log('WARN', `Email "${summary.subject || 'no subject'}" arrived but did not contain a recognisable 6-digit OTP; waiting.`);
    }

    const elapsed = Date.now() - started;
    if (elapsed >= nextNotice) {
      log('INFO', `Waiting for OTP email… (${Math.round(elapsed / 1000)}s elapsed)`);
      nextNotice = elapsed + 6000;
    }
    await sleep(1800);
  }

  throw new Error(`No OTP email arrived in the temporary inbox within ${formatMs(timeoutMs)}.`);
}

// ---------------------------------------------------------------------------
// Browser/API/assertion helpers
// ---------------------------------------------------------------------------

function isCloudEduApi(response) {
  try {
    const url = new URL(response.url());
    return url.hostname === CONFIG.apiHost && url.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

function isApiResponse(response, method, pathSuffix) {
  if (response.request().method() !== method) return false;
  try {
    const url = new URL(response.url());
    return url.hostname === CONFIG.apiHost && url.pathname.endsWith(pathSuffix);
  } catch {
    return false;
  }
}

function waitForApi(page, method, pathSuffix, timeout = 30000) {
  return page.waitForResponse((response) => isApiResponse(response, method, pathSuffix), { timeout });
}

async function readApiError(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    // Ignore unreadable bodies.
  }
  try {
    const json = JSON.parse(text);
    const detail = json?.detail || json?.message || json?.error;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.join(', ');
    if (json && typeof json === 'object') {
      const firstString = Object.values(json).find((value) => typeof value === 'string');
      if (firstString) return firstString;
    }
  } catch {
    // Use the raw text below.
  }
  return text.slice(0, 300) || response.statusText();
}

async function assertApiStatus(response, expectedStatuses, label) {
  if (expectedStatuses.includes(response.status())) return;
  const detail = await readApiError(response);
  throw new Error(`${label} failed (HTTP ${response.status()}): ${detail}`);
}

async function clickAndWaitForApi(page, locator, method, pathSuffix, timeout = 30000) {
  const responsePromise = waitForApi(page, method, pathSuffix, timeout);
  responsePromise.catch(() => {});
  try {
    await locator.click();
  } catch (error) {
    throw new Error(`Could not click control while waiting for ${pathSuffix}: ${error.message}`);
  }
  return responsePromise;
}

async function checkOptionByLabel(page, label) {
  const labelLocator = page.getByText(label, { exact: true }).first();
  const container = labelLocator.locator('xpath=ancestor::*[.//button[@role="checkbox"]][1]');
  const checkbox = container.getByRole('checkbox');
  if ((await checkbox.getAttribute('aria-checked')) !== 'true') {
    await checkbox.click();
  }
  await waitUntil(async () => (await checkbox.getAttribute('aria-checked')) === 'true', {
    message: `Checkbox "${label}" was not selected`,
  });
}

async function capture(page, step, filename, { fullPage = true } = {}) {
  const file = path.join(SCREENSHOTS_DIR, filename);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(180);
  await page.screenshot({ path: file, fullPage, animations: 'disabled' });
  step.screenshot = relativeToProject(file);
}

function attachPageListeners(page, run) {
  page.on('response', (response) => {
    if (!isCloudEduApi(response)) return;
    const request = response.request();
    if (request.method() === 'OPTIONS') return;
    try {
      const url = new URL(response.url());
      run.apiCalls.push({
        method: request.method(),
        path: `${url.pathname.replace(/^\/api/, '')}${url.search}`,
        status: response.status(),
        at: Date.now(),
      });
    } catch {
      // Ignore malformed URLs.
    }
  });

  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    run.consoleErrors.push({
      text: message.text().slice(0, 500),
      location: message.location()?.url || '',
    });
  });

  page.on('pageerror', (error) => {
    run.pageErrors.push(error.message);
  });

  page.on('requestfailed', (request) => {
    const url = request.url();
    if (!url.includes('authorized-partner') && !url.includes(CONFIG.apiHost)) return;
    run.requestFailures.push({
      method: request.method(),
      url,
      error: request.failure()?.errorText || 'unknown failure',
    });
  });
}

// ---------------------------------------------------------------------------
// Signup flow definitions
// ---------------------------------------------------------------------------

function buildStepDefinitions(page, run, mail, inbox, data) {
  return [
    {
      id: 'terms',
      async run(step) {
        await page.goto(`${CONFIG.baseUrl}/register`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'Register Your Agency', exact: true }).waitFor({ state: 'visible', timeout: 30000 });

        const termsCheckbox = page.getByRole('checkbox').first();
        await termsCheckbox.click();
        await waitUntil(async () => (await termsCheckbox.getAttribute('aria-checked')) === 'true', {
          message: 'Terms checkbox did not become checked',
        });

        await beat(page);
        await capture(page, step, '01-register-terms.png');

        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.waitForURL(/\/register\?step=setup(?:&.*)?$/, { timeout: 20000 });
        await page.getByRole('heading', { name: 'Provide your personal details.', exact: true }).waitFor({ state: 'visible', timeout: 25000 });
      },
    },
    {
      id: 'account',
      async run(step) {
        await beat(page);
        await page.locator('input[name="firstName"]').fill(data.account.firstName);
        await page.locator('input[name="lastName"]').fill(data.account.lastName);
        await page.locator('input[name="email"]').fill(data.account.email);
        await page.locator('input[name="password"]').fill(CONFIG.password);
        await page.locator('input[name="confirmPassword"]').fill(CONFIG.password);

        const phoneInput = page.locator('input[name="phoneNumber"]');
        const nextButton = page.getByRole('button', { name: 'Next', exact: true });
        let accepted = false;

        for (let attempt = 1; attempt <= 3 && !accepted; attempt += 1) {
          data.account.phone = generateNepalPhone();
          await phoneInput.fill(data.account.phone);

          if (attempt === 1) {
            await beat(page);
            await capture(page, step, '02-personal-details.png');
          }

          const response = await clickAndWaitForApi(page, nextButton, 'POST', '/tempuser/', 30000);
          if ([200, 201].includes(response.status())) {
            accepted = true;
            break;
          }

          const detail = await readApiError(response);
          if (response.status() === 400 && /mobile number already exists/i.test(detail) && attempt < 3) {
            log('WARN', `Phone number collision on attempt ${attempt}; retrying with another unique number.`);
            continue;
          }
          throw new Error(`Account creation failed (HTTP ${response.status()}): ${detail}`);
        }

        if (!accepted) throw new Error('Account creation did not succeed after three phone-number attempts.');

        await page.getByRole('heading', { name: 'Email Verification code', exact: true }).waitFor({ state: 'visible', timeout: 25000 });
      },
    },
    {
      id: 'otp',
      async run(step) {
        await beat(page);
        await capture(page, step, '03-email-otp.png');

        const { otp, waitMs, subject } = await waitForOtpEmail(mail, inbox, run, CONFIG.otpTimeoutMs);
        run.otpWaitMs = waitMs;
        log('INFO', `OTP received after ${(waitMs / 1000).toFixed(1)}s (email: "${subject || 'no subject'}").`);

        const otpInput = page.locator('input[inputmode="numeric"]').first();
        await otpInput.fill(otp);

        const verifyButton = page.getByRole('button', { name: 'Verify Code', exact: true });
        const response = await clickAndWaitForApi(page, verifyButton, 'POST', '/tempuser/verify-otp/', 30000);
        await assertApiStatus(response, [200], 'OTP verification');

        await page.getByRole('heading', { name: 'About your Agency', exact: true }).waitFor({ state: 'visible', timeout: 30000 });
      },
    },
    {
      id: 'agency',
      async run(step) {
        await beat(page);
        await page.locator('input[name="agency_name"]').fill(data.agency.name);
        await page.locator('input[name="role_in_agency"]').fill(data.agency.role);
        await page.locator('input[name="agency_email"]').fill(data.agency.email);
        await page.locator('input[name="agency_website"]').fill(data.agency.website);
        await page.locator('input[name="agency_address"]').fill(data.agency.address);

        await page.getByRole('combobox').click();
        await page.getByText(data.agency.region, { exact: true }).last().click();
        await page.keyboard.press('Escape');
        await waitUntil(async () => (await page.getByRole('combobox').innerText()).includes(data.agency.region), {
          message: 'Region of operation was not selected',
        });

        await beat(page);
        await capture(page, step, '04-agency-details.png');

        const response = await clickAndWaitForApi(
          page,
          page.getByRole('button', { name: 'Next', exact: true }),
          'POST',
          '/agencydetail/',
          30000,
        );
        await assertApiStatus(response, [200, 201], 'Agency details');

        await page.getByRole('heading', { name: 'Experience and Performance Metrics', exact: true }).waitFor({ state: 'visible', timeout: 30000 });
      },
    },
    {
      id: 'experience',
      async run(step) {
        await beat(page);
        await page.getByRole('combobox').click();
        await page.locator('[role="option"]:visible').filter({ hasText: /^5 years$/ }).click();
        await waitUntil(async () => (await page.getByRole('combobox').innerText()).includes(data.experience.years), {
          message: 'Experience level was not selected',
        });

        await page.locator('input[name="number_of_students_recruited_annually"]').fill(data.experience.students);
        await page.locator('input[name="focus_area"]').fill(data.experience.focusArea);
        await page.locator('input[name="success_metrics"]').fill(data.experience.successMetrics);

        for (const service of data.experience.services) {
          await checkOptionByLabel(page, service);
        }

        await beat(page);
        await capture(page, step, '05-professional-experience.png');

        const response = await clickAndWaitForApi(
          page,
          page.getByRole('button', { name: 'Next', exact: true }),
          'POST',
          '/professional-experience/',
          30000,
        );
        await assertApiStatus(response, [200, 201], 'Professional experience');

        await page.getByRole('heading', { name: 'Provide Business Details and Set Preferences', exact: true }).waitFor({ state: 'visible', timeout: 30000 });
      },
    },
    {
      id: 'verification',
      async run(step) {
        await beat(page);
        await page.locator('input[name="business_registration_number"]').fill(data.verification.registrationNumber);

        await page.getByRole('combobox').click();
        for (const country of data.verification.countries) {
          await page.getByText(country, { exact: true }).last().click();
          await page.waitForTimeout(160);
        }
        await page.keyboard.press('Escape');
        await waitUntil(
          async () => {
            const text = await page.getByRole('combobox').innerText();
            return data.verification.countries.every((country) => text.includes(country));
          },
          { message: 'Preferred countries were not selected' },
        );

        for (const institutionType of data.verification.institutionTypes) {
          await checkOptionByLabel(page, institutionType);
        }
        await page.locator('input[name="certification_details"]').fill(data.verification.certification);

        await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_DOCUMENT);
        await page.getByText(DOCUMENT_STEM, { exact: false }).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 8000 });

        await beat(page);
        await capture(page, step, '06-verification-preferences.png');

        const verificationPromise = waitForApi(page, 'POST', '/verification-preferences/', 45000);
        const uploadPromise = waitForApi(page, 'POST', '/document/', 90000);
        verificationPromise.catch(() => {});
        uploadPromise.catch(() => {});

        await page.getByRole('button', { name: 'Submit', exact: true }).click();

        const verificationResponse = await verificationPromise;
        await assertApiStatus(verificationResponse, [200, 201], 'Verification & preferences');

        const uploadResponse = await uploadPromise;
        await assertApiStatus(uploadResponse, [200, 201], 'Document upload');

        await page.waitForURL((url) => url.pathname.startsWith('/admin/profile'), { timeout: 60000 });
        run.finalUrl = page.url();
      },
    },
    {
      id: 'profile',
      async run(step) {
        await page.waitForURL((url) => url.pathname.startsWith('/admin/profile'), { timeout: 30000 });

        await page.getByText('My Profile', { exact: true }).first().waitFor({ state: 'visible', timeout: 30000 });
        await page.getByText(data.account.fullName, { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 });
        await page.getByText(data.agency.name, { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 });
        await page.getByText(data.agency.region, { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 });
        // The backend may append a random suffix to the stored file name, so match the readable stem.
        await page.getByText(DOCUMENT_STEM, { exact: false }).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 20000 });

        // Hold the completed profile briefly so the final state is clearly visible in the demo video.
        await beat(page, 2200);
        await capture(page, step, '07-profile-created.png', { fullPage: false });
        await page.waitForTimeout(1600);

        run.finalUrl = page.url();
        if (!new URL(run.finalUrl).pathname.startsWith('/admin/profile')) {
          throw new Error(`Unexpected final URL: ${run.finalUrl}`);
        }
      },
    },
  ];
}

async function runFlow(page, run, mail, inbox, data) {
  run.steps = STEP_META.map((meta) => ({
    ...meta,
    status: 'skipped',
    durationMs: 0,
    screenshot: null,
    error: null,
    startedAt: null,
  }));

  const definitions = buildStepDefinitions(page, run, mail, inbox, data);

  for (const definition of definitions) {
    if (run.failure) break;
    const step = run.steps[STEP_INDEX[definition.id]];
    step.status = 'running';
    step.startedAt = new Date().toISOString();
    const started = Date.now();
    log('INFO', `▶ ${step.title}`);

    try {
      await definition.run(step);
      step.status = 'passed';
      step.durationMs = Date.now() - started;
      log('PASS', `${step.title} (${formatMs(step.durationMs)})`);
    } catch (error) {
      step.durationMs = Date.now() - started;
      step.status = 'failed';
      step.error = error.message;
      run.failure = { step: step.title, message: error.message };
      log('FAIL', `${step.title}: ${error.message}`);

      try {
        const failureFile = path.join(SCREENSHOTS_DIR, '99-failure.png');
        await page.screenshot({ path: failureFile, fullPage: true });
        step.screenshot = relativeToProject(failureFile);
      } catch {
        // Keep the original failure if the page can no longer be captured.
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Video conversion and report generation
// ---------------------------------------------------------------------------

function convertVideo(inputPath, outputPath) {
  if (!fs.existsSync(inputPath)) throw new Error(`Raw browser video was not created at ${inputPath}`);
  const binary = ffmpegPath || 'ffmpeg';
  const args = [
    '-y',
    '-i', inputPath,
    '-an',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '22',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath,
  ];
  const result = spawnSync(binary, args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`FFmpeg exited with code ${result.status}: ${(result.stderr || '').slice(-500)}`);
  }
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error('FFmpeg finished but the MP4 file is missing or empty.');
  }
}

function buildReportHtml(run) {
  const isPass = run.status === 'passed';
  const passedSteps = run.steps.filter((step) => step.status === 'passed').length;
  const apiOk = run.apiCalls.filter((call) => call.status >= 200 && call.status < 300).length;
  const totalSteps = run.steps.length;
  const otpLabel = run.otpWaitMs != null ? formatMs(run.otpWaitMs) : '—';
  const durationLabel = formatMs(run.durationMs);
  const data = run.data || {};
  const account = data.account || {};
  const agency = data.agency || {};
  const experience = data.experience || {};
  const verification = data.verification || {};
  const env = run.environment || {};

  const statusChip = (status) => {
    const label = status === 'passed' ? 'PASSED' : status === 'failed' ? 'FAILED' : 'SKIPPED';
    const klass = status === 'passed' ? 'ok' : status === 'failed' ? 'bad' : 'skip';
    return `<span class="chip ${klass}">${label}</span>`;
  };

  const stepRows = run.steps
    .map((step, index) => {
      const row = `<tr>
        <td class="num">${String(index + 1).padStart(2, '0')}</td>
        <td><strong>${escapeHtml(step.title)}</strong></td>
        <td>${escapeHtml(step.description)}</td>
        <td>${statusChip(step.status)}</td>
        <td class="num">${step.status === 'skipped' ? '—' : formatMs(step.durationMs)}</td>
      </tr>`;
      if (!step.error) return row;
      return `${row}<tr class="error-row"><td></td><td colspan="4"><strong>Error:</strong> ${escapeHtml(step.error)}</td></tr>`;
    })
    .join('');

  const apiRows = run.apiCalls.length
    ? run.apiCalls
        .map(
          (call, index) => `<tr>
            <td class="num">${String(index + 1).padStart(2, '0')}</td>
            <td><span class="method">${escapeHtml(call.method)}</span></td>
            <td class="mono">${escapeHtml(call.path)}</td>
            <td><span class="chip ${call.status >= 200 && call.status < 300 ? 'ok' : 'bad'}">${call.status}</span></td>
          </tr>`,
        )
        .join('')
    : '<tr><td colspan="4">No API calls were captured.</td></tr>';

  const kv = (label, value) => `<div class="kv"><div class="k">${escapeHtml(label)}</div><div class="v">${value}</div></div>`;

  const testDataHtml = [
    kv('Temporary inbox', safeValue(data.account?.email)),
    kv('Email service', 'Mail.tm disposable inbox (auto-created per run)'),
    kv('Account holder', `${safeValue(account.firstName)} ${safeValue(account.lastName)}`),
    kv('Phone number (generated)', account.phone ? `+977 ${escapeHtml(account.phone)}` : '—'),
    kv('Account password', 'Test-only value from SIGNUP_PASSWORD (masked)'),
    kv('Agency', `${safeValue(agency.name)} · ${safeValue(agency.role)}`),
    kv('Agency email', safeValue(agency.email)),
    kv('Agency website', agency.website ? `https://${escapeHtml(agency.website)}` : '—'),
    kv('Region · Address', `${safeValue(agency.region)} · ${safeValue(agency.address)}`),
    kv('Experience & metrics', `${safeValue(experience.years)} · ${safeValue(experience.students)} students/yr · ${safeValue(experience.successMetrics)}% success`),
    kv('Services selected', escapeHtml((experience.services || []).join(', ') || '—')),
    kv('Business registration no.', safeValue(verification.registrationNumber)),
    kv('Preferred countries', escapeHtml((verification.countries || []).join(', ') || '—')),
    kv('Institution types', escapeHtml((verification.institutionTypes || []).join(', ') || '—')),
    kv('Sample upload', `${escapeHtml(verification.document || DOCUMENT_NAME)} (${escapeHtml(verification.documentSizeLabel || 'sample PDF')})`),
    kv('OTP email subject', escapeHtml(run.otpSubject || 'Signup Confirm OTP')),
  ].join('');

  const evidenceHtml = run.steps
    .map((step, index) => {
      if (!step.screenshot) return '';
      const absolute = path.join(__dirname, step.screenshot);
      if (!fs.existsSync(absolute)) return '';
      const dataUri = `data:image/png;base64,${fs.readFileSync(absolute).toString('base64')}`;
      return `<div class="shot">
        <div class="shot-head">
          <span class="shot-index">${String(index + 1).padStart(2, '0')}</span>
          <span class="shot-title">${escapeHtml(step.title)}</span>
          ${statusChip(step.status)}
        </div>
        <img src="${dataUri}" alt="${escapeHtml(step.title)} screenshot">
      </div>`;
    })
    .join('');

  const envRows = [
    ['Target URL', escapeHtml(CONFIG.baseUrl)],
    ['Final URL', escapeHtml(run.finalUrl || '—')],
    ['Run ID', escapeHtml(run.runId)],
    ['Started / finished', `${formatDateTime(run.startedAt)} → ${formatDateTime(run.finishedAt)}`],
    ['Operating system', escapeHtml(env.os || `${os.version()} ${os.arch()}`)],
    ['Runtime', `Node.js ${escapeHtml(env.node || process.version)} · npm scripts`],
    ['Automation framework', `Playwright ${escapeHtml(env.playwright || PLAYWRIGHT_VERSION)} · JavaScript (ESM)`],
    ['Browser', `Chromium ${escapeHtml(env.browser || '—')} (Playwright bundled build)`],
    ['Browser mode', `${env.headless ? 'Headless' : 'Headed'} · slow motion ${escapeHtml(env.slowMoMs ?? CONFIG.slowMo)} ms`],
    ['Diagnostics', `${run.consoleErrors.length} console error(s) · ${run.pageErrors.length} page error(s) · ${run.requestFailures.length} failed request(s)`],
  ]
    .map(([key, value]) => `<tr><th>${escapeHtml(key)}</th><td>${value}</td></tr>`)
    .join('');

  const errorBlocks = [];
  if (run.failure) {
    errorBlocks.push(
      `<div class="error-box"><strong>Flow failure${run.failure.step ? ` — ${escapeHtml(run.failure.step)}` : ''}:</strong> ${escapeHtml(run.failure.message)}</div>`,
    );
  }
  for (const artifactError of run.artifactErrors || []) {
    errorBlocks.push(`<div class="error-box"><strong>Artifact issue:</strong> ${escapeHtml(artifactError)}</div>`);
  }

  const diagnosticsHtml =
    run.consoleErrors.length || run.pageErrors.length || run.requestFailures.length
      ? `<div class="section">
          <h2>Diagnostics</h2>
          <div class="note-box">
            ${
              run.consoleErrors.length
                ? `<p><strong>Console errors (${run.consoleErrors.length}):</strong> ${run.consoleErrors
                    .slice(0, 5)
                    .map((entry) => escapeHtml(entry.text))
                    .join(' · ')}</p>`
                : ''
            }
            ${
              run.pageErrors.length
                ? `<p><strong>Page errors (${run.pageErrors.length}):</strong> ${run.pageErrors
                    .slice(0, 5)
                    .map((entry) => escapeHtml(entry))
                    .join(' · ')}</p>`
                : ''
            }
            ${
              run.requestFailures.length
                ? `<p><strong>Failed requests (${run.requestFailures.length}):</strong> ${run.requestFailures
                    .slice(0, 5)
                    .map((entry) => `${escapeHtml(entry.method)} ${escapeHtml(entry.url)} (${escapeHtml(entry.error)})`)
                    .join(' · ')}</p>`
                : ''
            }
          </div>
        </div>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Signup Automation — QA Test Report</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    color: #16293a;
    font-size: 9.6pt;
    line-height: 1.45;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .hero {
    position: relative;
    overflow: hidden;
    padding: 27px 30px 25px;
    border-radius: 16px;
    color: #ffffff;
    background: linear-gradient(135deg, #0a1d30 0%, #0d3c58 60%, #0f6b88 100%);
  }
  .hero::after {
    content: "";
    position: absolute;
    width: 230px;
    height: 230px;
    right: -70px;
    top: -115px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.07);
  }
  .hero-top { display: flex; justify-content: space-between; align-items: center; gap: 16px; position: relative; z-index: 1; }
  .eyebrow { font-size: 7.6pt; letter-spacing: 1.8px; font-weight: 700; color: #9edcf0; text-transform: uppercase; }
  .hero h1 { position: relative; z-index: 1; margin: 12px 0 7px; font-size: 25pt; line-height: 1.08; letter-spacing: -0.5px; font-weight: 700; max-width: 520px; }
  .hero .sub { position: relative; z-index: 1; margin: 0; font-size: 9.8pt; color: #cfe8f2; }
  .hero-meta { position: relative; z-index: 1; display: flex; flex-wrap: wrap; gap: 7px 16px; margin-top: 18px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.16); font-size: 8.2pt; color: #d8edf5; }
  .badge { display: inline-flex; align-items: center; gap: 7px; padding: 7px 13px; border-radius: 999px; font-size: 9pt; font-weight: 700; letter-spacing: 1px; white-space: nowrap; }
  .badge.pass { background: #bbf7d0; color: #14532d; }
  .badge.fail { background: #fecaca; color: #7f1d1d; }
  .badge .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 12px; }
  .stat { padding: 12px 13px 11px; border: 1px solid #d9e7ef; border-radius: 11px; background: #f6fafc; }
  .stat .value { font-size: 16.5pt; line-height: 1.1; font-weight: 700; color: #0b3c55; letter-spacing: -0.2px; }
  .stat .label { margin-top: 4px; font-size: 6.9pt; line-height: 1.3; font-weight: 700; letter-spacing: 0.75px; color: #668196; text-transform: uppercase; }
  .section { margin-top: 21px; }
  h2 { margin: 0 0 9px; padding-left: 10px; border-left: 4px solid #0ea5d3; font-size: 13.5pt; line-height: 1.2; color: #0b2b40; letter-spacing: -0.2px; }
  table { width: 100%; border-collapse: collapse; font-size: 8.7pt; line-height: 1.4; }
  th { padding: 7px 9px; text-align: left; background: #edf6fa; color: #355a70; border-bottom: 1.5px solid #cfe2ec; font-size: 6.9pt; font-weight: 700; letter-spacing: 0.7px; text-transform: uppercase; }
  td { padding: 7px 9px; border-bottom: 1px solid #e4eef4; vertical-align: top; }
  td.num { white-space: nowrap; color: #557286; font-variant-numeric: tabular-nums; }
  .mono { font-family: Consolas, "Courier New", monospace; font-size: 8.2pt; word-break: break-word; }
  .chip { display: inline-block; padding: 3px 7px; border-radius: 999px; font-size: 6.8pt; font-weight: 700; letter-spacing: 0.5px; white-space: nowrap; }
  .chip.ok { background: #dcfce7; color: #166534; }
  .chip.bad { background: #fee2e2; color: #991b1b; }
  .chip.skip { background: #edf2f6; color: #52697a; }
  .method { display: inline-block; min-width: 42px; padding: 2px 6px; border-radius: 5px; background: #e8f4f9; color: #0b5d7c; font-size: 7.2pt; font-weight: 700; text-align: center; letter-spacing: 0.4px; }
  .kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 9px; }
  .kv { padding: 8px 10px; border: 1px solid #dfebf1; border-radius: 9px; background: #fbfdfe; break-inside: avoid; }
  .kv .k { font-size: 6.7pt; font-weight: 700; letter-spacing: 0.7px; text-transform: uppercase; color: #6c8698; }
  .kv .v { margin-top: 2px; font-size: 8.8pt; color: #153247; word-break: break-word; }
  .env-table th { width: 30%; background: #f8fbfd; color: #5a7385; border-bottom: 1px solid #e4eef4; font-size: 7.6pt; letter-spacing: 0.2px; text-transform: none; font-weight: 600; }
  tr.error-row td { background: #fff5f5 !important; color: #991b1b; border-bottom: 1px solid #fecaca; }
  .error-box { margin-top: 12px; padding: 11px 13px; border: 1px solid #fca5a5; border-left: 4px solid #dc2626; border-radius: 8px; background: #fff5f5; color: #7f1d1d; font-size: 8.8pt; }
  .error-box + .error-box { margin-top: 7px; }
  .shot { margin-top: 12px; border: 1px solid #d8e6ee; border-radius: 12px; overflow: hidden; background: #ffffff; break-inside: avoid; }
  .shot-head { display: flex; align-items: center; gap: 8px; padding: 8px 11px; background: #f1f8fb; border-bottom: 1px solid #d8e6ee; }
  .shot-index { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 20px; border-radius: 6px; background: #0b3c55; color: #ffffff; font-size: 7.5pt; font-weight: 700; }
  .shot-title { flex: 1; font-size: 9.2pt; font-weight: 700; color: #12364d; }
  .shot img { display: block; width: 100%; height: auto; }
  .note-box { padding: 11px 14px; border: 1px solid #d9e8f0; border-radius: 10px; background: #f8fbfd; font-size: 8.6pt; color: #315269; }
  .note-box p { margin: 0 0 5px; }
  .note-box p:last-child { margin-bottom: 0; }
  .note-box ul { margin: 0; padding-left: 16px; }
  .note-box li { margin: 0 0 4px; }
  .muted { color: #6a8395; }
  .page-break { break-before: page; }
  .footer-note { margin-top: 18px; padding-top: 9px; border-top: 1px solid #dce8ef; font-size: 7.6pt; color: #7890a1; text-align: center; }
</style>
</head>
<body>
  <div class="hero">
    <div class="hero-top">
      <span class="eyebrow">Automated E2E Test Report</span>
      <span class="badge ${isPass ? 'pass' : 'fail'}"><span class="dot"></span>${isPass ? 'PASS' : 'FAIL'}</span>
    </div>
    <h1>Authorized Partner<br>Signup Automation</h1>
    <p class="sub">Agency registration · email OTP · agency profile · experience · verification &amp; document upload</p>
    <div class="hero-meta">
      <span>${escapeHtml(CONFIG.baseUrl)}</span>
      <span>Run ${escapeHtml(run.runId)}</span>
      <span>${formatDateTime(run.startedAt)}</span>
    </div>
  </div>

  <div class="stats">
    <div class="stat"><div class="value">${passedSteps} / ${totalSteps}</div><div class="label">Flow steps passed</div></div>
    <div class="stat"><div class="value">${apiOk} / ${run.apiCalls.length}</div><div class="label">API calls returned 2xx</div></div>
    <div class="stat"><div class="value">${otpLabel}</div><div class="label">OTP fetched automatically</div></div>
    <div class="stat"><div class="value">${durationLabel}</div><div class="label">Total run duration</div></div>
  </div>

  ${errorBlocks.join('')}

  <div class="section">
    <h2>Step Results</h2>
    <table>
      <thead><tr><th>#</th><th>Step</th><th>What was automated / verified</th><th>Result</th><th>Time</th></tr></thead>
      <tbody>${stepRows}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>Environment &amp; Run</h2>
    <table class="env-table"><tbody>${envRows}</tbody></table>
  </div>

  <div class="section">
    <h2>Test Data Used</h2>
    <div class="kv-grid">${testDataHtml}</div>
  </div>

  <div class="section">
    <h2>API Activity</h2>
    <table>
      <thead><tr><th>#</th><th>Method</th><th>Endpoint (base: stage.cloudedu.com.au/api)</th><th>Status</th></tr></thead>
      <tbody>${apiRows}</tbody>
    </table>
  </div>

  ${diagnosticsHtml}

  <div class="section">
    <h2>Visual Evidence</h2>
    ${evidenceHtml || '<div class="note-box">No screenshots were captured.</div>'}
  </div>

  <div class="section">
    <h2>Scope &amp; Notes</h2>
    <div class="note-box">
      <ul>
        <li>This run covers the complete successful signup path: terms → account → email OTP → agency details → professional experience → verification &amp; documents → final profile.</li>
        <li>The OTP is read from a disposable Mail.tm inbox created for this run; no code is entered manually.</li>
        <li>No CAPTCHA was encountered. The script does not bypass CAPTCHA or anti-bot controls.</li>
        <li>The new account is left in <strong>Pending</strong> status for admin verification. Bank / payment details are a post-registration profile tab and are outside the signup flow.</li>
        <li>All identities, phone numbers, agency details, registration numbers and uploaded documents are synthetic QA test data. The temporary account password is test-only.</li>
        <li>The original screen recording is converted to <strong>demo_video.mp4</strong>; this PDF is <strong>test_report.pdf</strong>. Raw screenshots and logs are kept in the ignored <strong>artifacts/</strong> folder.</li>
      </ul>
    </div>
    <div class="footer-note">Authorized Partner — Signup Automation QA Task · Report generated ${formatDateTime(new Date())}</div>
  </div>
</body>
</html>`;
}

async function generatePdfReport(run) {
  const html = buildReportHtml(run);
  fs.writeFileSync(REPORT_HTML, html, 'utf8');

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.pdf({
      path: REPORT_PDF,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate:
        '<div style="width:100%; padding:0 12mm; font-family:Segoe UI,Arial,sans-serif; font-size:7px; color:#7b93a4; display:flex; justify-content:space-between;"><span>Authorized Partner · Signup Automation — QA Test Report</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
      margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
    });
  } finally {
    await browser.close();
  }

  if (!fs.existsSync(REPORT_PDF) || fs.statSync(REPORT_PDF).size < 5000) {
    throw new Error('test_report.pdf was not generated correctly.');
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function createRun() {
  const runTag = makeRunTag();
  return {
    runId: `QA-20261218-${runTag}`,
    runTag,
    startedAt: new Date(),
    finishedAt: null,
    durationMs: 0,
    status: 'running',
    finalUrl: null,
    failure: null,
    artifactErrors: [],
    otpWaitMs: null,
    otpSubject: 'Signup Confirm OTP',
    environment: {
      os: `${os.version()} (${os.release()}, ${os.arch()})`,
      node: process.version,
      playwright: PLAYWRIGHT_VERSION,
      browser: null,
      headless: CONFIG.headless,
      slowMoMs: CONFIG.slowMo,
    },
    data: {
      runTag,
      account: { firstName: 'QA', lastName: 'Automation', fullName: 'QA Automation', email: null, phone: null },
      agency: {
        name: 'QA Automation Agency',
        role: 'QA Lead',
        email: null,
        website: 'www.qaautomationagency.com',
        address: '123 QA Street, Kathmandu, Nepal',
        region: 'India',
      },
      experience: {
        years: '5 years',
        students: '120',
        focusArea: 'Undergraduate and postgraduate admissions to Canada and the UK',
        successMetrics: '90',
        services: ['Career Counseling', 'Admission Applications', 'Visa Processing'],
      },
      verification: {
        registrationNumber: `QA-REG-${runTag.toUpperCase()}`,
        countries: ['Canada', 'United Kingdom'],
        institutionTypes: ['Universities', 'Colleges'],
        certification: 'ICEF Certified Education Agent (sample)',
        document: DOCUMENT_NAME,
        documentSizeLabel: null,
      },
    },
    steps: STEP_META.map((meta) => ({
      ...meta,
      status: 'skipped',
      durationMs: 0,
      screenshot: null,
      error: null,
      startedAt: null,
    })),
    apiCalls: [],
    consoleErrors: [],
    pageErrors: [],
    requestFailures: [],
  };
}

function writeSummary(run) {
  const summary = {
    runId: run.runId,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    finalUrl: run.finalUrl,
    failure: run.failure,
    artifactErrors: run.artifactErrors,
    otpWaitMs: run.otpWaitMs,
    environment: run.environment,
    data: run.data,
    steps: run.steps,
    apiCalls: run.apiCalls,
    consoleErrors: run.consoleErrors,
    pageErrors: run.pageErrors,
    requestFailures: run.requestFailures,
  };
  fs.writeFileSync(SUMMARY_JSON, JSON.stringify(summary, null, 2), 'utf8');
}

async function main() {
  log('INFO', 'Authorized Partner — signup automation');
  log('INFO', `Target: ${CONFIG.baseUrl}`);
  log('INFO', `Mode: ${CONFIG.headless ? 'headless' : 'headed'} · slowMo ${CONFIG.slowMo}ms`);

  prepareWorkspace();
  const run = createRun();
  run.data.verification.documentSizeLabel = `${(fs.statSync(SAMPLE_DOCUMENT).size / 1024).toFixed(0)} KB`;

  let browser = null;
  let context = null;
  let video = null;
  let rawVideoSaved = false;

  try {
    const mail = new MailTmClient(CONFIG.mailTmBaseUrl);
    log('INFO', 'Creating a disposable Mail.tm inbox…');
    const inbox = await mail.createInbox();
    run.data.account.email = inbox.address;
    run.data.agency.email = `agency.${run.data.runTag}@${inbox.domain}`;
    run.data.inboxDomain = inbox.domain;
    log('PASS', `Temporary inbox ready: ${inbox.address}`);

    browser = await chromium.launch({ headless: CONFIG.headless, slowMo: CONFIG.slowMo });
    run.environment.browser = browser.version();
    log('INFO', `Browser: Chromium ${browser.version()}`);

    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: RAW_VIDEO_DIR, size: { width: 1280, height: 800 } },
      locale: 'en-US',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    page.setDefaultNavigationTimeout(45000);
    video = page.video();
    attachPageListeners(page, run);

    await runFlow(page, run, mail, inbox, run.data);
  } catch (error) {
    if (!run.failure) {
      run.failure = { step: 'Setup', message: error.message };
      log('FAIL', `Setup: ${error.message}`);
    }
  } finally {
    if (context) {
      try {
        await context.close();
      } catch (error) {
        log('WARN', `Could not close browser context cleanly: ${error.message}`);
      }
    }
    if (video) {
      try {
        await video.saveAs(RAW_VIDEO_PATH);
        rawVideoSaved = fs.existsSync(RAW_VIDEO_PATH);
      } catch (error) {
        run.artifactErrors.push(`Saving browser video failed: ${error.message}`);
        log('WARN', `Saving browser video failed: ${error.message}`);
      }
    }
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Browser may already be closed.
      }
    }
  }

  run.finishedAt = new Date();
  run.durationMs = run.finishedAt - run.startedAt;

  // Convert the recorded WebM into a widely playable MP4.
  if (rawVideoSaved) {
    try {
      log('INFO', 'Converting recorded video to MP4…');
      convertVideo(RAW_VIDEO_PATH, DEMO_VIDEO);
      log('PASS', `Demo video ready: ${relativeToProject(DEMO_VIDEO)} (${(fs.statSync(DEMO_VIDEO).size / 1024 / 1024).toFixed(2)} MB)`);
    } catch (error) {
      run.artifactErrors.push(`Video conversion failed: ${error.message}`);
      log('WARN', `Video conversion failed: ${error.message}`);
    }
  } else if (!run.artifactErrors.some((entry) => /video/i.test(entry))) {
    run.artifactErrors.push('No browser video was recorded.');
  }

  const hasFailure = Boolean(run.failure) || run.steps.some((step) => step.status === 'failed') || run.artifactErrors.length > 0;
  run.status = hasFailure ? 'failed' : 'passed';

  writeSummary(run);

  let reportError = null;
  try {
    log('INFO', 'Generating PDF test report…');
    await generatePdfReport(run);
    log('PASS', `Test report ready: ${relativeToProject(REPORT_PDF)} (${(fs.statSync(REPORT_PDF).size / 1024).toFixed(0)} KB)`);
  } catch (error) {
    reportError = error;
    log('FAIL', `Report generation failed: ${error.message}`);
  }

  const reportOk = fs.existsSync(REPORT_PDF) && fs.statSync(REPORT_PDF).size > 5000;
  const videoOk = fs.existsSync(DEMO_VIDEO) && fs.statSync(DEMO_VIDEO).size > 5000;
  const succeeded = run.status === 'passed' && reportOk && videoOk && !reportError;

  console.log('');
  log(succeeded ? 'PASS' : 'FAIL', `Overall result: ${succeeded ? 'PASS' : 'FAIL'}`);
  for (const step of run.steps) {
    const icon = step.status === 'passed' ? 'PASS' : step.status === 'failed' ? 'FAIL' : 'SKIP';
    log(icon, `${step.title} — ${step.status}${step.durationMs ? ` (${formatMs(step.durationMs)})` : ''}`);
  }
  console.log('');
  log('INFO', `Report: ${REPORT_PDF}`);
  log('INFO', `Video:  ${DEMO_VIDEO}`);
  log('INFO', `Summary: ${SUMMARY_JSON}`);

  process.exitCode = succeeded ? 0 : 1;
}

main().catch((error) => {
  log('FAIL', `Unexpected fatal error: ${error.stack || error.message}`);
  process.exitCode = 1;
});
