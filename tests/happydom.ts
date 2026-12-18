import { Window } from 'happy-dom'

// injectStyles reads document globally. Bun's native Blob, Response, and File must stay available.
export const { document } = new Window()
Object.defineProperty(globalThis, 'document', { value: document, configurable: true })
