import Constants from 'expo-constants'

const config = Constants.expoConfig
export const selfHosted =
  config?.android?.package === 'com.mygorca.app' || config?.extra?.mygorca === true
export const pushConfigured = !selfHosted || config?.extra?.mygorcaPush === true
