import path from 'node:path'
import fs from 'node:fs'
import { defineConfig } from 'vite'

const root = import.meta.dirname

// the library ships its static assets (ammo wasm + default theme) in dist/assets.
// Consumers copy them with `npx dice-box-assets`.
const copyAssets = () => ({
	name: 'dice-box-copy-assets',
	apply: 'build',
	closeBundle() {
		const from = path.resolve(root, 'public/assets/dice-box')
		const to = path.resolve(root, 'dist/assets')
		fs.rmSync(to, { recursive: true, force: true })
		fs.cpSync(from, to, { recursive: true })
	}
})

export default defineConfig({
	// dev server serves the playground (index.html) and public/ assets
	publicDir: 'public',
	worker: {
		format: 'es',
		rollupOptions: {
			// workers are inlined as blob URLs and cannot load sibling chunks
			// (Babylon loads shaders via dynamic import) - keep each worker in one file
			output: { inlineDynamicImports: true },
		},
	},
	build: {
		copyPublicDir: false,
		sourcemap: true,
		target: 'es2022',
		lib: {
			entry: path.resolve(root, 'src/index.js'),
			formats: ['es'],
			fileName: () => 'dice-box.es.js',
		},
		rollupOptions: {
			// Babylon is a dependency: let the consuming app's bundler resolve and dedupe it.
			// (inline workers are built separately and stay self-contained)
			external: [/^@babylonjs\//],
			output: {
				chunkFileNames: '[name].js',
			},
		},
	},
	plugins: [copyAssets()],
})
