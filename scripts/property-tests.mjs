#!/usr/bin/env node
/**
 * Property-based invariant checks directly against src/lib/ffmpeg.ts and src/lib/opfs.ts.
 * Mirrors the safety invariants modeled in specs/DemoState.tla.
 *
 * Usage:
 *   node scripts/property-tests.mjs
 */
import assert from 'node:assert/strict';
import {
	FORMATS,
	AUDIO_ONLY_FORMATS,
	IMAGE_FORMATS,
	buildCommandArgs,
	defaultFormatForInput,
	estimateOutputBytes,
	formatTime,
	formatsForInput,
	parseTime,
	resolveCropFilter,
	resolveFps,
	resolveResolution,
	resolveRotateFilter
} from '../src/lib/ffmpeg.ts';
import { uniqueFileName } from '../src/lib/opfs.ts';

// Seeded PRNG (mulberry32) so failures are 100% reproducible
let seed = Number(process.env.SEED || 42);
function rand() {
	seed |= 0;
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const TRIALS = 2000;
const INPUT_KINDS = ['video', 'audio', 'image'];
const CODECS = ['auto', 'libx264', 'libvpx-vp9', 'libvpx', 'libtheora', 'mpeg4', 'copy'];
const RES_OPTS = ['original', '50%', '25%', '1280x720', '640x480', '333x221', '500'];
const FPS_OPTS = ['original', '50%', '25%', '60', '30', '12.5'];
const AUDIO_OPTS = ['aac · 192k', 'libmp3lame · 128k', 'libopus · 96k', 'libvorbis · q5', 'flac', 'pcm_s16le', 'copy', 'none'];

// 1. defaultFormatForInput is always valid for its inputKind
for (const kind of INPUT_KINDS) {
	const def = defaultFormatForInput(kind);
	assert.ok(formatsForInput(kind).includes(def), `default ${def} invalid for ${kind}`);
}

// 2. uniqueFileName collision-freedom across 500 random insertions
const opfs = new Set();
for (let i = 0; i < 500; i++) {
	const candidate = pick(['clip_out.mp4', 'clip_out (2).mp4', 'photo_out.webp', 'song.mp3', 'doc']);
	const next = uniqueFileName(candidate, opfs);
	assert.ok(!opfs.has(next), `uniqueFileName collided: ${next}`);
	const origExt = candidate.includes('.') ? candidate.slice(candidate.lastIndexOf('.')) : '';
	assert.ok(next.endsWith(origExt), `extension changed: ${candidate} -> ${next}`);
	opfs.add(next);
}

// 3. formatTime <-> parseTime round-trip
for (let i = 0; i < 500; i++) {
	const sec = Math.round(rand() * 360000) / 10;
	const parsed = parseTime(formatTime(sec));
	assert.ok(parsed !== null && Math.abs(parsed - sec) < 0.11, `round-trip failed: ${sec} -> ${parsed}`);
}

// 4. Main property loop on buildCommandArgs + resolvers + estimator
for (let i = 0; i < TRIALS; i++) {
	const inputKind = pick(INPUT_KINDS);
	const allowed = formatsForInput(inputKind);
	const format = pick(allowed);
	const duration = inputKind === 'image' ? 0 : rand() * 300;
	const trimStart = duration > 0.5 ? rand() * (duration * 0.4) : 0;
	const trimEnd = duration > 0.5 ? trimStart + 0.2 + rand() * (duration - trimStart - 0.2) : 0;
	const hasCrop = rand() < 0.5;
	const crop = hasCrop
		? { x: rand() * 0.4, y: rand() * 0.4, w: 0.2 + rand() * 0.4, h: 0.2 + rand() * 0.4 }
		: null;
	const rotate = rand() < 0.6 ? pick([0, 90, -90, 180, 270, randInt(-180, 180)]) : 0;
	const media = {
		name: 'in.bin',
		size: randInt(1000, 50_000_000),
		duration,
		width: inputKind === 'audio' ? undefined : randInt(64, 3840),
		height: inputKind === 'audio' ? undefined : randInt(64, 2160),
		fps: inputKind === 'video' ? pick([15, 23.976, 24, 30, 60]) : undefined,
		videoCodec: inputKind === 'audio' ? undefined : 'h264',
		audioCodec: inputKind === 'image' ? undefined : 'aac'
	};
	const opts = {
		format,
		qualityMode: pick(['crf', 'size']),
		crf: randInt(14, 40),
		imageQuality: randInt(1, 100),
		targetMb: 0.5 + rand() * 25,
		resolution: pick(RES_OPTS),
		fps: pick(FPS_OPTS),
		audio: pick(AUDIO_OPTS),
		videoCodec: pick(CODECS),
		trimStart,
		trimEnd,
		crop,
		rotate,
		gifWidth: randInt(120, 1280),
		gifFps: randInt(4, 30),
		gifPalette: rand() < 0.5
	};
	const hasAudio = inputKind !== 'image' && Boolean(media.audioCodec);
	const outName = `out_${i}.${format}`;
	const frameTime = inputKind === 'video' && IMAGE_FORMATS.has(format) ? rand() * duration : undefined;
	const args = buildCommandArgs('in.bin', outName, opts, duration, inputKind, hasAudio, media, frameTime);

	// No NaN / Infinity / undefined tokens
	for (const a of args) {
		assert.equal(typeof a, 'string', `non-string arg: ${a}`);
		assert.ok(!/NaN|Infinity|undefined/.test(a), `bad arg token in ${args.join(' ')}`);
	}
	assert.equal(args.at(-1), outName, 'output filename must be last arg');
	assert.ok(args.includes('-i'), 'must include -i');

	// Safety invariant: never combine -c:v copy with -vf
	const vfIdx = args.indexOf('-vf');
	const cvIdx = args.indexOf('-c:v');
	if (cvIdx !== -1 && args[cvIdx + 1] === 'copy') {
		assert.equal(vfIdx, -1, `illegal -c:v copy with -vf: ${args.join(' ')}`);
	}

	// Transform ordering: rotate MUST precede crop when both are present
	if (vfIdx !== -1) {
		const vf = args[vfIdx + 1];
		const rotPos = Math.max(vf.indexOf('rotate='), vf.indexOf('transpose='));
		const cropPos = vf.indexOf('crop=');
		if (rotPos !== -1 && cropPos !== -1) {
			assert.ok(rotPos < cropPos, `rotate must precede crop: ${vf}`);
		}
	}

	// Video -> image must emit -frames:v 1
	if (inputKind === 'video' && IMAGE_FORMATS.has(format)) {
		const fvIdx = args.indexOf('-frames:v');
		assert.ok(fvIdx !== -1 && args[fvIdx + 1] === '1', `missing -frames:v 1: ${args.join(' ')}`);
	}

	// Audio output must never include -vf or -c:v
	if (AUDIO_ONLY_FORMATS.has(format)) {
		assert.equal(vfIdx, -1, `audio output should not emit -vf: ${args.join(' ')}`);
		assert.equal(cvIdx, -1, `audio output should not emit -c:v: ${args.join(' ')}`);
	}

	// Resolution & FPS resolvers produce valid even integers / positive floats
	const res = resolveResolution(opts.resolution, media);
	if (res) {
		assert.ok(res.width >= 2 && res.width % 2 === 0, `odd width: ${res.width}`);
		if (res.height !== undefined) assert.ok(res.height >= 2 && res.height % 2 === 0, `odd height: ${res.height}`);
	}
	const fps = resolveFps(opts.fps, media);
	if (fps !== null) assert.ok(Number.isFinite(fps) && fps > 0);
	const cropExpr = resolveCropFilter(opts.crop, media, opts.rotate);
	if (cropExpr) assert.match(cropExpr, /^crop=\d+:\d+:\d+:\d+$/);
	const rotExpr = resolveRotateFilter(opts.rotate);
	if (rotExpr) assert.ok(rotExpr.startsWith('transpose=') || rotExpr.startsWith('rotate='));

	// Size estimator always returns finite positive integer or null
	const est = estimateOutputBytes(media.size, media, opts, inputKind, hasAudio);
	assert.ok(est === null || (Number.isFinite(est) && est > 0), `bad estimate: ${est}`);
}

console.log(`PASS ${TRIALS} property-based trials + 500 uniqueFileName + 500 time round-trips (0 failures, seed=${process.env.SEED || 42})`);
