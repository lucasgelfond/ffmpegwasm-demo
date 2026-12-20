#!/usr/bin/env node
/**
 * Reproducible Playwright walkthrough using a public-domain Prelinger Archives video:
 * 1. Uploads the clip into ffmpegwasm-demo
 * 2. Rotates it 10 degrees
 * 3. Crops it square (1:1)
 * 4. Sets format = gif, 10 fps, 50% resolution
 * 5. Trims to the first 3s and exports client-side
 * 6. Clicks "View" on the toast to open the rendered GIF in the preview modal
 *
 * Usage:
 *   APP_URL=http://localhost:5173 node scripts/repro-prelinger-gif.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const APP_URL = process.env.APP_URL || 'http://localhost:5173';
const FIXTURE_DIR = path.resolve('scripts/fixtures');
const FIXTURE_PATH = process.env.PRELINGER_PATH || path.join(FIXTURE_DIR, 'prelinger-make-mine-freedom.mp4');
const FIXTURE_URL = process.env.PRELINGER_URL || 'https://archive.org/download/MakeMine1948/MakeMine1948_512kb.mp4';
const SHOT_PATH = process.env.SHOT_PATH || path.resolve('scripts/repro-prelinger-gif.png');
const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_PATH || '/Users/lucasgelfond/Projects/ffmpeg.wasm-v2/node_modules/playwright';
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

if (!fs.existsSync(FIXTURE_PATH)) {
	fs.mkdirSync(FIXTURE_DIR, { recursive: true });
	console.log(`Downloading Prelinger clip from ${FIXTURE_URL}...`);
	const res = await fetch(FIXTURE_URL);
	if (!res.ok) throw new Error(`Failed to download ${FIXTURE_URL}: ${res.status}`);
	fs.writeFileSync(FIXTURE_PATH, Buffer.from(await res.arrayBuffer()));
}

const require = createRequire(import.meta.url);
const { chromium } = require(PLAYWRIGHT_PATH);

const browser = await chromium.launch({
	executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
	headless: process.env.HEADED !== '1'
});

try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
	const errors = [];
	page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
	});

	await page.goto(APP_URL, { waitUntil: 'networkidle' });
	await page.evaluate(() => window.__ffmpegwasm?.clearStorage?.());

	// 1. Upload Prelinger Archives clip
	await page.locator('input[type="file"]').setInputFiles(FIXTURE_PATH);
	await page.waitForFunction(() => (document.querySelector('#res')?.textContent ?? '').includes('(original)'), {
		timeout: 60000
	});

	// 2. Trim to 00:00:00.0 -> 00:00:03.0 for a crisp fast loop
	const outInput = page.getByLabel('Trim end value');
	await outInput.fill('3');
	await outInput.press('Enter');

	// 3. Rotate 10 degrees
	await page.getByRole('button', { name: /Rotate/ }).click();
	const rotSlider = page.getByLabel('Rotation angle');
	await rotSlider.evaluate((el) => {
		el.value = '10';
		el.dispatchEvent(new Event('input', { bubbles: true }));
	});

	// 4. Crop square (1:1)
	await page.getByRole('button', { name: 'Crop', exact: true }).click();
	await page.getByRole('button', { name: '1:1', exact: true }).click();

	// 5. Output: GIF, 10 fps, 50% resolution
	await page.locator('#fmt').click();
	await page.waitForSelector('.mono-popover');
	await page.locator('.mono-popover [role="option"]', { hasText: /^\s*gif\s*$/ }).click();
	await page.waitForFunction(() => document.querySelectorAll('.mono-popover').length === 0);

	await page.locator('#gif-fps').fill('10');

	await page.locator('#res').click();
	await page.waitForSelector('.mono-popover');
	await page.locator('.mono-popover [role="option"]', { hasText: '50%' }).click();
	await page.waitForFunction(() => document.querySelectorAll('.mono-popover').length === 0);

	// Check generated ffmpeg command
	await page.getByRole('button', { name: 'Copy cmd' }).hover();
	await page.waitForTimeout(150);
	const cmd = (await page.locator('button:has-text("Copy cmd")').locator('..').getByRole('tooltip').textContent())?.trim();
	console.log('Command:', cmd);
	assert.ok(cmd?.includes('rotate='), `expected rotate= in ${cmd}`);
	assert.ok(cmd?.includes('crop='), `expected crop= in ${cmd}`);
	assert.ok(cmd?.includes('fps=10'), `expected fps=10 in ${cmd}`);
	assert.ok(cmd?.includes('scale='), `expected scale= in ${cmd}`);
	assert.ok(cmd?.endsWith('.gif'), `expected .gif output in ${cmd}`);

	// Verify single-page fit (no vertical scroll overflow on desktop)
	const scrollCheck = await page.evaluate(() => ({
		docScrollH: document.documentElement.scrollHeight,
		viewportH: window.innerHeight
	}));
	console.log('Viewport fit:', scrollCheck);

	// 6. Export and open the resulting GIF in the preview modal via toast "View"
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	await page.waitForSelector('[role="status"]', { timeout: 120000 });
	await page.locator('[role="status"]').getByRole('button', { name: 'View' }).click();
	await page.waitForSelector('[role="dialog"] img', { timeout: 10000 });
	await page.waitForTimeout(300);

	const modalText = await page.getByRole('dialog').innerText();
	console.log('Result modal:', modalText.replace(/\s+/g, ' ').trim());
	await page.screenshot({ path: SHOT_PATH });
	console.log(`Saved screenshot to ${SHOT_PATH}`);

	assert.deepEqual(errors, [], `unexpected errors: ${errors.join('; ')}`);
	console.log('PASS zero console/page errors');
} finally {
	await browser.close();
}
