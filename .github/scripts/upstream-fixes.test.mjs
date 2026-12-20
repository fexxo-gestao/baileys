import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

process.env.LEDGER_PATH = new URL('../upstream-ported.json', import.meta.url).pathname
const { classify, renderBody } = await import('./upstream-fixes.mjs')
const portedCount = Object.keys(JSON.parse(readFileSync(process.env.LEDGER_PATH, 'utf8')).ported).length

const pr = (number, title) => ({
	number,
	title,
	html_url: `https://github.com/WhiskeySockets/Baileys/pull/${number}`,
	closed_at: '2026-12-15T00:00:00Z'
})

test('a fix in the offline/ack/reconnect path is a priority', () => {
	const result = classify(pr(3148, 'fix(offline): reset processing state in finally'), [
		'packages/baileys/src/Utils/offline-node-processor.ts'
	])
	assert.equal(result.bucket, 'priority')
	assert.deepEqual(result.categories, ['entrega offline'])
})

test('a keep-alive fix in socket.ts is a reconnect priority', () => {
	const result = classify(pr(3146, 'fix(socket): end connection when keep-alive ping fails or times out'), [
		'packages/baileys/src/Socket/socket.ts'
	])
	assert.equal(result.bucket, 'priority')
	assert.ok(result.categories.includes('conexão/reconexão'))
})

test('a newsletter fix touching messages-send is listed, but not as a priority', () => {
	const result = classify(pr(3141, 'fix(newsletter): send channel reactions matching WhatsApp Web'), [
		'packages/baileys/src/Socket/messages-send.ts'
	])
	assert.equal(result.bucket, 'fix')
})

test('docs, CI, tests-only and features stay out', () => {
	assert.equal(classify(pr(1, 'docs: readme'), ['README.md']).bucket, 'skip')
	assert.equal(classify(pr(2, 'fix(socket): flaky test'), ['packages/baileys/src/__tests__/a.test.ts']).bucket, 'skip')
	assert.equal(classify(pr(3, 'feat(voip): calls'), ['packages/baileys/src/Socket/socket.ts']).bucket, 'skip')
	assert.equal(classify(pr(4, 'chore: fix lint'), ['packages/baileys/src/Socket/socket.ts']).bucket, 'skip')
})

test('the body lists priorities first with link, files and reason, and keeps ported PRs out of the counts', () => {
	const rows = [
		{ pr: pr(3146, 'fix(socket): keep-alive'), bucket: 'priority', categories: ['conexão/reconexão'], runtimeFiles: ['packages/baileys/src/Socket/socket.ts'] },
		{ pr: pr(3108, 'fix(media): ranged downloads'), bucket: 'fix', categories: [], runtimeFiles: ['packages/baileys/src/Utils/messages-media.ts'] }
	]
	const body = renderBody({ total: 5, rows }, [], new Date('2026-12-20T00:00:00Z'))
	assert.ok(body.indexOf('#3146') < body.indexOf('#3108'))
	assert.match(body, /- \[ \] \[#3146\]\(https:\/\/github\.com\/WhiskeySockets\/Baileys\/pull\/3146\)/)
	assert.match(body, /\*\*conexão\/reconexão\*\*/)
	assert.match(body, /src\/Socket\/socket\.ts/)
	assert.match(body, /Prioridade.*\(1\)/)
	assert.match(body, /Outras correções.*\(1\)/)
	assert.ok(body.includes(`${portedCount} já estão portados`))
})
