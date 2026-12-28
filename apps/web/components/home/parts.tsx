import s from './home.module.css'

/** The home page's class names, written as in the design ("btn ink lg"), mapped to this
 * module's. A name the module does not define passes through as is. */
export function h(names: string) {
  return names
    .split(' ')
    .map((n) => s[n] ?? n)
    .join(' ')
}
