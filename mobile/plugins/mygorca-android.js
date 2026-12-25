const { withAndroidManifest, withMainApplication, AndroidConfig } = require('expo/config-plugins')

module.exports = function withMygorcaAndroid(config) {
  // React Native sends the Relay credential on open, after OkHttp has handled any redirects.
  config = withMainApplication(config, (mod) => {
    const start = '    loadReactNative(this)'
    const hook = 'com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder'
    const source = mod.modResults.contents
    if (!source.includes(start) || mod.modResults.language !== 'kt') {
      throw new Error('Review the Expo MainApplication template before enabling Relay credentials')
    }
    if (!source.includes(hook)) {
      mod.modResults.contents = source.replace(
        start,
        `    ${hook} { it.followRedirects(false).followSslRedirects(false) }\n${start}`
      )
    }
    return mod
  })
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults)
    app.$['android:usesCleartextTraffic'] = 'false'
    if (!config.extra.mygorcaPush) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools'
      app.provider ??= []
      app.provider.push({
        $: {
          'android:name': 'com.google.firebase.provider.FirebaseInitProvider',
          'android:authorities': '${applicationId}.firebaseinitprovider',
          'tools:node': 'remove'
        }
      })
      app['meta-data'] ??= []
      app['meta-data'].push({
        $: {
          'android:name': 'firebase_messaging_auto_init_enabled',
          'android:value': 'false'
        }
      })
    }
    return mod
  })
}
