// Learn more https://docs.expo.dev/guides/customizing-metro
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const repoRoot = path.resolve(__dirname, '..')

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname)

// @gym-next/core is a file:../core link; its own dependency (zod) lives in the repo root's
// node_modules, so run `npm install` at the repo root before bundling.
config.watchFolders = [path.join(repoRoot, 'core'), path.join(repoRoot, 'node_modules')]
config.resolver.nodeModulesPaths = [
  path.join(__dirname, 'node_modules'),
  path.join(repoRoot, 'node_modules'),
]

module.exports = config
