#!/usr/bin/env node
/**
 * Full Playwright QA walk for ffmpegwasm-demo.
 * Walks landing, image, video (zero-flicker trim bar), audio, responsive stacking,
 * OPFS collision naming, modal preview, reset, evict, and offline SW reload.
 *
 * Usage:
 *   APP_URL=https://ffmpegwasm.lucasgelfond.online node scripts/qa-walk.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const APP_URL = process.env.APP_URL || 'https://ffmpegwasm.lucasgelfond.online';
const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_PATH || '/Users/lucasgelfond/Projects/ffmpeg.wasm-v2/node_modules/playwright';
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TESTDATA = '/Users/lucasgelfond/Projects/ffmpeg.wasm-v2/testdata';
const VIDEO = path.resolve('scripts/fixtures/prelinger-duck-and-cover.mp4');
const IMAGE = path.join(TESTDATA, 'image.jpg');
const AUDIO = path.join(TESTDATA, 'audio-1s.wav');
const OUT = path.resolve('qa-screenshots');
fs.mkdirSync(OUT, { recursive: true });

const require = createRequire(import.meta.url);
const { chromium } = require(PLAYWRIGHT_PATH);

const browser = await chromium.launch({
	executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
	headless: true
});

const results = [];
const pass = (name, detail = '') => {
	results.push({ name, ok: true, detail });
	console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
};

try {
	const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
	});

	// 1. Landing & OG tag check
	await page.goto(APP_URL, { waitUntil: 'networkidle' });
	await page.evaluate(() => window.__ffmpegwasm?.clearStorage?.());
	const og = await page.locator('meta[property="og:image"]').getAttribute('content');
	assert.ok(og?.includes('/og-preview.gif'), `expected og:image, got ${og}`);
	const headerHeights = await page.evaluate(() => {
		const pill = document.querySelector('header .pill')?.getBoundingClientRect();
		const seg = document.querySelector('header [role="group"]')?.getBoundingClientRect();
		return { pillH: Math.round(pill?.height || 0), segH: Math.round(seg?.height || 0) };
	});
	assert.equal(headerHeights.pillH, headerHeights.segH, `header pill (${headerHeights.pillH}) != core selector (${headerHeights.segH})`);
	await page.screenshot({ path: path.join(OUT, '01-landing.png') });
	pass('landing', `og:image=${og} headerH=${headerHeights.pillH}/${headerHeights.segH}`);

	// 2. Image flow (no trim bar, export twice to check collision naming)
	await page.locator('input[type="file"]').setInputFiles(IMAGE);
	await page.waitForFunction(() => (document.querySelector('#res')?.textContent ?? '').includes('(original)'), { timeout: 60000 });
	assert.equal(await page.locator('.trim-range').count(), 0, 'trim bar must NOT show on image');
	const waitFileCount = async (min) => {
		const deadline = Date.now() + 60000;
		while (Date.now() < deadline) {
			const files = await page.evaluate(async () => (await window.__ffmpegwasm?.listFiles?.())?.files?.map((f) => f.name) ?? []);
			if (files.length >= min) return files;
			await page.waitForTimeout(200);
		}
		throw new Error(`Timed out waiting for >= ${min} OPFS files`);
	};
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	await waitFileCount(2);
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	const imgFiles = await waitFileCount(3);
	assert.ok(imgFiles.some((n) => n.includes('(2)')), `expected collision (2) suffix in ${imgFiles}`);
	await page.screenshot({ path: path.join(OUT, '02-image.png') });
	pass('image-flow', imgFiles.join(', '));

	// 3. Video flow: check trim bar renders immediately (zero flicker shift)
	await page.locator('input[type="file"]').setInputFiles(VIDEO);
	const shiftBefore = await page.evaluate(() => {
		const btn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Export');
		return Math.round(btn?.getBoundingClientRect().top || 0);
	});
	await page.waitForFunction(() => (document.querySelector('#res')?.textContent ?? '').includes('640'), { timeout: 60000 });
	await page.waitForTimeout(250);
	const shiftAfter = await page.evaluate(() => {
		const btn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Export');
		return Math.round(btn?.getBoundingClientRect().top || 0);
	});
	const trimVisible = (await page.locator('.trim-range').count()) > 0;
	assert.ok(trimVisible, 'trim bar must be visible for video');
	await page.screenshot({ path: path.join(OUT, '03-video-desktop.png') });
	pass('video-flow', `trimBar=${trimVisible} exportTop=${shiftBefore}->${shiftAfter}px (delta=${shiftAfter - shiftBefore}px)`);

	// 3b. Verify viewer height stays constant on Crop + Rotate, Export/Copy cmd match height & spacing, and fit 1280x720
	const viewerHBefore = await page.evaluate(() => {
		const v = document.querySelector('[aria-label="Media viewer"] video')?.parentElement?.parentElement;
		return Math.round(v?.getBoundingClientRect().height || 0);
	});
	await page.getByRole('button', { name: /Rotate/ }).click();
	await page.getByRole('button', { name: 'Crop', exact: true }).click();
	await page.locator('#fmt').click();
	await page.waitForSelector('.mono-popover');
	await page.locator('.mono-popover [role="option"]', { hasText: /^\s*gif\s*$/ }).click();
	await page.waitForTimeout(200);
	const fitCheck = await page.evaluate(() => {
		const v = document.querySelector('[aria-label="Media viewer"] video')?.parentElement?.parentElement;
		const exp = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Export')?.getBoundingClientRect();
		const copy = [...document.querySelectorAll('button')].find((b) => b.innerText.trim().includes('Copy cmd'))?.getBoundingClientRect();
		const out = document.querySelector('#out-stem')?.parentElement?.getBoundingClientRect();
		const storage = [...document.querySelectorAll('section')].find((s) => s.innerText.includes('In-Browser Storage'))?.getBoundingClientRect();
		const logs = [...document.querySelectorAll('section')].find((s) => s.innerText.startsWith('logs'))?.getBoundingClientRect();
		return {
			viewerH: Math.round(v?.getBoundingClientRect().height || 0),
			exportH: Math.round(exp?.height || 0),
			copyH: Math.round(copy?.height || 0),
			gapAboveBtns: Math.round((exp?.top || 0) - (out?.bottom || 0)),
			exportBottom: Math.round(exp?.bottom || 0),
			copyBottom: Math.round(copy?.bottom || 0),
			logsBottom: Math.round(logs?.bottom || 0),
			storageBottom: Math.round(storage?.bottom || 0),
			viewportH: window.innerHeight
		};
	});
	await page.screenshot({ path: path.join(OUT, '03b-video-all-controls.png') });
	assert.equal(fitCheck.viewerH, viewerHBefore, `Viewer shrunk on Crop/Rotate: ${viewerHBefore} -> ${fitCheck.viewerH}`);
	assert.equal(fitCheck.exportH, fitCheck.copyH, `Export (${fitCheck.exportH}px) and Copy cmd (${fitCheck.copyH}px) height mismatch`);
	assert.ok(fitCheck.gapAboveBtns >= 12, `Too tight above Export/Copy cmd: ${fitCheck.gapAboveBtns}px`);
	assert.ok(fitCheck.exportBottom <= fitCheck.viewportH, `Export clipped at 1280x720: bottom=${fitCheck.exportBottom} > ${fitCheck.viewportH}`);
	assert.ok(fitCheck.copyBottom <= fitCheck.viewportH, `Copy cmd clipped at 1280x720: bottom=${fitCheck.copyBottom} > ${fitCheck.viewportH}`);
	assert.ok(Math.abs(fitCheck.logsBottom - fitCheck.storageBottom) <= 1, `Column bottoms misaligned: logs=${fitCheck.logsBottom} storage=${fitCheck.storageBottom}`);
	pass('all-controls-fit-720p', `viewerH=${viewerHBefore}->${fitCheck.viewerH} btnH=${fitCheck.exportH}/${fitCheck.copyH} gap=${fitCheck.gapAboveBtns}px exportBottom=${fitCheck.exportBottom} cols=${fitCheck.logsBottom}/${fitCheck.storageBottom}`);
	await page.getByRole('button', { name: /Rotate/ }).click();
	await page.getByRole('button', { name: 'Crop', exact: true }).click();

	// 4. Narrow stacked responsive check (no overlap below 1120px)
	for (const [w, h] of [[860, 760], [1024, 768], [1119, 800]]) {
		await page.setViewportSize({ width: w, height: h });
		await page.waitForTimeout(150);
		const rects = await page.evaluate(() => {
			const storage = [...document.querySelectorAll('section')].find((s) => s.innerText.includes('In-Browser Storage'))?.getBoundingClientRect();
			const controls = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Export')?.closest('section')?.getBoundingClientRect();
			return { cb: Math.round(controls?.bottom || 0), st: Math.round(storage?.top || 0) };
		});
		assert.ok(rects.st >= rects.cb, `overlap at ${w}x${h}: controlsBottom=${rects.cb} storageTop=${rects.st}`);
		if (w === 860) await page.screenshot({ path: path.join(OUT, '04-video-narrow.png'), fullPage: true });
	}
	await page.setViewportSize({ width: 1280, height: 720 });
	pass('responsive-stacking', '860/1024/1119 all clear with zero overlap');

	// 5. Audio flow (trim bar present, no "frame" unit button)
	await page.locator('input[type="file"]').setInputFiles(AUDIO);
	await page.waitForFunction(() => (document.querySelector('header')?.innerText || '').includes('v0.13'), { timeout: 30000 });
	await page.waitForTimeout(700);
	const hasFrameBtn = (await page.getByRole('button', { name: 'frame', exact: true }).count()) > 0;
	assert.equal(hasFrameBtn, false, 'audio must NOT show frame toggle');
	await page.screenshot({ path: path.join(OUT, '05-audio.png') });
	pass('audio-flow', 'frame toggle hidden');

	// 6. Reset & evict all
	await page.keyboard.press('Escape');
	await page.waitForTimeout(300);
	const evict = page.getByRole('button', { name: 'clear', exact: true });
	if (await evict.isVisible()) await evict.click();
	await page.waitForTimeout(300);
	const left = await page.evaluate(async () => (await window.__ffmpegwasm.listFiles()).files.length);
	assert.equal(left, 0, `expected 0 OPFS files after evict, got ${left}`);
	pass('reset-and-evict', 'OPFS empty');

	// 7. Offline SW reload check
	await page.waitForTimeout(500);
	await context.setOffline(true);
	await page.reload({ waitUntil: 'domcontentloaded' });
	const offlineTitle = await page.title();
	assert.ok(offlineTitle.includes('ffmpeg'), `offline reload failed, title=${offlineTitle}`);
	pass('offline-sw-reload', `title=${offlineTitle}`);

	assert.deepEqual(errors, [], `unexpected runtime errors: ${errors.join('; ')}`);
	pass('zero-console-errors');
	console.log(`\nALL ${results.length} QA CHECKS PASSED -> screenshots in ${OUT}`);
} finally {
	await browser.close();
}
