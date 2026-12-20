import type { BinaryNode } from '../WABinary'

export const OFFLINE_BATCH_SIZE = 100

export const OFFLINE_BATCH_DEBOUNCE_MS = 100

export type OfflineCatchUpDeps = {
	sendBatchRequest: (node: BinaryNode) => Promise<unknown>
	connectionUsable: () => boolean
	onRequestFailed?: (error: unknown) => void
	onNextBatch?: (received: number) => void
	batchSize?: number
	debounceMs?: number
}

export const offlineBatchRequest = (batchSize = OFFLINE_BATCH_SIZE): BinaryNode => ({
	tag: 'ib',
	attrs: {},
	content: [{ tag: 'offline_batch', attrs: { count: batchSize.toString() } }]
})

export const makeOfflineCatchUp = ({
	sendBatchRequest,
	connectionUsable,
	onRequestFailed,
	onNextBatch,
	batchSize = OFFLINE_BATCH_SIZE,
	debounceMs = OFFLINE_BATCH_DEBOUNCE_MS
}: OfflineCatchUpDeps) => {
	let active = false
	let stanzasSinceRequest = 0
	let timer: ReturnType<typeof setTimeout> | undefined

	const clearTimer = () => {
		clearTimeout(timer)
		timer = undefined
	}

	const schedule = (run: () => void) => {
		clearTimer()
		timer = setTimeout(() => {
			timer = undefined
			run()
		}, debounceMs)
	}

	const requestBatch = async (): Promise<void> => {
		stanzasSinceRequest = 0
		try {
			await sendBatchRequest(offlineBatchRequest(batchSize))
		} catch (error) {
			onRequestFailed?.(error)
			if (active && connectionUsable()) {
				schedule(() => {
					if (active && connectionUsable()) {
						void requestBatch()
					}
				})
			}
		}
	}

	const stop = () => {
		active = false
		stanzasSinceRequest = 0
		clearTimer()
	}

	const start = async () => {
		stop()
		active = true
		await requestBatch()
	}

	const noteStanza = (frame: BinaryNode) => {
		if (!active || frame.attrs?.offline === undefined) {
			return
		}

		stanzasSinceRequest += 1
		schedule(() => {
			if (!active || !stanzasSinceRequest || !connectionUsable()) {
				return
			}

			onNextBatch?.(stanzasSinceRequest)
			void requestBatch()
		})
	}

	return { start, stop, noteStanza, isActive: () => active }
}
