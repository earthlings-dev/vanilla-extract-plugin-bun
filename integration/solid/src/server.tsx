import { routerIntegration } from '@earthlings/solid-bun-plugin/router'

import { App, Router } from './App'

export default { ...routerIntegration(Router), render: () => <App />, authorize: () => true }
