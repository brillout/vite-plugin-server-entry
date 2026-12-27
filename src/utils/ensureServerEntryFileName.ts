export { ensureServerEntryFileName }

import path from 'path'
import type { ResolvedConfig } from 'vite'
import { ServerEntryName } from '../shared/serverEntryFileNameBase.js'

type OutputOptions = ResolvedConfig['build']['rollupOptions']['output']

// Vite applies the app's `output.entryFileNames` to our server entry as well. If it's a fixed name, such as
// React Router's `index.js`, then our server entry would be saved at `index.js` instead of `entry.{js,mjs}`.
// https://github.com/brillout/vite-plugin-server-entry/pull/47
function ensureServerEntryFileName(serverEntryName: ServerEntryName, output: OutputOptions): void {
  if (!output) return
  const outputs = Array.isArray(output) ? output : [output]
  for (const outputOptions of outputs) {
    const { entryFileNames } = outputOptions
    if (typeof entryFileNames !== 'string' || entryFileNames.includes('[name]')) continue
    outputOptions.entryFileNames = (chunk) => {
      if (chunk.name === serverEntryName) return `[name]${path.posix.extname(entryFileNames)}`
      return entryFileNames
    }
  }
}
