// Browser end-to-end test against the playground (index.html) using a locally installed Chrome or Edge.
// Run: npm run test:e2e   (set BROWSER_CHANNEL=msedge to use Edge, SCREENSHOT_DIR to keep screenshots)
import { createServer } from 'vite'
import { chromium, devices } from 'playwright-core'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

const channel = process.env.BROWSER_CHANNEL || 'chrome'
const shots = process.env.SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'dice-e2e-'))

const server = await createServer({ server: { port: 5199, strictPort: true }, logLevel: 'error' })
await server.listen()
const url = 'http://localhost:5199/'

const browser = await chromium.launch({
	channel,
	headless: true,
	args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})

let failures = 0
const test = async (name, fn) => {
	try {
		await fn()
		console.log(`ok   ${name}`)
	} catch (error) {
		failures++
		console.log(`FAIL ${name}\n     ${error.stack}`)
	}
}

const watchConsole = (page, errors) => {
	page.on('console', msg => {
		if (msg.type() === 'error') errors.push(msg.text())
	})
	page.on('pageerror', err => errors.push(err.message))
}

// comparable board state: values per group + final transforms per die
const boardOf = (page, id) => page.evaluate((id) => {
	const box = window.dice[id]
	const snap = box.getSnapshot()
	return {
		revision: snap.revision,
		groups: box.getRollResults().map(g => ({ sides: g.sides, qty: g.qty, value: g.value, rolls: g.rolls.map(r => r.value) })),
		dice: snap.dice.map(d => ({ dieId: d.dieId, value: d.value, final: d.final && d.final.map(v => Math.round(v * 1e4) / 1e4) })).sort((a, b) => a.dieId < b.dieId ? -1 : 1),
	}
}, id)

const idle = (page) => page.evaluate(async () => {
	const { A, B, C } = window.dice
	await A.idle(); await B.idle(); if (C) await C.idle()
	await A.idle(); await B.idle(); if (C) await C.idle()
})

const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const errors = []
watchConsole(page, errors)

await test('playground boots with WebGL, offscreen renderer for A and onscreen for B', async () => {
	await page.goto(url)
	await page.waitForFunction(() => window.diceReady === true, null, { timeout: 60000 })
	const info = await page.evaluate(() => ({ a: window.dice.A.config.offscreen, b: window.dice.B.config.offscreen }))
	assert.equal(info.a, true)
	assert.equal(info.b, false)
})

await test('roll on A is mirrored identically on B (values and final transforms)', async () => {
	const res = await page.evaluate(() => window.dice.A.roll('3d6'))
	assert.equal(res.length, 3)
	res.forEach(r => assert.ok(r.value >= 1 && r.value <= 6, `d6 value ${r.value}`))
	await idle(page)
	const a = await boardOf(page, 'A')
	const b = await boardOf(page, 'B')
	assert.deepEqual(b.groups, a.groups)
	assert.deepEqual(b.dice, a.dice)
	assert.equal(b.revision, a.revision)
})

await test('adding dice onto an occupied board stays in sync (incl. d100 pair)', async () => {
	await page.evaluate(() => { window.dice.A.add('1d20'); window.dice.A.add('1d100'); return window.dice.A.add('2d8') })
	await idle(page)
	const a = await boardOf(page, 'A')
	const b = await boardOf(page, 'B')
	assert.equal(a.groups.length, 4)
	const d100 = a.groups.find(g => g.sides === 100)
	assert.ok(d100.value >= 1 && d100.value <= 100, `d100 ${d100.value}`)
	assert.deepEqual(b.groups, a.groups)
	assert.deepEqual(b.dice, a.dice)
	await page.screenshot({ path: path.join(shots, 'desktop-synced.png') })
})

await test('remove and reroll are mirrored', async () => {
	await page.evaluate(async () => {
		const { A } = window.dice
		const first = A.getRollResults()[0].rolls[0]
		await A.remove([first])
		const second = A.getRollResults()[0].rolls[0]
		await A.reroll([second], { remove: true })
	})
	await idle(page)
	const a = await boardOf(page, 'A')
	const b = await boardOf(page, 'B')
	assert.deepEqual(b.groups, a.groups)
	assert.deepEqual(b.dice, a.dice)
})

await test('late joiner C gets the same board from a snapshot and follows new operations', async () => {
	await page.click('#join')
	await page.waitForFunction(() => window.dice.C && window.dice.results.C.length > 0, null, { timeout: 60000 })
	let a = await boardOf(page, 'A')
	let c = await boardOf(page, 'C')
	assert.deepEqual(c.dice, a.dice)
	assert.deepEqual(c.groups, a.groups)
	await page.evaluate(() => window.dice.A.add('2d12'))
	await idle(page)
	a = await boardOf(page, 'A')
	c = await boardOf(page, 'C')
	const b = await boardOf(page, 'B')
	assert.deepEqual(c.dice, a.dice)
	assert.deepEqual(b.dice, a.dice)
	assert.equal(c.revision, a.revision)
	await page.screenshot({ path: path.join(shots, 'desktop-late-joiner.png') })
})

