import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import resolveConfig, { variantConfig } from '../app.config.ts'

const PRODUCTION_ID = 'io.github.michaelportale.opengym'
const appJson = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')) as {
  expo: Parameters<typeof variantConfig>[0]
}
const context = (config = appJson.expo) => ({
  projectRoot: '.',
  staticConfigPath: 'app.json',
  packageJsonPath: 'package.json',
  config,
})

describe('app config (D30)', () => {
  it('app config uses dev bundle id unless production', () => {
    expect(appJson.expo.ios?.bundleIdentifier).toBe(PRODUCTION_ID)
    for (const variant of [undefined, '', 'development', 'preview']) {
      const config = variantConfig(appJson.expo, variant)
      expect(config.ios?.bundleIdentifier, String(variant)).toBe(`${PRODUCTION_ID}.dev`)
      expect(config.name).toBe(`${appJson.expo.name} Dev`)
    }
    const production = variantConfig(appJson.expo, 'production')
    expect(production.ios?.bundleIdentifier).toBe(PRODUCTION_ID)
    expect(production.name).toBe(appJson.expo.name)
    // The default export reads APP_VARIANT; the test runner sets none, so it is the dev variant.
    expect(resolveConfig(context()).ios?.bundleIdentifier).toBe(`${PRODUCTION_ID}.dev`)
  })

  it('keeps what the TestFlight script writes into app.json', () => {
    const edited = {
      ...appJson.expo,
      ios: { ...appJson.expo.ios, buildNumber: '202612071200' },
      extra: { ...appJson.expo.extra, serverUrl: 'https://gym.example.ts.net' },
    }
    const config = variantConfig(edited, 'production')
    expect(config.ios?.buildNumber).toBe('202612071200')
    expect(config.extra?.serverUrl).toBe('https://gym.example.ts.net')
    expect(config.plugins).toEqual(appJson.expo.plugins)
    expect(config.ios?.config).toEqual(appJson.expo.ios?.config)
  })

  it('build number is a positive integer string', () => {
    for (const variant of ['production', undefined]) {
      const buildNumber = variantConfig(appJson.expo, variant).ios?.buildNumber
      expect(typeof buildNumber).toBe('string')
      expect(buildNumber).toMatch(/^[1-9]\d*$/)
    }
  })

  it('refuses an app.json without a bundle ID', () => {
    expect(() => variantConfig({ name: 'x', slug: 'x' }, 'production')).toThrow(/bundleIdentifier/)
  })

  it('keeps the microphone text that voice needs (step 9b)', () => {
    const plugins = (appJson.expo.plugins ?? []) as unknown[]
    const options = (name: string) =>
      (
        plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === name) as
          | [string, Record<string, unknown>]
          | undefined
      )?.[1]
    expect(options('expo-speech-recognition')?.microphonePermission).toMatch(/stays on this phone/)
    // The image picker deletes the text when its own option is `false`, after every other
    // plugin has set it; iOS then ends the app the moment the microphone is asked for.
    expect(options('expo-image-picker')?.microphonePermission).not.toBe(false)
  })
})
