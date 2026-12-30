export { serverProductionEntryPlugin }
export { serverEntryVirtualId }
export type { PluginConfigProvidedByUser as VitePluginServerEntryOptions }

import type { Plugin, ResolvedConfig as ConfigVite, Environment, ConfigEnv } from 'vite'
import {
  isYarnPnP,
  assert,
  assertPosixPath,
  isViteServerSide,
  isAbsolutePath,
  toPosixPath,
  projectInfo,
  objectAssign,
  joinEnglish,
  findRollupBundleEntry,
  assertUsage,
  isNotNullish,
  injectRollupInputs,
  ensureServerEntryFileName,
  normalizeRollupInput,
  deepEqual,
  escapeRegex,
  getGlobalObject,
  genRandomId,
} from './utils.js'
import path from 'path'
import { writeFileSync, renameSync, readFileSync, existsSync } from 'fs'
import type { AutoImporterCleared } from '../runtime/AutoImporter.js'
import { serverEntryFileNameBase, serverEntryFileNameBaseAlternative } from '../shared/serverEntryFileNameBase.js'
import { debugLogsBuildBegin, debugLogsBuildEnd, debugLogsBuildDisabled } from './debugLogsBuild.js'
import { fileURLToPath } from 'url'
import type { InputOption } from '../utils/injectRollupInputs.js'
import { createRequire } from 'module'
const importMetaUrl: string =
  import.meta.url +
  // trick to avoid `@vercel/ncc` to glob import
  (() => '')()
const __dirname_ = toPosixPath(path.dirname(fileURLToPath(importMetaUrl)))
const require_ = createRequire(importMetaUrl)

const globalObject = getGlobalObject('plugin/index.ts', {
  cannotWriteFilesystem: false,
})

const autoImporterFilePath = toPosixPath(require_.resolve('../runtime/autoImporter.js'))
const serverEntryVirtualId = 'virtual:@brillout/vite-plugin-server-entry:serverEntry'
// https://vitejs.dev/guide/api-plugin.html#virtual-modules-convention
const virtualIdPrefix = '\0'
// Using the semver major to determine compatible versions is a much inferior solution. Because, for example, when the user updates Vike > @brillout/vite-plugin-server-entry from version 0.4.8 (`apiVersion===4`) to 0.4.10 (`apiVersion===5`) then things just works because Telefunc > @brillout/vite-plugin-server-entry also updates to `0.4.10`. On the other hand, when the user updates Vike > @brillout/vite-plugin-server-entry to 0.5.0 then this won't update Telefunc > @brillout/vite-plugin-server-entry which is stuck to 0.4.x and the user is forced to update Telefunc.
const apiVersion = 5

// Config set by library using @brillout/vite-plugin-server-entry (e.g. Vike or Telefunc)
type PluginConfigProvidedByLibrary = {
  getServerProductionEntry: () => string
  libraryName: string
}
// Config set by:
// - Vike
// - End user (although to my knowledge no user is using this)
type PluginConfigProvidedByUser = {
  inject?: boolean // No functionality whatsoever: only used to communicate between Vike and vike-server.
  // Fully disable autoImporter.js — i.e. don't set it to import dist/server/entry.js
  disableAutoImport?: boolean
  disableServerEntryEmit?: boolean
}
// The resolved aggregation of the config set by the user, and all the configs set by libraries (e.g. the config set by Vike and the config set by Telefunc).
type PluginConfigResolved = {
  libraries: Library[]
  apiVersion: number
  inject: boolean
  disableAutoImport: boolean
  disableServerEntryEmit: boolean
}
type Library = {
  libraryName: string
  apiVersion: number
  pluginVersion: string
  getServerProductionEntry: () => string
}

type ConfigUnresolved = ConfigVite & {
  vitePluginServerEntry?: PluginConfigProvidedByUser
  _vitePluginServerEntry?: PluginConfigResolved
}
type ConfigResolved = ConfigVite & {
  _vitePluginServerEntry: PluginConfigResolved
}

/**
 * This plugin does two things:
 *  - Generates a "server entry" file at `dist/server/entry.js`.
 *  - Generates a "auto importer" file at `node_modules/@brillout/vite-plugin-server-entry/dist/runtime/autoImporter.js`.
 *
 * See https://github.com/brillout/vite-plugin-server-entry#what-it-does for more information.
 */
