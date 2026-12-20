import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const ledgerPath = process.env.LEDGER_PATH ?? '.github/upstream-ported.json'
const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'))
const upstream = ledger.upstream
const fork = process.env.FORK_REPO ?? process.env.GITHUB_REPOSITORY ?? 'fexxo-gestao/baileys'
const dryRun = ['1', 'true', 'yes'].includes(String(process.env.DRY_RUN ?? '').toLowerCase())
const openIssuesWindowDays = Number(process.env.OPEN_ISSUES_WINDOW_DAYS ?? 30)

const gh = (path, fields = {}, method = 'GET') => {
	const args = ['api', '-X', method, path]
	for (const [key, value] of Object.entries(fields)) args.push('-f', `${key}=${value}`)
	return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) || 'null')
}

const searchAll = query => {
	const items = []
	for (let page = 1; page <= 10; page++) {
		const result = gh('search/issues', { q: query, per_page: '100', page: String(page) })
		items.push(...result.items)
		if (items.length >= result.total_count || result.items.length < 100) break
	}
	return items
}

const CATEGORIES = [
	{ key: 'offline', label: 'entrega offline', test: /offline/ },
	{ key: 'ack', label: 'ack/recibo', test: /\back\b|acks?\b|receipt/ },
	{ key: 'reconnect', label: 'conexão/reconexão', test: /reconnect|stream|connection|keep-?alive|socket\.ts|disconnect|close/ },
	{ key: 'lid', label: 'LID', test: /\blid\b|lid-?mapping|lidmapping|\blids\b/ },
	{ key: 'decrypt', label: 'decrypt/sessão', test: /decrypt|signal|session|prekey|bad mac|retry/ },
	{ key: 'send', label: 'envio', test: /messages-send|relay|send(ing)? message/ }
]

