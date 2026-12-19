'use server'

let reservations = 0
/** The fixture has a single public counter with no user-supplied arguments. */
export function reserve() {
  return Promise.resolve(++reservations)
}