function serverProductionEntryPlugin(pluginConfigProvidedByLibrary: PluginConfigProvidedByLibrary): Plugin_[] {
  const pluginName =
    `@brillout/vite-plugin-server-entry:${pluginConfigProvidedByLibrary.libraryName.toLowerCase()}` as const
  let config: ConfigResolved
  const { libraryName } = pluginConfigProvidedByLibrary
  assert(libraryName)
  let isNotLeaderInstance: boolean | undefined
  let librariesLength: undefined | number
  const skip = (viteEnv: Environment) => {
    assert('boolean' === typeof isNotLeaderInstance)
    const isServerSide = isViteServerSide(config, viteEnv)
    return isNotLeaderInstance || !isServerSide
  }
  return [
    {
      name: `${pluginName}:config:pre`,
      apply: 'build',
      // We must run the pre-hook configResolved() of *all* libraries before any post-hook configResolved() hook is called (otherwise isLeaderPluginInstance() will miss libraries and won't work)
      enforce: 'pre',
      configResolved: {
        order: 'pre',
        handler(configUnresolved: ConfigUnresolved) {
          config = resolveConfig(configUnresolved, libraryName, pluginConfigProvidedByLibrary)
          assert(config._vitePluginServerEntry.libraries.find((l) => l.libraryName === libraryName))
        },
      },
    },
    {
      name: `${pluginName}:config:post`,
      apply: 'build',
      // We need to run this plugin after other plugin instances, so that assertApiVersions() works also for libraries using older plugin versions
      enforce: 'post',
      configResolved: {
        order: 'post',
        handler() {
          assertUsage(
            typeof config.build.ssr !== 'string',
            "Setting the server build entry over the Vite configuration `build.ssr` (i.e. `--ssr path/to/entry.js`) isn't supported (because of a Vite bug), see workaround at https://github.com/brillout/vite-plugin-server-entry/issues/9#issuecomment-2027641624",
          )
          {
            const prev = librariesLength
            librariesLength = config._vitePluginServerEntry.libraries.length
            assert([undefined, librariesLength].includes(prev))
          }
          {
            const prev = isNotLeaderInstance
            isNotLeaderInstance = !isLeaderPluginInstance(config, libraryName)
            assert([undefined, isNotLeaderInstance].includes(prev))
          }
          /* this.environment isn't available in configResolved()
          if (skip(this.environment)) return
          //*/
          if (isNotLeaderInstance) return
          const serverBuild = getServerBuild(config)
          if (!serverBuild) return

          assertApiVersions(config, pluginConfigProvidedByLibrary.libraryName)

          applyPluginConfigProvidedByUser(config)

          if (!config._vitePluginServerEntry.disableServerEntryEmit) {
            const { rollupOptions } = serverBuild
            const serverEntryName = getServerEntryName(rollupOptions.input, config)
            rollupOptions.input = injectRollupInputs({ [serverEntryName]: serverEntryVirtualId }, rollupOptions.input)
            ensureServerEntryFileName(serverEntryName, rollupOptions.output)
          }
        },
      },
    },

    /* ============= */
    /* Vritual entry */
    /* ============= */
    {
      name: `${pluginName}:hooks`,
      apply: 'build',
      resolveId: {
        filter: {
          id: new RegExp(`^${escapeRegex(serverEntryVirtualId)}$`),
        },
        handler(id) {
          if (skip(this.environment)) return

          if (id === serverEntryVirtualId) {
            return virtualIdPrefix + serverEntryVirtualId
          }
        },
      },
      load: {
        filter: {
          id: new RegExp(`^${escapeRegex(virtualIdPrefix + serverEntryVirtualId)}$`),
        },
        handler(id) {
          if (skip(this.environment)) return

          assert(id !== serverEntryVirtualId)
          if (id === virtualIdPrefix + serverEntryVirtualId) {
            const serverProductionEntry = getServerProductionEntryAll(config, this.environment)
            return serverProductionEntry
          }
        },
      },

      /* =========== */
      /* Auto import */
      /* =========== */
      buildStart: {
        handler() {
          if (skip(this.environment)) return

          if (!isAutoImportDisabled(config)) {
            clearAutoImporter('BUILDING')
          } else {
            clearAutoImporterIfNecessary()
          }
        },
      },
      generateBundle: {
        handler(_rollupOptions, bundle) {
          if (skip(this.environment)) return
          if (this.environment && this.environment.name !== 'ssr') return

          // Write node_modules/@brillout/vite-plugin-server-entry/dist/autoImporter.js
          if (!isAutoImportDisabled(config)) {
            const entry = findServerEntry(bundle, getOutDir(config, this.environment))
            assert(entry)
            const entryFileName = entry.fileName
            if (!entryFileName) assert(false, { entry })
            setAutoImporter(config, this.environment, entryFileName)
          } else {
            clearAutoImporterIfNecessary()
            debugLogsBuildDisabled()
          }
        },
      },
    },
    {
      name: `${pluginName}:dev`,
      apply: (_, configEnv) => isDev(configEnv),
      configResolved: {
        handler() {
          // Avoid this error:
          // ```
          // Error during dependency optimization: [UNRESOLVED_IMPORT] Could not resolve '…/dist/server/entry.mjs' in …/@brillout/vite-plugin-server-entry/dist/esm/runtime/autoImporter.js
          // ```
          // https://github.com/brillout/vite-plugin-server-entry/pull/42
          clearAutoImporterIfServerEntryMissing()
        },
      },
    },
  ] as Plugin[]
}
// Avoid multiple Vite versions mismatch
type Plugin_ = any

