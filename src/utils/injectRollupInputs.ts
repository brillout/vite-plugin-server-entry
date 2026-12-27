export { injectRollupInputs }
export { normalizeRollupInput }
export type { InputOption }

import path from 'path'
import { assert } from './assert.js'
import { isObject } from './isObject.js'

type InputOption = string | string[] | Record<string, string>

function injectRollupInputs(
  inputsNew: Record<string, string>,
  inputCurrent: InputOption | undefined,
): Record<string, string> {
  const inputsCurrent = normalizeRollupInput(inputCurrent)
  const input = {
    ...inputsNew,
    ...inputsCurrent,
  }
  return input
}

function normalizeRollupInput(input?: InputOption): Record<string, string> {
  if (!input) {
    return {}
  }
  // Usually `input` is an oject, but the user can set it as a `string` or `string[]`
  if (typeof input === 'string') {
    input = [input]
  }
  if (Array.isArray(input)) {
    return nameRollupInputs(input)
  }
  assert(isObject(input))
  return input
}

// We add our server entry to the app's `input`, which has to be an object `{ [name]: path }` for that.
function nameRollupInputs(inputPaths: string[]): Record<string, string> {
  const inputs: Record<string, string> = {}
  for (const inputPath of new Set(inputPaths)) {
    const name = makeUnique(getInputName(inputPath), inputs)
    inputs[name] = inputPath
  }
  return inputs
}

// Some apps set a path without a name, e.g. TanStack Start `/my-app/…/server.ts`. Rollup refuses such a path as name => we
// use the name that Rollup would give it, e.g. `server`.
// https://github.com/brillout/vite-plugin-server-entry/pull/48
function getInputName(inputPath: string): string {
  const isRelative = inputPath.startsWith('./') || inputPath.startsWith('../')
  if (!isRelative && !path.isAbsolute(inputPath)) return inputPath
  return path.parse(inputPath).name
}

// As Rollup does: two files named `index.ts` get the names `index` and `index2`
function makeUnique(name: string, inputs: Record<string, string>): string {
  if (!(name in inputs)) return name
  let i = 2
  while (`${name}${i}` in inputs) i++
  return `${name}${i}`
}
