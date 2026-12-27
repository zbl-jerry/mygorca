import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const NotebookListEnvsParam = lazyZodSchema(() =>
  z
    .object({
      filePath: z.string().trim().min(1).max(4096),
      rootPath: z.string().trim().min(1).max(4096).nullable().default(null),
      runWorkspaceInterpreters: z.boolean().default(false)
    })
    .strict()
)

export const NotebookDescribePythonParam = lazyZodSchema(() =>
  z.object({ path: z.string().trim().min(1).max(4096) }).strict()
)

export const NotebookStartKernelParam = lazyZodSchema(() =>
  z
    .object({
      filePath: z.string().trim().min(1).max(4096),
      python: z.string().trim().min(1).max(4096)
    })
    .strict()
)

export const NotebookInstallIpykernelParam = lazyZodSchema(() =>
  z.object({ python: z.string().trim().min(1).max(4096) }).strict()
)

export const NotebookCreateVenvParam = lazyZodSchema(() =>
  z
    .object({
      filePath: z.string().trim().min(1).max(4096),
      rootPath: z.string().trim().min(1).max(4096).nullable().default(null),
      python: z.string().trim().min(1).max(4096)
    })
    .strict()
)

export const NotebookExecuteParam = lazyZodSchema(() =>
  z
    .object({
      filePath: z.string().trim().min(1).max(4096),
      code: z.string()
    })
    .strict()
)

export const NotebookFilePathParam = lazyZodSchema(() =>
  z.object({ filePath: z.string().trim().min(1).max(4096) }).strict()
)