function resolveConfig(
  configUnresolved: ConfigUnresolved,
  libraryName: string,
  pluginConfigProvidedByLibrary: PluginConfigProvidedByLibrary,
) {
  assert(pluginConfigProvidedByLibrary.libraryName === libraryName)

  const pluginConfigResolved: PluginConfigResolved = configUnresolved._vitePluginServerEntry ?? {
    libraries: [],
    apiVersion,
    inject: false,
    disableAutoImport: false,
    disableServerEntryEmit: false,
  }
  objectAssign(configUnresolved, {
    _vitePluginServerEntry: pluginConfigResolved,
  })

  const libraryNew = {
    getServerProductionEntry: pluginConfigProvidedByLibrary.getServerProductionEntry,
    libraryName,
    pluginVersion: projectInfo.projectVersion,
    apiVersion,
  }
  const libraryFound = pluginConfigResolved.libraries.find((l) => l.libraryName === libraryName)
  if (!libraryFound) {
    pluginConfigResolved.libraries.push(libraryNew)
  } else {
    assert(deepEqual(libraryNew, libraryFound))
  }

  const config: ConfigResolved = configUnresolved

  return config
}
function applyPluginConfigProvidedByUser(config: ConfigResolved & ConfigUnresolved) {
  const pluginConfigResolved: PluginConfigResolved = config._vitePluginServerEntry
  const pluginConfigProvidedByUser = config.vitePluginServerEntry ?? {}
  if (pluginConfigProvidedByUser.inject !== undefined) {
    pluginConfigResolved.inject = pluginConfigProvidedByUser.inject
  }
  if (pluginConfigProvidedByUser.disableAutoImport !== undefined) {
    pluginConfigResolved.disableAutoImport = pluginConfigProvidedByUser.disableAutoImport
  }
  if (pluginConfigProvidedByUser.disableServerEntryEmit !== undefined) {
    pluginConfigResolved.disableServerEntryEmit = pluginConfigProvidedByUser.disableServerEntryEmit
  }
}

function isLeaderPluginInstance(config: ConfigResolved, libraryName: string) {
  const { libraries } = config._vitePluginServerEntry
  const pluginVersionCurrent = projectInfo.projectVersion
  const library = libraries.find((l) => l.libraryName === libraryName)
  assert(library)
  const isNotUsingNewestPluginVersion = libraries.some((lib) => {
    // Can be undefined when set by an older @brillout/vite-plugin-dist-importer version
    if (!lib.pluginVersion) return false
    return isHigherVersion(lib.pluginVersion, pluginVersionCurrent)
  })
  if (isNotUsingNewestPluginVersion) return false
  const librariesUsingNewestPluginVersion = libraries.filter((lib) => lib.pluginVersion === pluginVersionCurrent)
  return librariesUsingNewestPluginVersion[0] === library
}

