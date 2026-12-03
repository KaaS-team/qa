// Needs Chromium, so it is not part of `npm run check`. Run it with `npm run e2e`.
// Drives the fixture app in a real browser and saves a screenshot of each step to SCREENS_DIR for CI to upload.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { SCREENS_DIR, serveFixtureApp } from '../fixtures/serve.ts';

const out = join(new URL('../..', import.meta.url).pathname, SCREENS_DIR);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

test('the contact form submits in Chromium, with a screenshot of each step', async () => {
  mkdirSync(out, { recursive: true });
  const { url, server } = await serveFixtureApp();
  const executablePath = process.env.KAAS_QA_CHROMIUM;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const shot = async (name: string) => {
    const path = join(out, `${name}.png`);
    await page.screenshot({ path, fullPage: true });
    assert.deepEqual(readFileSync(path).subarray(0, 4), PNG, `${name}.png is not a PNG`);
  };
  try {
    await page.goto(url);
    await shot('01-home');
    await page.getByRole('link', { name: 'Contact us' }).click({ timeout: 5000 });
    await page.getByLabel('Your name', { exact: true }).fill('Ada', { timeout: 5000 });
    await page.getByLabel('Message', { exact: true }).fill('Hello from CI', { timeout: 5000 });
    await shot('02-contact-filled');
    await page.getByRole('button', { name: 'Send' }).click({ timeout: 5000 });
    await page.getByRole('status').waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole('status').textContent(), 'Thanks, Ada');
    await shot('03-contact-sent');
  } catch (e) {
    // The page the test stopped on, so the artifact shows what broke.
    await shot('failed').catch(() => {});
    throw e;
  } finally {
    await browser.close();
    server.close();
  }
});
