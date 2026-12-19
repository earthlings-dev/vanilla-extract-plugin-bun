import { createRouter } from '@solidjs/router'
import { createSignal } from 'solid-js'

import { button } from '../dist/button.css.js'
import '../dist/styles.css'
import { reserve } from './operations'

function Booking() {
  const [count, setCount] = createSignal(0)
  return (
    <button
      class={button}
      onClick={() => {
        void reserve().then(setCount)
      }}
    >
      Reservations {count()}
    </button>
  )
}

export const Router = createRouter({
  routes: [
    { path: '/', component: Booking },
    { path: '/account', component: () => <h1 class={button}>Account</h1> },
  ],
})

export function App() {
  return (
    <Router>
      {(page) => (
        <>
          <nav>
            <a href="/">Home</a>
            <a href="/account">Account</a>
          </nav>
          <input />
          {page.children}
        </>
      )}
    </Router>
  )
}