await test('burst of operations is queued in order on every client', async () => {
	await page.evaluate(() => {
		const { A } = window.dice
		A.roll('2d6'); A.add('1d4'); A.add('1d10'); A.clear(); A.add('3d20'); A.add('1d6')
	})
	await idle(page)
	const a = await boardOf(page, 'A')
	const b = await boardOf(page, 'B')
	const c = await boardOf(page, 'C')
	assert.deepEqual(a.groups.map(g => g.sides), [20, 6])
	assert.deepEqual(b, a)
	assert.deepEqual(c, a)
})

await test('duplicate delivery of an operation is ignored', async () => {
	const before = await boardOf(page, 'B')
	await page.evaluate(async () => {
		const { B, network } = window.dice
		await B.applyOperation(network[network.length - 1])
	})
	await idle(page)
	const after = await boardOf(page, 'B')
	assert.deepEqual(after, before)
})

await test('several colors in one roll (incl. light colors with dark numbers) are mirrored', async () => {
	await page.evaluate(() => window.dice.A.roll([
		{ sides: 6, qty: 2, themeColor: '#c0392b' },   // red
		{ sides: 20, qty: 1, themeColor: '#2471a3' },  // blue
		{ sides: 8, qty: 1, themeColor: '#f4d03f' },   // yellow -> dark numbers
		{ sides: 12, qty: 1, themeColor: '#ffffff' },  // white -> dark numbers
		{ sides: 10, qty: 1, themeColor: '#7d3c98' },  // purple
	]))
	await idle(page)
	const colors = (id) => page.evaluate((id) => window.dice[id].getSnapshot().dice.map(d => `${d.dieType}:${d.themeColor}${d.colorSuffix}`).sort(), id)
	const a = await colors('A')
	assert.deepEqual(a, ['d10:#7d3c98_light', 'd12:#ffffff_dark', 'd20:#2471a3_light', 'd6:#c0392b_light', 'd6:#c0392b_light', 'd8:#f4d03f_dark'])
	assert.deepEqual(await colors('B'), a)
	await page.screenshot({ path: path.join(shots, 'desktop-colors.png') })
})

await test('no console errors on desktop', async () => {
	assert.deepEqual(errors, [])
})

await test('mobile (iPhone viewport, dpr 3, touch): sharp, stable size, fixed arena fully visible', async () => {
	const context = await browser.newContext({ ...devices['iPhone 13'] })
	const mobile = await context.newPage()
	const mobileErrors = []
	watchConsole(mobile, mobileErrors)
	await mobile.goto(url)
	await mobile.waitForFunction(() => window.diceReady === true, null, { timeout: 60000 })
	await mobile.evaluate(() => window.dice.A.roll('5d6'))
	await idle(mobile)
	await mobile.waitForTimeout(500)
	const sizes = await mobile.evaluate(() => {
		const c = document.querySelector('#boxB canvas')
		return { css: c.clientWidth, px: c.width, dpr: window.devicePixelRatio, shadow: window.dice.B.config.shadowMapSize }
	})
	// capped at maxDevicePixelRatio 2 and not growing
	assert.equal(sizes.px, Math.round(sizes.css * 2), JSON.stringify(sizes))
	assert.equal(sizes.shadow, 1024)
	await mobile.waitForTimeout(800)
	const later = await mobile.evaluate(() => document.querySelector('#boxB canvas').width)
	assert.equal(later, sizes.px, 'canvas size must not grow')
	// rotate to landscape and back
	await mobile.setViewportSize({ width: 844, height: 390 })
	await mobile.waitForTimeout(300)
	await mobile.setViewportSize({ width: 390, height: 844 })
	await mobile.waitForTimeout(300)
	const a = await boardOf(mobile, 'A')
	const b = await boardOf(mobile, 'B')
	assert.deepEqual(b.dice, a.dice)
	await mobile.screenshot({ path: path.join(shots, 'mobile.png'), fullPage: true })
	assert.deepEqual(mobileErrors, [])
	await context.close()
})

await test('hidden tab: playback does not block the queue', async () => {
	const context = await browser.newContext()
	const p = await context.newPage()
	await p.goto(url)
	await p.waitForFunction(() => window.diceReady === true, null, { timeout: 60000 })
	const t = await p.evaluate(async () => {
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
		const t0 = performance.now()
		await window.dice.A.roll('6d6')
		await window.dice.B.idle()
		return performance.now() - t0
	})
	assert.ok(t < 1500, `took ${t} ms`)
	await context.close()
})

await browser.close()
await server.close()
console.log(`screenshots: ${shots}`)
console.log(failures ? `\n${failures} test(s) failed` : '\nall e2e tests passed')
process.exit(failures ? 1 : 0)
