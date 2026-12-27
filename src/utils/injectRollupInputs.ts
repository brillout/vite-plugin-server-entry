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
    const inputs = Object.fromEntries(input.map((input) => [getInputName(input), input]))
    assert(Object.keys(inputs).length === input.length, { input })
    return inputs
  }
  assert(isObject(input))
  return input
}

// Rollup refuses an absolute or relative path as name => we use the name Rollup would give
function getInputName(input: string): string {
  if (!path.isAbsolute(input) && !input.startsWith('.')) return input
  return path.parse(input).name
}
