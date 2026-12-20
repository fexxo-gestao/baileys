import { makeOfflineCatchUp } from '../../Socket/offline-catch-up'
import type { BinaryNode } from '../../WABinary'

const DEBOUNCE_MS = 20

const settle = (ms = DEBOUNCE_MS * 3) => new Promise(resolve => setTimeout(resolve, ms))

const offlineStanzas = (size: number, start = 0): BinaryNode[] =>
	Array.from({ length: size }, (_, i) => ({
		tag: 'notification',
		attrs: { id: `n-${start + i}`, from: 's.whatsapp.net', type: 'unknown-test', offline: '0' }
	}))

const liveStanza: BinaryNode = { tag: 'message', attrs: { id: 'live-1', from: '5511999999999@s.whatsapp.net' } }

const setup = (options: { failFirstRequest?: boolean } = {}) => {
	const requests: BinaryNode[] = []
	let usable = true
	let failNext = options.failFirstRequest ?? false
	const catchUp = makeOfflineCatchUp({
		sendBatchRequest: async node => {
			if (failNext) {
				failNext = false
				throw new Error('write failed')
			}

			requests.push(node)
		},
		connectionUsable: () => usable,
		debounceMs: DEBOUNCE_MS
	})
	const deliver = (frames: BinaryNode[]) => frames.forEach(frame => catchUp.noteStanza(frame))
	return {
		catchUp,
		deliver,
		requests,
		closeConnection: () => {
			usable = false
		}
	}
}

describe('offline catch-up batches', () => {
	it('asks for the first batch of 100 when WhatsApp announces the backlog', async () => {
		const { catchUp, requests } = setup()
		await catchUp.start()
		expect(requests).toEqual([
			{ tag: 'ib', attrs: {}, content: [{ tag: 'offline_batch', attrs: { count: '100' } }] }
		])
		catchUp.stop()
	})

	it('BUG-FIX: a backlog over 100 keeps being pulled instead of stalling the socket after the first batch', async () => {
		const { catchUp, deliver, requests } = setup()
		await catchUp.start()
		deliver(offlineStanzas(100))
		await settle()
		expect(requests).toHaveLength(2)

		deliver(offlineStanzas(6, 100))
		await settle()
		expect(requests).toHaveLength(3)
		catchUp.stop()
	})

	it('stops asking once the offline end marker arrives', async () => {
		const { catchUp, deliver, requests } = setup()
		await catchUp.start()
		deliver(offlineStanzas(50))
		catchUp.stop()
		await settle()
		expect(requests).toHaveLength(1)

		deliver(offlineStanzas(10, 50))
		await settle()
		expect(requests).toHaveLength(1)
	})

	it('waits for the batch to go quiet before asking for the next one', async () => {
		const { catchUp, deliver, requests } = setup()
		await catchUp.start()
		deliver(offlineStanzas(10))
		await settle(DEBOUNCE_MS / 2)
		deliver(offlineStanzas(10, 10))
		await settle(DEBOUNCE_MS / 2)
		expect(requests).toHaveLength(1)

		await settle()
		expect(requests).toHaveLength(2)
		catchUp.stop()
	})

	it('ignores live stanzas that are not part of the offline delivery', async () => {
		const { catchUp, deliver, requests } = setup()
		await catchUp.start()
		deliver([liveStanza])
		await settle()
		expect(requests).toHaveLength(1)
		catchUp.stop()
	})

	it('does not ask again after the connection closed', async () => {
		const { catchUp, deliver, requests, closeConnection } = setup()
		await catchUp.start()
		deliver(offlineStanzas(10))
		closeConnection()
		await settle()
		expect(requests).toHaveLength(1)
		catchUp.stop()
	})

	it('retries a batch request that failed to send', async () => {
		const { catchUp, requests } = setup({ failFirstRequest: true })
		await catchUp.start()
		expect(requests).toHaveLength(0)
		await settle()
		expect(requests).toHaveLength(1)
		catchUp.stop()
	})
})
