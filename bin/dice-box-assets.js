#!/usr/bin/env node
// Copy the dice-box static assets (ammo wasm + themes) into your app's static folder.
//   npx dice-box-assets                  -> ./public/assets/dice-box
//   npx dice-box-assets static/dice      -> ./static/dice
// Non-interactive on purpose: works in CI, pnpm, yarn and bun.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(pkgRoot, 'dist', 'assets')
const target = path.resolve(process.cwd(), process.argv[2] || 'public/assets/dice-box')

if (!fs.existsSync(source)) {
	console.error(`dice-box-assets: no assets found at ${source}. Is the package built?`)
	process.exit(1)
}

fs.mkdirSync(target, { recursive: true })
fs.cpSync(source, target, { recursive: true })
console.log(`dice-box-assets: copied assets to ${path.relative(process.cwd(), target) || '.'}`)
console.log(`Set assetPath to the public URL of that folder, e.g. '/assets/dice-box/'.`)
