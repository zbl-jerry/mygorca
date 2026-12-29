import { constants } from 'node:fs'
import { access, open, readdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import type {
  CreateVenvResult,
  PythonEnvironment,
  PythonEnvironments
} from '#shared/editor/notebooks/notebook-kernel-types'
import { venvInterpreterSegments } from '#shared/editor/notebooks/notebook-venv-location'
import { isFileMissing } from '#shared/errors/errno-code'
import { errorMessage } from '#shared/errors/error-message'
import { translateMain } from '../i18n/main-i18n'

// JSON's ASCII escapes keep Windows code-page output safe for the UTF-8 reader.
const PROBE =
  'import json, platform, sys; print(json.dumps([sys.executable, platform.python_version()]))'
const PROBE_TIMEOUT_MS = 10_000
const WORKSPACE_ENV_DIRS = ['.venv', '.conda']
const INSTALL_TIMEOUT_MS = 10 * 60_000
const INSTALL_DETAIL_CHARS = 4000
const VENV_TIMEOUT_MS = 2 * 60_000
const PYVENV_CFG_MAX_BYTES = 64 * 1024

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function findWorkspaceInterpreters(
  notebookPath: string,
  rootPath: string | null,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => Promise<boolean> = pathExists
): Promise<string[]> {
  const interpreters: string[] = []
  for (let dir = dirname(notebookPath); ; dir = dirname(dir)) {
    for (const envDir of WORKSPACE_ENV_DIRS.map((name) => join(dir, name))) {
      const venvInterpreter = join(envDir, ...venvInterpreterSegments(platform === 'win32'))
      // Windows conda keeps python.exe at the environment root.
      const candidates =
        platform === 'win32' ? [venvInterpreter, join(envDir, 'python.exe')] : [venvInterpreter]
      for (const interpreter of candidates) {
        if (await exists(interpreter)) {
          interpreters.push(interpreter)
          break
        }
      }
    }
    const fromRoot = rootPath === null ? '' : relative(rootPath, dir)
    if (
      !fromRoot ||
      fromRoot === '..' ||
      fromRoot.startsWith(`..${sep}`) ||
      isAbsolute(fromRoot) ||
      dirname(dir) === dir
    ) {
      return interpreters
    }
  }
}

async function probe(
  program: string,
  args: string[],
  name: (executable: string) => string | Promise<string>
): Promise<PythonEnvironment | null> {
  try {
    const result = await runProcess({
      program,
      args: [...args, '-c', PROBE],
      timeoutMs: PROBE_TIMEOUT_MS
    })
    if (result.code !== 0) {
      return null
    }
    const data: unknown = JSON.parse(result.stdout)
    if (!Array.isArray(data) || data.length !== 2) {
      return null
    }
    const [executable, version] = data
    if (typeof executable !== 'string' || !executable || typeof version !== 'string' || !version) {
      return null
    }
    return { path: executable, name: await name(executable), version }
  } catch {
    return null
  }
}

async function environmentDir(executable: string): Promise<string | undefined> {
  for (const dir of [dirname(dirname(executable)), dirname(executable)]) {
    if (
      (await pathExists(join(dir, 'pyvenv.cfg'))) ||
      (await pathExists(join(dir, 'conda-meta')))
    ) {
      return dir
    }
  }
  return undefined
}

async function environmentName(executable: string): Promise<string> {
  return basename((await environmentDir(executable)) ?? executable)
}

async function readFileHead(path: string, maxBytes: number): Promise<string | undefined> {
  // Reject devices before open; O_NONBLOCK also protects against a FIFO swapped in after stat.
  const info = await stat(path).catch(() => undefined)
  if (!info?.isFile()) {
    return undefined
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    if (!(await handle.stat()).isFile()) {
      return undefined
    }
    const buffer = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

async function recordedVersion(envDir: string): Promise<string | undefined> {
  try {
    // Bound bytes even when stat lies: repositories can link pyvenv.cfg to endless files.
    const cfg = await readFileHead(join(envDir, 'pyvenv.cfg'), PYVENV_CFG_MAX_BYTES)
    const match = cfg && /^\s*version(?:_info)?\s*=\s*(\d+\.\d+(?:\.\d+)?)/m.exec(cfg)
    if (match) {
      return match[1]
    }
    const condaMeta = join(envDir, 'conda-meta')
    for (const entry of await readdir(condaMeta)) {
      const match = /^python-(\d+\.\d+(?:\.\d+)?)-.*\.json$/.exec(entry)
      if (match) {
        return match[1]
      }
    }
  } catch {}
  return undefined
}

async function describeWithoutRunning(interpreter: string): Promise<PythonEnvironment> {
  const envDir = await environmentDir(interpreter)
  const version = envDir === undefined ? undefined : await recordedVersion(envDir)
  const name = basename(envDir ?? interpreter)
  return version ? { path: interpreter, name, version } : { path: interpreter, name }
}

export function describePython(path: string): Promise<PythonEnvironment | null> {
  return probe(path, [], environmentName)
}

/** Untrusted repositories may ship interpreter binaries; inspect files without executing them until trusted. */
export async function listPythonEnvironments(
  notebookPath: string,
  rootPath: string | null,
  { runWorkspaceInterpreters }: { runWorkspaceInterpreters: boolean }
): Promise<PythonEnvironments> {
  const pathCommands =
    process.platform === 'win32' ? [['py', '-3'], ['python']] : [['python3'], ['python']]
  const workspaceInterpreters = await findWorkspaceInterpreters(notebookPath, rootPath)
  const [workspace, onPath] = await Promise.all([
    Promise.all(
      workspaceInterpreters.map(runWorkspaceInterpreters ? describePython : describeWithoutRunning)
    ),
    Promise.all(
      pathCommands.map(([program, ...args]) =>
        probe(program, args, () => [program, ...args].join(' '))
      )
    )
  ])
  const seen = new Set<string>()
  const unique = (environments: (PythonEnvironment | null)[]): PythonEnvironment[] =>
    environments.filter((env): env is PythonEnvironment => {
      if (!env || seen.has(env.path)) {
        return false
      }
      seen.add(env.path)
      return true
    })
  return { workspace: unique(workspace), path: unique(onPath) }
}

function failureDetail(result: ProcessResult): string {
  const output = (result.stderr.trim() || result.stdout.trim()).slice(-INSTALL_DETAIL_CHARS)
  if (output) {
    return output
  }
  if (result.timedOut) {
    return translateMain('editor.notebook.errors.timedOut', 'Timed out.')
  }
  return result.signal
    ? translateMain('editor.notebook.errors.stoppedBySignal', 'Stopped by {{signal}}.', {
        signal: result.signal
      })
    : translateMain('editor.notebook.errors.exitedWithCode', 'Exited with code {{code}}.', {
        code: result.code
      })
}

export async function installIpykernel(python: string): Promise<{ ok: boolean; detail: string }> {
  const run = (args: string[], timeoutMs = INSTALL_TIMEOUT_MS) =>
    runProcess({ program: python, args, timeoutMs })
  const pipInstall = ['-m', 'pip', 'install', '-U', 'ipykernel']
  try {
    let installed = await run(pipInstall)
    // uv environments may omit pip; bootstrap it with stdlib ensurepip.
    if (installed.code !== 0 && installed.stderr.includes('No module named pip')) {
      const bootstrap = await run(['-m', 'ensurepip'])
      if (bootstrap.code !== 0) {
        return { ok: false, detail: failureDetail(bootstrap) }
      }
      installed = await run(pipInstall)
    }
    if (installed.code !== 0) {
      return { ok: false, detail: failureDetail(installed) }
    }
    // Successful pip does not prove native dependencies like pyzmq can import.
    const imported = await run(['-c', 'import ipykernel, jupyter_client.manager'], PROBE_TIMEOUT_MS)
    return imported.code === 0
      ? { ok: true, detail: '' }
      : { ok: false, detail: failureDetail(imported) }
  } catch (error) {
    return { ok: false, detail: errorMessage(error) }
  }
}

export async function createNotebookVenv(
  python: string,
  parent: string
): Promise<CreateVenvResult> {
  const venvPath = join(parent, '.venv')
  const interpreter = join(venvPath, ...venvInterpreterSegments(process.platform === 'win32'))
  // Recreating an existing venv can switch Python and strand installed packages.
  try {
    await access(interpreter)
  } catch (error) {
    if (!isFileMissing(error)) {
      return { ok: false, detail: errorMessage(error) }
    }
    try {
      const created = await runProcess({
        program: python,
        args: ['-m', 'venv', venvPath],
        timeoutMs: VENV_TIMEOUT_MS
      })
      if (created.code !== 0) {
        return { ok: false, detail: failureDetail(created) }
      }
    } catch (error) {
      return { ok: false, detail: errorMessage(error) }
    }
  }
  const installed = await installIpykernel(interpreter)
  if (!installed.ok) {
    return { ok: false, detail: installed.detail }
  }
  const environment = await describePython(interpreter)
  return environment
    ? { ok: true, environment }
    : {
        ok: false,
        detail: translateMain(
          'editor.notebook.errors.interpreterDidNotRun',
          '{{interpreter}} did not run after the environment was created.',
          { interpreter }
        )
      }
}