function getServerProductionEntryAll(config: ConfigResolved, viteEnv: Environment) {
  assert(isViteServerSide(config, viteEnv))
  const serverProductionEntry = [
    '// Generated by https://github.com/brillout/vite-plugin-server-entry',
    ...config._vitePluginServerEntry.libraries.map((library) => {
      // Should be true because of assertApiVersions()
      assert(getLibraryApiVersion(library) === apiVersion)
      const entryCode = (
        library.getServerProductionEntry ??
        // Support old `getServerProductionEntry()` name: it was previously called `getImporterCode()`.
        // TO-DO/api-version-bump: We'll be able to remove this next time we bump `apiVersion`.
        // @ts-expect-error
        library.getImporterCode
      )()
      return entryCode
    }),
  ].join('\n')
  return serverProductionEntry
}

function setAutoImporter(config: ConfigResolved, viteEnv: Environment, entryFileName: string) {
  const { distServerPathRelative, distServerPathAbsolute } = getDistServerPathRelative(config, viteEnv)
  const serverEntryFilePathRelative = path.posix.join(distServerPathRelative, entryFileName)
  const serverEntryFilePathAbsolute = path.posix.join(distServerPathAbsolute, entryFileName)
  const { root } = config
  assertPosixPath(root)
  assert(!isAutoImportDisabled(config))
  const autoImporterFileContent = [
    "export const status = 'SET';",
    `export const pluginVersion = ${JSON.stringify(projectInfo.projectVersion)};`,
    `export const loadServerEntry = async () => { await import(${JSON.stringify(serverEntryFilePathRelative)}); };`,
    'export const paths = {',
    `  autoImporterFilePathOriginal: ${JSON.stringify(autoImporterFilePath)},`,
    `  autoImporterFilePathActual: (() => { try { return import.meta.url } catch { return null } })(),`,
    `  serverEntryFilePathRelative: ${JSON.stringify(serverEntryFilePathRelative)},`,
    `  serverEntryFilePathAbsolute: ${JSON.stringify(serverEntryFilePathAbsolute)},`,
    '};',
    '',
  ].join('\n')
  debugLogsBuildEnd(autoImporterFileContent)
  writeAutoImporterFile(autoImporterFileContent)
}
function clearAutoImporter(status: AutoImporterCleared['status'], skipWrite?: SkipWrite) {
  const autoImporterFileContent = [`export const status = '${status}';`, ''].join('\n')
  writeAutoImporterFile(autoImporterFileContent, skipWrite)
}
function clearAutoImporterIfNecessary() {
  clearAutoImporter(
    'UNSET',
    // Only reset a stale `status = 'SET'` — don't touch the file otherwise
    (fileContentCurrent) => !isAutoImporterSet(fileContentCurrent),
  )
}
function clearAutoImporterIfServerEntryMissing() {
  // Reset autoImporter.js
  clearAutoImporter(
    'UNSET',
    // Reset if it imports a missing dist/server/entry.js
    // - Don't reset if dist/server/entry.js exists — autoImporter.js may still get bundled later: for example, Vitest starts Vite in dev mode => `$ vitest run` between `$ vite build` and `$ wrangler deploy` would otherwise ship a Worker without telefunctions
    (fileContentCurrent) => {
      if (!isAutoImporterSet(fileContentCurrent)) return true
      const serverEntryFilePathJson = /serverEntryFilePathRelative: (".*"),/.exec(fileContentCurrent)?.[1]
      assert(serverEntryFilePathJson)
      const serverEntryFilePath = path.posix.join(
        path.posix.dirname(autoImporterFilePath),
        JSON.parse(serverEntryFilePathJson),
      )
      assertIsValidPath(serverEntryFilePath)
      return existsSync(serverEntryFilePath)
    },
  )
}
function isAutoImporterSet(fileContentCurrent: string) {
  if (fileContentCurrent.includes(`status = 'SET'`)) {
    return true
  } else {
    assert(!/\bSET/.test(fileContentCurrent))
    return false
  }
}
function assertIsValidPath(filePath: string | undefined): asserts filePath {
  assert(filePath)
  assert(isAbsolutePath(filePath))
  assertPosixPath(filePath)
}

