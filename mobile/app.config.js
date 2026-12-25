// Bare expo-notifications defaults to sandbox entitlements while non-dev push-token.ts reports production, silently losing TestFlight/App Store pushes.
// Derive APNs mode from release workflow env; Expo still supplies app.json, including Fastlane version/buildNumber rewrites, for everything else.
const APS_ENVIRONMENT =
  process.env.ORCA_IOS_APS_ENVIRONMENT === 'production' ? 'production' : 'development'
const ANDROID_GOOGLE_SERVICES_FILE = process.env.ORCA_ANDROID_GOOGLE_SERVICES_FILE?.trim()

const baseConfig = ({ config }) => ({
  ...config,
  // `expo run` installs a dev-client build cached for the current native fingerprint instead of
  // rebuilding; scripts/native-client.mjs populates the cache.
  buildCacheProvider: { plugin: './scripts/native-build-cache.cjs' },
  android: {
    ...config.android,
    ...(ANDROID_GOOGLE_SERVICES_FILE ? { googleServicesFile: ANDROID_GOOGLE_SERVICES_FILE } : {})
  },
  ios: {
    ...config.ios,
    entitlements: { ...config.ios?.entitlements, 'aps-environment': APS_ENVIRONMENT }
  },
  plugins: (config.plugins ?? []).map((plugin) =>
    plugin === 'expo-notifications'
      ? [
          'expo-notifications',
          {
            enableBackgroundRemoteNotifications: true,
            mode: APS_ENVIRONMENT,
            icon: './assets/notification-icon.png'
          }
        ]
      : plugin
  )
})

module.exports = (input) => {
  const config = baseConfig(input)
  if (process.env.ORCA_SELF_HOSTED !== '1') {
    return config
  }
  config.name = 'Mygorca'
  config.scheme = 'mygorca'
  config.slug = 'mygorca-mobile'
  config.android.package = 'com.mygorca.app'
  config.android.versionCode = 57
  config.android.usesCleartextTraffic = false
  config.android.permissions = []
  config.android.blockedPermissions = [
    ...config.android.blockedPermissions,
    'android.permission.RECORD_AUDIO',
    'android.permission.MODIFY_AUDIO_SETTINGS'
  ]
  if (!ANDROID_GOOGLE_SERVICES_FILE) {
    delete config.android.googleServicesFile
  } else {
    const file = require('node:path').resolve(__dirname, ANDROID_GOOGLE_SERVICES_FILE)
    const firebase = JSON.parse(require('node:fs').readFileSync(file, 'utf8'))
    if (
      firebase.private_key ||
      !firebase.client?.some(
        (client) => client.client_info?.android_client_info?.package_name === config.android.package
      )
    ) {
      throw new Error('Use a Firebase Android client file for com.mygorca.app')
    }
  }
  config.extra = { ...config.extra, mygorca: true, mygorcaPush: !!ANDROID_GOOGLE_SERVICES_FILE }
  const updateUrl = process.env.ORCA_ANDROID_UPDATE_URL?.trim()
  if (updateUrl) {
    const url = new URL(updateUrl)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      /[?#]/.test(updateUrl) ||
      /(^|\.)(onorca|orca)\.dev\.*$/i.test(url.hostname)
    ) {
      throw new Error(
        'ORCA_ANDROID_UPDATE_URL must be a private HTTPS URL without credentials, query or fragment'
      )
    }
    config.extra.mygorcaAndroidUpdateUrl = url.href
  }
  config.plugins = config.plugins.map((plugin) => {
    if (!Array.isArray(plugin)) {
      return plugin
    }
    const [name, options] = plugin
    if (name === 'expo-build-properties') {
      return [name, { ...options, android: { ...options.android, usesCleartextTraffic: false } }]
    }
    if (name === 'expo-image-picker' || name === 'expo-camera') {
      return [name, { ...options, microphonePermission: false }]
    }
    return plugin
  })
  config.plugins.push('./plugins/mygorca-android.js')
  return config
}
