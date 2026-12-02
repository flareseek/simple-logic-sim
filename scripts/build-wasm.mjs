import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const version = '0.2.114'
const target = 'wasm32-unknown-unknown'
function run(command, args, options = {}) {
  const child = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
  return child
}
const targets = run('rustup', ['target', 'list', '--installed'], {
  encoding: 'utf8',
  stdio: 'pipe',
}).stdout
if (!targets.split(/\s+/).includes(target)) run('rustup', ['target', 'add', target])
const executable = process.platform === 'win32' ? 'wasm-bindgen.exe' : 'wasm-bindgen'
const installRoot = resolve('.tools', 'wasm-bindgen-' + version)
const installed = resolve(installRoot, 'bin', executable)
const local = resolve('.tools', 'bin', executable)
const binary = [installed, local, 'wasm-bindgen'].find(
  (bin) =>
    spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout?.trim() === 'wasm-bindgen ' + version,
)
if (!binary)
  run('cargo', ['install', '--locked', '--force', '--root', installRoot, '--version', version, 'wasm-bindgen-cli'])
run('cargo', ['build', '--locked', '--lib', '--release', '--target', target])
const metadata = JSON.parse(
  run('cargo', ['metadata', '--no-deps', '--format-version', '1'], { encoding: 'utf8', stdio: 'pipe' })
    .stdout,
)
const wasm = resolve(metadata.target_directory, target, 'release', 'logic_engine.wasm')
if (!existsSync(wasm)) throw Error('Cargo did not produce logic_engine.wasm')
run(binary ?? installed, [wasm, '--target', 'web', '--out-dir', 'web/pkg', '--out-name', 'logic_engine'])