/** Is `semver1` higher than `semver2`?*/
function isHigherVersion(semver1: string, semver2: string): boolean {
  const parsed1 = parseSemver(semver1)
  const parsed2 = parseSemver(semver2)
  for (let i = 0; i <= parsed1.parts.length - 1; i++) {
    if (parsed1.parts[i] !== parsed2.parts[i]) {
      return parsed1.parts[i]! > parsed2.parts[i]!
    }
  }
  if (parsed1.isPreRelease !== parsed2.isPreRelease) {
    return parsed1.isPreRelease
  }
  return false
}
function parseSemver(semver: string): { parts: number[]; isPreRelease: boolean } {
  let isPreRelease = false
  if (semver.includes('-')) {
    isPreRelease = true
    semver = semver.split('-')[0]! // '0.2.16-commit-89bbe89' => '0.2.16'
  }
  assert(/^[0-9\.]+$/.test(semver))
  const partsStr = semver.split('.')
  assert(partsStr.length === 3)
  const parts = partsStr.map((n) => parseInt(n, 10))
  return { parts, isPreRelease }
}

function getOutDir(config: ConfigVite, viteEnv: Environment | undefined): string {
  const outDir = !viteEnv
    ? // Vite 5
      config.build.outDir
    : // Vite 6 or above
      viteEnv.config.build.outDir
  assert(outDir)
  return outDir
}
function getDistServerPathRelative(config: ConfigVite, viteEnv: Environment | undefined) {
  assert(isViteServerSide(config, viteEnv))
  const { root } = config
  const importerDir = __dirname_
  assertPosixPath(importerDir)
  assert(isAbsolutePath(importerDir))
  assertPosixPath(root)
  assert(isAbsolutePath(root))
  const rootRelative = path.posix.relative(importerDir, root) // To `require()` an absolute path doesn't seem to work on Vercel
  let outDir = getOutDir(config, viteEnv)
  // SvelteKit doesn't set config.build.outDir to a posix path
  outDir = toPosixPath(outDir)
  if (isAbsolutePath(outDir)) {
    outDir = path.posix.relative(root, outDir)
    assert(!isAbsolutePath(outDir))
  }
  const distServerPathRelative = path.posix.join(rootRelative, outDir)
  const distServerPathAbsolute = path.posix.join(root, outDir)
  debugLogsBuildBegin({ importerDir, root, rootRelative, outDir, distServerPathRelative, distServerPathAbsolute })
  return { distServerPathRelative, distServerPathAbsolute }
}

function assertApiVersions(config: ConfigResolved, currentLibraryName: string) {
  const librariesNeedingUpdate: string[] = []

  // Old versions used to define:
  //  - config.vitePluginDistImporter
  //  - config._vitePluginImportBuild
  ;['vitePluginDistImporter', '_vitePluginImportBuild'].forEach((key) => {
    if (key in config) {
      const dataOld: any = (config as Record<string, any>)[key]
      dataOld.libraries.forEach((lib: any) => {
        assert(lib.libraryName)
        librariesNeedingUpdate.push(lib.libraryName)
      })
    }
  })

  const pluginConfigResolved = config._vitePluginServerEntry
  pluginConfigResolved.libraries.forEach((library) => {
    const apiVersionLib = getLibraryApiVersion(library)
    if (apiVersionLib < apiVersion) {
      librariesNeedingUpdate.push(library.libraryName)
    } else {
      // Should be true thanks to isLeaderPluginInstance()
      assert(apiVersionLib === apiVersion)
    }
  })

  if (librariesNeedingUpdate.length > 0) {
    const libs = joinEnglish(librariesNeedingUpdate, 'and')
    // We purposely use `throw new Error()` instead of `assertUsage()`, in order to not confuse the user with superfluous information
    throw new Error(
      `Update ${libs} to its latest version and try again: ${currentLibraryName} requires a newer version of ${libs}.`,
    )
  }
}

function getLibraryApiVersion(library: Library) {
  // library.apiVersion can be undefined when set by an older @brillout/vite-plugin-server-entry version
  const apiVersionLib = library.apiVersion ?? 1
  return apiVersionLib
}

function findServerEntry<OutputBundle extends Record<string, { name: string | undefined }>>(
  bundle: OutputBundle,
  outDir: string,
): OutputBundle[string] {
  const entry =
    findRollupBundleEntry(serverEntryFileNameBaseAlternative, bundle, outDir) ||
    findRollupBundleEntry(serverEntryFileNameBase, bundle, outDir)

  assertUsage(
    entry,
    errMsgEntryRemoved(
      [
        //
        serverEntryFileNameBase,
        serverEntryFileNameBaseAlternative,
      ],
      Object.keys(bundle),
      Object.values(bundle)
        .map((entry) => entry.name)
        .filter(isNotNullish),
    ),
  )

  return entry
}

