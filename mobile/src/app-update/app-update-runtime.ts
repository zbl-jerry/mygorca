import { selfHosted } from '../distribution'
import Constants from 'expo-constants'
import * as Linking from 'expo-linking'
import { useSyncExternalStore } from 'react'
import {
  githubReleaseAndroidUpdateSource,
  isAllowedGithubReleaseUrl,
  isValidSelfHostedGithubRepo,
  privateAndroidUpdateSource,
  savePrivateApk
} from './private-android-update-source'
import { translate } from '../i18n/mobile-i18n'
import { Alert, AppState, Platform } from 'react-native'
import { OrcaPlayStorePresence } from '../../modules/orca-play-store-presence/src'
import {
  loadAppUpdatePreferences,
  saveAppUpdateCheck,
  saveDismissedAppUpdateVersion
} from '../storage/app-update-preferences'
import { appStoreUpdateSource } from './app-store-update-source'
import { createAppUpdateChecker, type AppUpdateState } from './app-update-checker'
import type { AppUpdateSource } from './app-update-source'
import {
  ANDROID_RELEASE_TAG_PREFIX,
  createGithubReleaseUpdateSource,
  RETIRED_ANDROID_RELEASE_TAG_PREFIX
} from './github-release-update-source'

// expoConfig is embedded binary manifest because app does not use expo-updates; SDK 55 removed nativeAppVersion. Revisit version source if adopting OTA updates.
export const installedAppVersion: string | null = Constants.expoConfig?.version ?? null

/** With the native build id, which app.json holds as iOS buildNumber or Android versionCode. */
export const installedAppVersionLabel = ((): string => {
  const { expoConfig } = Constants
  const build =
    Platform.OS === 'ios' ? expoConfig?.ios?.buildNumber : expoConfig?.android?.versionCode
  const version = `v${installedAppVersion ?? '?.?.?'}`
  return build ? `${version} (${String(build)})` : version
})()

/** The GitHub APK's package. Orca moved to Google Play as dev.orca.app, so this app gets no more updates. */
export const isRetiredGithubAndroidApp =
  Platform.OS === 'android' && Constants.expoConfig?.android?.package === 'com.stably.orca.mobile'

/** Play delivers this install's updates and forbids other update channels. */
export const isGooglePlayInstall =
  Platform.OS === 'android' && (OrcaPlayStorePresence?.isInstalledByPlayStore() ?? false)

/** The channel that installed this binary. */
function resolveAppUpdateSource(): AppUpdateSource | null {
  if (selfHosted) {
    if (Platform.OS !== 'android' || isGooglePlayInstall) {
      return null
    }
    return (
      privateAndroidUpdateSource(Constants.expoConfig?.extra?.mygorcaAndroidUpdateUrl) ??
      githubReleaseAndroidUpdateSource(
        Constants.expoConfig?.extra?.mygorcaAndroidGithubRepo,
        Boolean(Constants.expoConfig?.extra?.mygorcaPush)
      )
    )
  }
  if (Platform.OS === 'android') {
    if (isGooglePlayInstall) {
      return null
    }
    return createGithubReleaseUpdateSource(
      (input, init) => fetch(input, init),
      isRetiredGithubAndroidApp ? RETIRED_ANDROID_RELEASE_TAG_PREFIX : ANDROID_RELEASE_TAG_PREFIX
    )
  }
  if (Platform.OS === 'ios') {
    return appStoreUpdateSource
  }
  return null
}

const appUpdateSource = resolveAppUpdateSource()

/** False where no channel can be asked, so there is nothing to check by hand. */
export const canCheckForAppUpdates = appUpdateSource !== null

export const appUpdateChecker = createAppUpdateChecker({
  source: appUpdateSource,
  installedVersion: selfHosted
    ? (Constants.expoConfig?.android?.versionCode?.toString() ?? null)
    : installedAppVersion,
  now: () => Date.now(),
  setTimer: (run, delayMs) => setTimeout(run, delayMs),
  clearTimer: (handle) => clearTimeout(handle),
  subscribeForeground: (onForeground) => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        onForeground()
      }
    })
    return () => subscription.remove()
  },
  loadPreferences: loadAppUpdatePreferences,
  saveCheck: saveAppUpdateCheck,
  saveDismissedVersion: saveDismissedAppUpdateVersion
})

export function useAppUpdateState(): AppUpdateState {
  return useSyncExternalStore(appUpdateChecker.subscribe, appUpdateChecker.getSnapshot)
}

let savingApk = false
export function openAppUpdate(url: string): void {
  if (selfHosted) {
    const update = appUpdateChecker.getSnapshot().available
    if (!update || update.url !== url) {
      return
    }
    const hasPrivateEndpoint = Boolean(Constants.expoConfig?.extra?.mygorcaAndroidUpdateUrl)
    if (!hasPrivateEndpoint) {
      const githubRepo = Constants.expoConfig?.extra?.mygorcaAndroidGithubRepo
      if (isValidSelfHostedGithubRepo(githubRepo) && isAllowedGithubReleaseUrl(url, githubRepo)) {
        void Linking.openURL(url).catch(() => {})
      }
      return
    }
    if (savingApk) {
      return
    }
    savingApk = true
    void savePrivateApk(url, update.version)
      .then((saved) => {
        if (saved) {
          Alert.alert(
            'Mygorca',
            translate(
              'appUpdate.apkSaved',
              'Open the saved APK in your file manager to install the update.'
            )
          )
        }
      })
      .catch(() =>
        Alert.alert('Mygorca', translate('appUpdate.apkFailed', 'Could not save the APK.'))
      )
      .finally(() => {
        savingApk = false
      })
    return
  }
  void Linking.openURL(url).catch(() => {})
}