const RUNTIME_FILE = /(^|\/)src\/(?!__tests__\/)/
const NOT_A_FIX = /^(chore|ci|docs?|test|build|style|refactor|release|perf)(\(|:|!)/i
const IS_FIX = /^fix(\(|:|!)|\bfix(es|ed)?\b|\bbug\b/i
const OFF_OUR_PATH = /newsletter|channel|voip|\bcall\b|business|catalog|poll|album|view.?once|interactive|sticker|status reaction|pairing code|phone-code|media/i

export const categoriesOf = (text, files) => {
	const haystack = `${text}\n${files.join('\n')}`.toLowerCase()
	return CATEGORIES.filter(c => c.test.test(haystack)).map(c => c.label)
}

export const classify = (pr, files) => {
	const runtimeFiles = files.filter(f => RUNTIME_FILE.test(f))
	const categories = categoriesOf(pr.title, runtimeFiles)
	const fix = IS_FIX.test(pr.title) && !NOT_A_FIX.test(pr.title)
	if (!runtimeFiles.length) return { bucket: 'skip', categories, runtimeFiles }
	if (fix && categories.length && !OFF_OUR_PATH.test(pr.title)) return { bucket: 'priority', categories, runtimeFiles }
	if (fix) return { bucket: 'fix', categories, runtimeFiles }
	return { bucket: 'skip', categories, runtimeFiles }
}

const shortFiles = files => {
	const names = files.map(f => f.replace(/^packages\/baileys\//, ''))
	return names.length > 4 ? `${names.slice(0, 4).join(', ')} +${names.length - 4}` : names.join(', ')
}

const known = number => ledger.ported[number] || ledger.ignored[number] || ledger.handledIssues[number]

const listMergedSince = baseline => {
	const merged = []
	for (let page = 1; page <= 30; page++) {
		const batch = gh(`repos/${upstream}/pulls`, {
			state: 'closed',
			sort: 'updated',
			direction: 'desc',
			per_page: '100',
			page: String(page)
		})
		for (const pr of batch) {
			if (pr.merged_at && pr.merged_at >= baseline) merged.push({ ...pr, closed_at: pr.merged_at })
		}

		if (batch.length < 100 || batch[batch.length - 1].updated_at < baseline) break
	}

	return merged
}

const collectMergedPrs = () => {
	const prs = listMergedSince(ledger.baseline)
	if (!prs.length) throw new Error(`no merged upstream PRs found since ${ledger.baseline}; refusing to publish an empty list`)
	const rows = []
	for (const pr of prs) {
		if (known(pr.number)) continue
		const files = gh(`repos/${upstream}/pulls/${pr.number}/files`, { per_page: '100' }).map(f => f.filename)
		rows.push({ pr, ...classify(pr, files) })
	}
	return { total: prs.length, rows }
}

const collectOpenBugs = () => {
	const since = new Date(Date.now() - openIssuesWindowDays * 86400000).toISOString().slice(0, 10)
	const issues = searchAll(`repo:${upstream} is:open label:bug updated:>=${since}`)
	return issues
		.filter(issue => !known(issue.number))
		.map(issue => ({ issue, categories: categoriesOf(issue.title, []) }))
		.filter(row => row.categories.length && !OFF_OUR_PATH.test(row.issue.title))
}

const line = (pr, categories, runtimeFiles) =>
	`- [ ] [#${pr.number}](${pr.html_url}) ${pr.title.replace(/\s+/g, ' ').trim()} — ${pr.closed_at.slice(0, 10)}` +
	(categories.length ? ` — **${categories.join(', ')}**` : '') +
	(runtimeFiles.length ? `\n  <sub>${shortFiles(runtimeFiles)}</sub>` : '')

export const renderBody = ({ total, rows }, openBugs, now = new Date()) => {
	const priority = rows.filter(r => r.bucket === 'priority').sort((a, b) => b.pr.closed_at.localeCompare(a.pr.closed_at))
	const fixes = rows.filter(r => r.bucket === 'fix').sort((a, b) => b.pr.closed_at.localeCompare(a.pr.closed_at))
	const skipped = rows.filter(r => r.bucket === 'skip').length
	const out = [
		`Lista mantida pelo workflow \`upstream-fixes\` (todo dia). Atualizada em ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
		'',
		`Base do fork: **${ledger.baselineLabel}**. Desde então o oficial (${upstream}) mergeou **${total}** PRs; ${Object.keys(ledger.ported).length} já estão portados aqui.`,
		'',
		'Ao portar (ou decidir não portar) um item, registre o número em `.github/upstream-ported.json` (`ported` ou `ignored`) no mesmo PR: ele sai desta lista na próxima execução.',
		'',
		`## Prioridade: correções em offline, ack, conexão, LID, decrypt ou envio (${priority.length})`,
		'Foi este tipo de correção que nos deixou números surdos e caindo a cada 50 min em dez/2026.',
		'',
		...(priority.length ? priority.map(r => line(r.pr, r.categories, r.runtimeFiles)) : ['Nenhuma pendente.']),
		'',
		`## Outras correções no código do Baileys (${fixes.length})`,
		'',
		...(fixes.length ? fixes.map(r => line(r.pr, r.categories, r.runtimeFiles)) : ['Nenhuma pendente.']),
		'',
		`## Bugs abertos no oficial nessas áreas, mexidos nos últimos ${openIssuesWindowDays} dias (${openBugs.length})`,
		'Ainda sem correção lá: só para saber o que pode nos atingir.',
		'',
		...(openBugs.length
			? openBugs
					.slice(0, 40)
					.map(
						({ issue, categories }) =>
							`- [#${issue.number}](${issue.html_url}) ${issue.title.replace(/\s+/g, ' ').trim()} — **${categories.join(', ')}**`
					)
			: ['Nenhum.']),
		'',
		`<sub>${skipped} PRs sem mudança no código de runtime ou que não são correção (docs, CI, testes, chore, features) ficaram de fora.</sub>`
	]
	let body = out.join('\n')
	if (body.length > 60000) body = `${body.slice(0, 59000)}\n\n… lista cortada pelo limite de tamanho da issue.`
	return body
}

const upsertIssue = body => {
	const title = ledger.issueTitle
	const open = gh(`repos/${fork}/issues`, { state: 'open', per_page: '100' }).filter(
		i => !i.pull_request && i.title === title
	)
	if (open.length) {
		const issue = gh(`repos/${fork}/issues/${open[0].number}`, { body }, 'PATCH')
		return { action: 'updated', url: issue.html_url }
	}

	const issue = gh(`repos/${fork}/issues`, { title, body }, 'POST')
	return { action: 'created', url: issue.html_url }
}

const main = () => {
	const merged = collectMergedPrs()
	const openBugs = collectOpenBugs()
	const body = renderBody(merged, openBugs)
	if (process.env.BODY_OUT) writeFileSync(process.env.BODY_OUT, body)
	if (dryRun) {
		process.stdout.write(`${body}\n`)
		return
	}

	const result = upsertIssue(body)
	process.stdout.write(`${result.action}: ${result.url}\n`)
	if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.action}: ${result.url}\n`)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
