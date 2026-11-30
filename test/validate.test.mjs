// Untrusted remote data must be rejected or neutralized before it reaches internal state.
// Run: npm test
import assert from 'node:assert/strict'
const { sanitizeRecording, sanitizeSnapshot, sanitizeRemove, safeRollId } = await import('../src/helpers/validate.js')

let failures = 0
const test = (name, fn) => {
	try { fn(); console.log(`ok   ${name}`) } catch (error) { failures++; console.log(`FAIL ${name}\n     ${error.stack}`) }
}

const final = [0, 1, 0, 0, 0, 0, 1]
const validRecording = () => ({
	format: 'dice-box-recording', version: 1, id: 'rec-1', clientId: 'c', mode: 'add', seed: 1,
	theme: 'default', themeColor: '#2e8555', baseRevision: 0, arena: { size: 9.5, aspect: 16 / 9 }, frameRate: 45, duration: 100,
	dice: [{ dieId: 'a-0', sides: 6, dieType: 'd6', theme: 'default', themeColor: '#2e8555', meshName: 'default', colorSuffix: '_light', value: 4, startFrame: 0, frames: [...final, ...final], final }],
	rolls: [{ sides: 6, dieType: 'd6', dieId: 'a-0', groupUid: 'g-0', rollId: 0, theme: 'default', themeColor: '#2e8555', meshName: 'default', value: 4 }],
	groups: [{ uid: 'g-0', sides: 6, qty: 1, modifier: 0 }],
	collisions: [{ frame: 1, a: 'a-0', b: 'box_bottom', force: 2 }],
})
const rejects = (mutate, pattern) => {
	const rec = validRecording()
	mutate(rec)
	assert.throws(() => sanitizeRecording(rec), pattern)
}

test('valid recording passes and frames become Float32Array', () => {
	const r = sanitizeRecording(validRecording())
	assert.ok(r.dice[0].frames instanceof Float32Array)
	assert.equal(r.dice[0].value, 4)
})

test('prototype keys are never used as rollId', () => {
	for (const bad of ['__proto__', 'constructor', 'prototype']) {
		const rec = validRecording()
		rec.rolls[0].rollId = bad
		assert.equal(sanitizeRecording(rec).rolls[0].rollId, undefined)
	}
	assert.equal(safeRollId('__proto__'), undefined)
	assert.equal(safeRollId(3), 3)
	assert.equal(safeRollId('3.1'), '3.1')
})

test('path traversal in theme or mesh names is rejected', () => {
	rejects(r => { r.dice[0].theme = '../../secret' }, /invalid theme/)
	rejects(r => { r.dice[0].meshName = 'a/b' }, /invalid meshName/)
	rejects(r => { r.rolls[0].theme = 'x?y=1' }, /invalid theme/)
})

test('non-finite or oversized frame data is rejected', () => {
	rejects(r => { r.dice[0].frames = [NaN, 0, 0, 0, 0, 0, 1] }, /non-finite/)
	rejects(r => { r.dice[0].frames = [1, 2, 3] }, /frame count/)
	rejects(r => { r.dice[0].frames = new Array(7 * 45 * 61).fill(0) }, /frame count/)
	rejects(r => { r.dice[0].final = [0, 1, 0, 0, 0, Infinity, 1] }, /final transform/)
})

test('too many dice or collisions are rejected', () => {
	rejects(r => { r.dice = Array.from({ length: 301 }, (_, i) => ({ ...r.dice[0], dieId: 'd' + i })) }, /too many dice/)
	rejects(r => { r.collisions = Array.from({ length: 10001 }, () => r.collisions[0]) }, /too many collisions/)
})

test('claimed duration and bad frameRate are not trusted (queue cannot be blocked)', () => {
	const rec = validRecording()
	rec.duration = 1e12
	rec.frameRate = 0
	const r = sanitizeRecording(rec)
	assert.equal(r.frameRate, 45)
	assert.ok(r.duration < 1000)
})

test('dangling references and duplicate dice are rejected before any state change', () => {
	rejects(r => { r.rolls[0].groupUid = 'missing' }, /unknown group/)
	rejects(r => { r.rolls[0].dieId = 'missing' }, /unknown die/)
	rejects(r => { r.dice.push({ ...r.dice[0] }) }, /duplicate dieId/)
})

test('unknown fields are dropped (whitelist)', () => {
	const rec = validRecording()
	rec.groups[0].html = '<img src=x onerror=alert(1)>'
	rec.rolls[0].__proto__ = { polluted: true }
	const r = sanitizeRecording(rec)
	assert.equal(r.groups[0].html, undefined)
	assert.equal({}.polluted, undefined)
	assert.equal(r.rolls[0].polluted, undefined)
})

test('invalid colors fall back instead of reaching the renderer', () => {
	const rec = validRecording()
	rec.dice[0].themeColor = 'red; background:url(x)'
	assert.equal(sanitizeRecording(rec).dice[0].themeColor, '#ffffff')
})

test('remove operation and snapshot are validated', () => {
	assert.throws(() => sanitizeRemove({ id: 'op', dieIds: ['../x'] }), /invalid dieId/)
	assert.throws(() => sanitizeRemove({ id: '__proto__', dieIds: [] }), /operation id/)
	const rec = validRecording()
	const snap = { format: 'dice-box-snapshot', version: 1, revision: 3, dice: rec.dice, rolls: rec.rolls, groups: rec.groups, opIds: ['rec-1'] }
	assert.equal(sanitizeSnapshot(snap).dice.length, 1)
	assert.throws(() => sanitizeSnapshot({ ...snap, revision: -1 }), /revision/)
})

console.log(failures ? `\n${failures} test(s) failed` : '\nall validation tests passed')
process.exit(failures ? 1 : 0)
