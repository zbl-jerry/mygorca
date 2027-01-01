import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { apiKeyEnv, recordedRoute, route } from '#shared/self-hosted/claude-profile'

const createProfileSchema = () => {
  const id = z.uuid()
  return z.object({
    id,
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean(),
    order: z.number().int(),
    route: recordedRoute,
    routeRevision: z.number().int().positive(),
    apiKeyEnv: apiKeyEnv.optional(),
    credentialVersion: z.number().int().positive().optional(),
    sealed: z.string().nullable().optional()
  })
}

const createCatalogSchema = () => {
  const id = z.uuid()
  const profileSchema = createProfileSchema()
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
  return z.object({
    version: z.literal(2),
    executionHostId: id,
    defaultId: id.nullable(),
    profiles: z.array(
      z.discriminatedUnion('auth', [
        profileSchema.extend({ auth: z.literal('cli'), route }).strict(),
        profileSchema.extend({ auth: z.literal('legacy') }).strict()
      ])
    ),
    previousRoutes: z.record(z.string(), recordedRoute).optional(),
    bindings: z.record(z.string(), binding)
  })
}

export const catalog = lazyZodSchema(createCatalogSchema)
// Read only the old routing metadata; legacy sealed envelopes are never migrated.
export const legacyCatalog = lazyZodSchema(() =>
  createCatalogSchema()
    .extend({
      version: z.literal(1),
      profiles: z.array(createProfileSchema())
    })
    .transform((state) => ({
      ...state,
      version: 2 as const,
      profiles: state.profiles.map((profile) => {
        const { sealed: _sealed, credentialVersion: _version, apiKeyEnv: _env, ...rest } = profile
        return { ...rest, auth: 'legacy' as const }
      })
    }))
)
export type Catalog = z.infer<typeof catalog>
export type Profile = Catalog['profiles'][number]
