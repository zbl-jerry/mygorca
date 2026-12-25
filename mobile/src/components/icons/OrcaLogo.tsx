import { Image } from 'react-native'

export function OrcaLogo({ size = 24 }: { size?: number }) {
  return (
    <Image
      source={require('../../../assets/splash-icon.png')}
      style={{ width: size, height: size }}
    />
  )
}
