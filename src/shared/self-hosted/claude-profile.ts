import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const name = lazyZodSchema(() => z.string().trim().min(1).max(100))
const id = lazyZodSchema(() => z.uuid())
const model = lazyZodSchema(() => z.string().trim().min(1).max(256))
// v1 may contain URLs accepted by URL() but unsuitable for a new process environment.
export const recordedRoute = lazyZodSchema(() =>
  z
    .object({
      ANTHROPIC_BASE_URL: z
        .string()
        .url()
        .refine((value) => {
          if (!URL.canParse(value)) {
            return false
          }
          const u = new URL(value)
          return (
            !u.username &&
            !u.password &&
            !u.search &&
            !u.hash &&
            (u.protocol === 'https:' ||
              (u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)))
          )
        }),
      ANTHROPIC_MODEL: model.optional(),
      ANTHROPIC_DEFAULT_SONNET_MODEL: model.optional(),
      ANTHROPIC_DEFAULT_OPUS_MODEL: model.optional(),
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model.optional()
    })
    .strict()
)
export const route = lazyZodSchema(() =>
  recordedRoute.refine(
    (fields) =>
      !/[\s\\\0?#]/.test(fields.ANTHROPIC_BASE_URL) &&
      Object.values(fields).every((v) => !v || !/[\r\n\0]/.test(v))
  )
)
export const apiKeyEnv = lazyZodSchema(() => z.enum(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']))
export const apiKey = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .regex(/^[^\s\0]+$/)
)
export const edit = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z
      .object({
        op: z.literal('bind'),
        id,
        target: z.enum(['chat', 'automation']),
        terminalId: id.optional(),
        targetId: z.string().trim().min(1).max(256),
        routeRevision: z.number().int().positive(),
        confirm: z.literal(true)
      })
      .strict(),
    z
      .object({
        op: z.literal('create'),
        name,
        route,
        apiKey: apiKey.optional(),
        apiKeyEnv: apiKeyEnv.optional()
      })
      .strict(),
    z
      .object({
        op: z.literal('copy'),
        id,
        name,
        apiKey: apiKey.optional(),
        apiKeyEnv: apiKeyEnv.optional()
      })
      .strict(),
    z
      .object({
        op: z.literal('update'),
        id,
        name: name.optional(),
        enabled: z.boolean().optional(),
        order: z.number().int().optional(),
        route: route.optional(),
        apiKey: apiKey.optional(),
        apiKeyEnv: apiKeyEnv.optional()
      })
      .strict(),
    z
      .object({
        op: z.literal('default'),
        id: id.nullable(),
        routeRevision: z.number().int().positive().optional()
      })
      .strict(),
    z.object({ op: z.literal('delete'), id, confirm: z.literal(true) }).strict()
  ])
)
