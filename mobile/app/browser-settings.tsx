import { selfHosted } from '../src/distribution'
import { Redirect } from 'expo-router'
import BrowserSettings from '../src/settings/browser-settings-screen'
export default function BrowserSettingsRoute() {
  return selfHosted ? <Redirect href="/settings" /> : <BrowserSettings />
}
