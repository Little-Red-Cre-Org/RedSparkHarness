/** Stage the pinned UniFFI bindings with RSH's Linux driver library. */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pkg, library, license, stage] = process.argv.slice(2)
if (pkg === undefined || library === undefined || license === undefined || stage === undefined) {
  throw new Error('Supply the Computer Use package, driver library, upstream license, and staging directory.')
}

const manifest = findPackageJSON('@trycua/cua-driver', pathToFileURL(join(resolve(pkg), 'package.json')))
if (manifest === undefined || JSON.parse(readFileSync(manifest, 'utf8')).version !== '0.73.6') {
  throw new Error('The patched Linux driver requires the published CUA Driver 0.73.6 bindings.')
}
const native = join(dirname(manifest), 'dist', 'native')
mkdirSync(stage)
for (const file of ['cua_driver_contract-ffi.js', 'cua_driver_sdk-ffi.js', 'index.js']) {
  cpSync(join(native, file), join(stage, file))
}
const bindingImports = new Set()
const uniffiImport = /import \{ ([\w, ]+) \} from "@ubjs\/core";/u
for (const file of ['cua_driver_contract.js', 'cua_driver_sdk.js']) {
  const binding = readFileSync(join(native, file), 'utf8')
  const imported = uniffiImport.exec(binding)?.[1]
  if (imported === undefined) throw new Error('The pinned CUA generated bindings changed their runtime import.')
  for (const name of imported.split(',').map(value => value.trim()).filter(Boolean)) bindingImports.add(name)
  writeFileSync(join(stage, file), binding.replace(uniffiImport, 'import { $1 } from "./node-runtime.js";'))
}

const wrapper = readFileSync(join(native, 'node-runtime.js'), 'utf8')
const platformImports = 'import { dirname, join } from "node:path";\n'
  + 'import { resolveLibPath } from "@ubjs/node/typescript/dist/resolve-lib.js";'
const sdkLookupStart = 'const sdkLibrary = resolveLibPath({'
const sdkLookupEnd = 'const require = createRequire(import.meta.url);'
if (!wrapper.includes(platformImports) || !wrapper.includes(sdkLookupStart) || !wrapper.includes(sdkLookupEnd)) {
  throw new Error('The pinned CUA Driver wrapper changed its native library lookup.')
}
const lookup = `const resolveLibPath = () => fileURLToPath(new URL("./libcua_driver_sdk.so", import.meta.url));
const sdkManifest = findPackageJSON("@trycua/cua-driver", import.meta.url);
if (sdkManifest === undefined) throw new Error("The published CUA Driver Node bridge is unavailable");
const resolveBridge = createRequire(realpathSync(sdkManifest));
const platformManifest = resolveBridge.resolve("@trycua/cua-driver-linux-" + process.arch + "-gnu/package.json");
const runtimePath = resolve(dirname(platformManifest), "cua_driver_node_runtime.node");
export const { ${[...bindingImports].join(', ')} } = resolveBridge("@ubjs/core");
`
const staged = wrapper.slice(0, wrapper.indexOf(sdkLookupStart)) + lookup + wrapper.slice(wrapper.indexOf(sdkLookupEnd))
writeFileSync(join(stage, 'node-runtime.js'), staged
  .replace('import { createRequire } from "node:module";', 'import { createRequire, findPackageJSON } from "node:module";')
  .replace(platformImports, 'import { dirname, resolve } from "node:path";\nimport { realpathSync } from "node:fs";\nimport { fileURLToPath } from "node:url";'))
cpSync(library, join(stage, 'libcua_driver_sdk.so'))
cpSync(license, join(stage, 'LICENSE'))
