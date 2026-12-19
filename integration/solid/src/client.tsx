import { hydrate } from '@solidjs/web'

import { App } from './App'

const root = document.getElementById('root')
if (!root) throw new Error('Missing mount point')
const original = root.querySelector('button')
hydrate(() => <App />, root)
root.dataset['hydrated'] = String(original === root.querySelector('button'))