function errMsgEntryRemoved(entriesMissing: string[], entryKeys: string[], entryNames: string[]) {
  const list = (items: string[]) => '[' + items.map((e) => `'${e}'`).join(', ') + ']'
  return [
    entriesMissing.length === 1
      ? `Cannot find build server entry '${entriesMissing[0]!}'.`
      : `Cannot find build server entry, searching for:  ${list(entriesMissing)} (none of them exist, but one of these should exist).`,
    `Make sure your Vite config (or that of a Vite plugin) doesn't remove/overwrite server build entries.`,
    `(Found entry names: ${list(entryNames)}, found entry keys: ${list(entryKeys)}.)`,
  ].join(' ')
}

function isAutoImportDisabled(config: ConfigResolved): boolean {
  return config._vitePluginServerEntry.disableAutoImport || globalObject.cannotWriteFilesystem || isYarnPnP()
}

// The build config that should contain the server entry
function getServerBuild(config: ConfigResolved): ConfigResolved['build'] | null {
  // Upon `builder.sharedConfigBuild: true` (e.g. set by @vitejs/plugin-rsc) the root `config.build` is used by no environment
  if (config.builder?.sharedConfigBuild) {
    // Same as the auto importer: only the `ssr` environment
    return config.environments.ssr?.build ?? null
  }
  if (!isViteServerSide(config, undefined)) return null
  // Add the server entry only to the `ssr` environment
  // - Upon `builder.sharedConfigBuild: false` (Vite's default) the config is resolved once per environment
  const ssrBuild = config.environments?.ssr?.build
  if (ssrBuild && config.build.rollupOptions !== ssrBuild.rollupOptions) return null
  return config.build
}

function getServerEntryName(input: InputOption | undefined, config: ConfigResolved) {
  const entries = normalizeRollupInput(input)
  assert(
    entries[serverEntryFileNameBase] !== serverEntryVirtualId &&
      entries[serverEntryFileNameBaseAlternative] !== serverEntryVirtualId,
  )
  const isTaken = entries[serverEntryFileNameBase] || isAstro(config)
  const serverEntryName = !isTaken ? serverEntryFileNameBase : serverEntryFileNameBaseAlternative
  assert(!entries[serverEntryName])
  return serverEntryName
}

// Astro saves its server at `entry.mjs`, while its `input` has another name => we'd take `entry.mjs`, and Astro's server
// would be saved at `entry2.mjs`: https://github.com/brillout/vite-plugin-server-entry/pull/49
function isAstro(config: ConfigResolved): boolean {
  // Only `astro` has following plugins (`@astrojs/vite-plugin-astro` has `astro:*` plugins, but not the following ones)
  const astroPlugins = ['astro:html', 'astro:scripts']
  return config.plugins.some((plugin) => astroPlugins.includes(plugin.name))
}

type SkipWrite = (fileContentCurrent: string) => boolean
function writeAutoImporterFile(fileContentNew: string, skipWrite?: SkipWrite) {
  // Only write if necessary
  {
    let fileContentCurrent: string | null = null
    try {
      fileContentCurrent = readFileSync(autoImporterFilePath, 'utf8')
    } catch {
      // Cannot read the file (e.g. it doesn't exist)
    }
    if (fileContentCurrent !== null) {
      if (fileContentCurrent === fileContentNew) return
      if (skipWrite?.(fileContentCurrent)) return
    }
  }

  const filePathTmp = `${autoImporterFilePath}.${genRandomId()}.tmp`
  try {
    writeFileSync(filePathTmp, fileContentNew)
  } catch {
    // Cannot write to filesystem when using Bazel
    // https://github.com/vikejs/vike/issues/3006
    globalObject.cannotWriteFilesystem = true
    return
  }

  // Write-then-rename instead of writing in place. Package managers with a content-addressable store
  // (e.g. pnpm) install autoImporter.js as a hard link into their global store — and since the shipped
  // file is byte-identical across plugin versions, the store file can even be shared across plugin
  // versions and across unrelated projects. Writing in place would thus mutate the store and poison
  // other projects on the same machine. rename() only replaces the directory entry (breaking the hard
  // link) and leaves the store file untouched. It's also atomic: a concurrently running server never
  // observes a half-written autoImporter.js.
  renameSync(filePathTmp, autoImporterFilePath)
}

function isDev(configEnv: ConfigEnv): boolean {
  const { isPreview, command } = configEnv
  return command === 'serve' && !isPreview
}
