import type { ConfigContext, ExpoConfig } from 'expo/config'

/**
 * D30 / G11: development builds install beside the TestFlight app. Unless APP_VARIANT is
 * `production`, the bundle ID gains `.dev` and the name " Dev". Everything else, including the
 * serverUrl and buildNumber the TestFlight script writes into app.json, comes from app.json.
 */
export function variantConfig(
  config: Partial<ExpoConfig>,
  variant: string | undefined,
): ExpoConfig {
  const { name, slug, ios } = config
  if (name === undefined || slug === undefined || ios?.bundleIdentifier === undefined)
    throw new Error('app.json must set expo.name, expo.slug and expo.ios.bundleIdentifier')
  if (variant === 'production') return { ...config, name, slug }
  return {
    ...config,
    name: `${name} Dev`,
    slug,
    ios: { ...ios, bundleIdentifier: `${ios.bundleIdentifier}.dev` },
  }
}

// The app compiles without Node types; Expo evaluates this file under Node.
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env

export default ({ config }: ConfigContext): ExpoConfig => variantConfig(config, env?.APP_VARIANT)
