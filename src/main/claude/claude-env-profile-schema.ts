import { z } from 'zod'
const name = z.string().trim().min(1).max(100)
const id = z.string().uuid()
const model = z.string().trim().min(1).max(256).optional()
export const route = z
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
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model
  })
  .strict()
export const token = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .regex(/^[^\s\0]+$/)
const endpoint = z
  .string()
  .max(2048)
  .refine((raw) => {
    if (!/^https?:\/\//i.test(raw) || /[\s\0\\?#]/.test(raw) || !URL.canParse(raw)) {
      return false
    }
    const url = new URL(raw)
    return url.port !== '0' && url.pathname === '/'
  })
  .optional()
export const proxy = z
  .object({
    HTTP_PROXY: endpoint,
    HTTPS_PROXY: endpoint,
    ALL_PROXY: endpoint,
    http_proxy: endpoint,
    https_proxy: endpoint,
    all_proxy: endpoint,
    NO_PROXY: z
      .string()
      .max(4096)
      .regex(/^[^\r\n\0@]*$/)
      .optional(),
    no_proxy: z
      .string()
      .max(4096)
      .regex(/^[^\r\n\0@]*$/)
      .optional()
  })
  .strict()
  .refine(
    (env) =>
      !!(
        env.HTTP_PROXY ||
        env.HTTPS_PROXY ||
        env.ALL_PROXY ||
        env.http_proxy ||
        env.https_proxy ||
        env.all_proxy
      )
  )
const profileSchema = z.object({
  id,
  name,
  enabled: z.boolean(),
  order: z.number().int(),
  route,
  routeRevision: z.number().int().positive(),
  credentialVersion: z.number().int().nonnegative(),
  sealed: z.string().nullable()
})
const binding = z.object({
  executionHostId: id,
  claudeEnvProfileId: id,
  routeRevision: z.number().int().positive(),
  terminalId: id.optional(),
  createdBy: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional()
})
export const catalog = z.object({
  version: z.literal(1),
  executionHostId: id,
  defaultId: id.nullable(),
  profiles: z.array(profileSchema),
  previousRoutes: z.record(z.string(), route).optional(),
  bindings: z.record(z.string(), binding)
})
export type Catalog = z.infer<typeof catalog>
export type Profile = z.infer<typeof profileSchema>
export const edit = z.discriminatedUnion('op', [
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
  z.object({ op: z.literal('create'), name, route, token, proxy: proxy.optional() }).strict(),
  z.object({ op: z.literal('copy'), id, name }).strict(),
  z
    .object({
      op: z.literal('update'),
      id,
      name: name.optional(),
      enabled: z.boolean().optional(),
      order: z.number().int().optional(),
      route: route.optional(),
      token: token.optional(),
      proxy: proxy.nullish()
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
