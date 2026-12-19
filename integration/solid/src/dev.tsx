import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'

import { button } from './button.css'

function Preview() {
  const [count, setCount] = createSignal(0)
  return (
    <>
      <input />
      <button class={button} onClick={() => setCount((n) => n + 1)}>
        Preview {count()}
      </button>
    </>
  )
}
const root = document.getElementById('root')
if (root) render(() => <Preview />, root)
