export async function privateAndroidUpdateFetch(): Promise<typeof fetch> {
  return (await import('expo/fetch')).fetch
}
