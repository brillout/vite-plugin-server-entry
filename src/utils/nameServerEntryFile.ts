export { nameServerEntryFile }

import path from 'path'
import type { ResolvedConfig } from 'vite'

type OutputOptions = ResolvedConfig['build']['rollupOptions']['output']

// With a fixed `entryFileNames` all entries get the same file name (e.g. React Router's `index.js`)
function nameServerEntryFile(serverEntryName: string, output: OutputOptions): void {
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
