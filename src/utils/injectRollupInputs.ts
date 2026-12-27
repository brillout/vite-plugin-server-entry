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
    const inputs: Record<string, string> = {}
    for (const inputPath of new Set(input)) {
      const name = getInputName(inputPath)
      let nameUnique = name
      for (let i = 2; nameUnique in inputs; i++) nameUnique = `${name}${i}`
      inputs[nameUnique] = inputPath
    }
    return inputs
  }
  assert(isObject(input))
  return input
}

// Rollup refuses an absolute or relative path as name => we use the name Rollup would give
function getInputName(inputPath: string): string {
  if (!path.isAbsolute(inputPath) && !/^\.\.?\//.test(inputPath)) return inputPath
  return path.parse(inputPath).name
}
