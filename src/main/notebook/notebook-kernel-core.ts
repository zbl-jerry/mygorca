import { spawnProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { createNdjsonParser } from '../../shared/json-stream/main-process-ndjson-framer'
import {
  KERNEL_OUTPUT_TYPES,
  type KernelFrame,
  type KernelStartResult
} from '../../shared/editor/notebooks/notebook-kernel-types'
import { isPlainRecord } from '../../shared/validation/plain-record'

const STDERR_TAIL_CHARS = 4000
const SHUTDOWN_GRACE_MS = 5000

const KERNEL_BRIDGE_PY = String.raw`
import json
import os
import queue
import sys
import threading
import time

_frames = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)
sys.stdout = sys.stderr
_frames_lock = threading.Lock()

OUTPUT_TYPES = {
    "stream",
    "display_data",
    "execute_result",
    "update_display_data",
    "clear_output",
    "error",
}


def send(frame):
    line = (json.dumps(frame) + "\n").encode("utf-8")
    with _frames_lock:
        _frames.write(line)


def externally_managed():
    import sysconfig

    if sys.prefix != getattr(sys, "base_prefix", sys.prefix):
        return False
    return os.path.isfile(os.path.join(sysconfig.get_path("stdlib"), "EXTERNALLY-MANAGED"))


try:
    import ipykernel
    from jupyter_client.kernelspec import KernelSpec
    from jupyter_client.manager import KernelManager
except ImportError:
    send({"type": "missing", "externallyManaged": externally_managed()})
    sys.exit(0)


def forward(msg):
    if msg["header"]["msg_type"] in OUTPUT_TYPES:
        send({"type": msg["header"]["msg_type"], "content": msg["content"]})


def execute_all(client, codes):
    while True:
        code = codes.get()
        reply = client.execute_interactive(code, allow_stdin=False, output_hook=forward)
        content = reply["content"]
        send(
            {
                "type": "done",
                "status": content.get("status"),
                "execution_count": content.get("execution_count"),
            }
        )


def exit_when_dead(manager):
    while manager.is_alive():
        time.sleep(0.5)
    try:
        manager.cleanup_resources()
    finally:
        os._exit(1)


def main():
    manager = KernelManager()
    manager._kernel_spec = KernelSpec(
        argv=[sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        display_name="Python",
        language="python",
    )
    manager.start_kernel()
    client = manager.client()
    client.start_channels()
    try:
        client.wait_for_ready(timeout=60)
    except RuntimeError:
        manager.shutdown_kernel(now=True)
        sys.exit(1)

    codes = queue.Queue()
    threading.Thread(target=execute_all, args=(client, codes), daemon=True).start()
    threading.Thread(target=exit_when_dead, args=(manager,), daemon=True).start()
    send({"type": "ready"})

    for line in sys.stdin.buffer:
        command = json.loads(line)
        if command["op"] == "execute":
            codes.put(command["code"])
        elif command["op"] == "interrupt":
            manager.interrupt_kernel()
    manager.shutdown_kernel(now=True)
    os._exit(0)


main()
`

type BridgeFrame = KernelFrame | { type: 'ready' } | { type: 'missing'; externallyManaged: boolean }

function parseFrame(value: unknown): BridgeFrame | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { type, content } = value
  if (type === 'ready') {
    return { type }
  }
  if (type === 'missing') {
    return { type, externallyManaged: value.externallyManaged === true }
  }
  if (type === 'done') {
    return {
      type,
      status: String(value.status),
      execution_count: typeof value.execution_count === 'number' ? value.execution_count : null
    }
  }
  const outputType = KERNEL_OUTPUT_TYPES.find((candidate) => candidate === type)
  return outputType && isPlainRecord(content) ? { type: outputType, content } : null
}

function createFrameReader(onFrame: (frame: BridgeFrame) => void): (text: string) => void {
  const parser = createNdjsonParser(
    (value) => {
      const frame = parseFrame(value)
      if (frame) {
        onFrame(frame)
      }
    },
    (error) => console.warn('[notebook-kernel] Dropped an unreadable bridge record:', error),
    { maxLineBytes: Number.POSITIVE_INFINITY }
  )
  return (text) => parser.feed(text)
}

export type NotebookKernel = {
  execute: (code: string) => void
  interrupt: () => void
  shutdown: () => void
}

export function startNotebookKernelInline({
  python,
  cwd,
  onFrame
}: {
  python: string
  cwd: string
  onFrame: (frame: KernelFrame) => void
}): { kernel: NotebookKernel; ready: Promise<KernelStartResult>; exited: Promise<void> } {
  const child = spawnProcess({
    program: python,
    args: ['-c', KERNEL_BRIDGE_PY],
    cwd,
    detached: process.platform !== 'win32'
  })
  let settle: (result: KernelStartResult) => void = () => {}
  const ready = new Promise<KernelStartResult>((resolve) => {
    settle = resolve
  })
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
  let started = false
  let stopping = false
  let stderrTail = ''

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (text: string) => {
    stderrTail = (stderrTail + text).slice(-STDERR_TAIL_CHARS)
  })
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => {})
  }
  child.stdout.on(
    'data',
    createFrameReader((frame) => {
      if (frame.type === 'ready') {
        started = true
        stderrTail = ''
        settle({ status: 'ready' })
      } else if (frame.type === 'missing') {
        settle({ status: 'missing-ipykernel', externallyManaged: frame.externallyManaged })
      } else if (!stopping) {
        onFrame(frame)
      }
    })
  )
  child.once('error', (error) => settle({ status: 'failed', detail: error.message }))
  child.once('close', (code) => {
    const detail = stderrTail.trim()
    settle({ status: 'failed', detail: detail || `Python exited with code ${code}.` })
    if (started && !stopping) {
      onFrame({ type: 'exit', detail })
    }
  })

  const send = (command: Record<string, string>): void => {
    child.stdin.write(`${JSON.stringify(command)}\n`)
  }
  return {
    ready,
    exited,
    kernel: {
      execute: (code) => send({ op: 'execute', code }),
      interrupt: () => send({ op: 'interrupt' }),
      shutdown: () => {
        stopping = true
        settle({ status: 'failed', detail: '' })
        child.stdin.end()
        const forceKill = setTimeout(() => void forceTerminateProcessTree(child), SHUTDOWN_GRACE_MS)
        forceKill.unref()
        void exited.then(() => clearTimeout(forceKill))
      }
    }
  }
}
