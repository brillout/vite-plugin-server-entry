export { nameRollupInputs }

import path from 'path'

// We add our server entry to the app's `input`, which has to be an object `{ [name]: path }` for that. Some apps set a path
// without a name, e.g. TanStack Start `/my-app/…/server.ts`. Rollup refuses such a path as name => we use the name that
// Rollup would give it, e.g. `server`.
// https://github.com/brillout/vite-plugin-server-entry/pull/48
function nameRollupInputs(inputPaths: string[]): Record<string, string> {
  const inputs: Record<string, string> = {}
  for (const inputPath of new Set(inputPaths)) {
    const name = getInputName(inputPath)
    let nameUnique = name
    for (let i = 2; nameUnique in inputs; i++) nameUnique = `${name}${i}`
    inputs[nameUnique] = inputPath
  }
  return inputs
}

function getInputName(inputPath: string): string {
  if (!path.isAbsolute(inputPath) && !/^\.\.?\//.test(inputPath)) return inputPath
  return path.parse(inputPath).name
}
