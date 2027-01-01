import type { SSH_APPLICATION_REQUESTS } from '#shared/backend/backend-ssh-ipc-channels'

export type SshApplicationRequest = (typeof SSH_APPLICATION_REQUESTS)[number]

// oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: Renderer arguments arrive untyped; each operation declares and validates the shape it accepts.
export type SshOperation = (args: any) => unknown

export type RegisterSshRequest = (channel: SshApplicationRequest, operation: SshOperation) => void

type SshApplicationRequestHandler = (
  channel: SshApplicationRequest,
  args: unknown
) => Promise<unknown>

let requestHandler: SshApplicationRequestHandler | null = null

/** Runtime RPC serves the same operations the desktop adapter registers; orcad has no Electron IPC. */
export function setSshApplicationRequestHandler(
  handler: SshApplicationRequestHandler | null
): void {
  requestHandler = handler
}

export async function callSshApplicationRequest<T>(
  channel: SshApplicationRequest,
  args: unknown
): Promise<T> {
  if (!requestHandler) {
    throw new Error(
      "This Orca server runs without the desktop app, so it can't manage SSH hosts yet."
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The registered SSH operation returns the RPC result type for this channel.
  return requestHandler(channel, args) as Promise<T>
}
