// Type definitions for @robinkirch/dice-box 2.x

export type DieSides = number | string

export interface RollObject {
	sides: DieSides
	qty?: number
	modifier?: number
	theme?: string
	themeColor?: string
	groupId?: number
	rollId?: number | string
	data?: string
}

export type Notation = string | RollObject | Array<string | RollObject>

export interface DieResult {
	sides: DieSides
	dieType: string
	groupId: number
	rollId: number | string
	/** globally unique id of the die (same on every client) */
	dieId: string
	/** for percentile rolls: id of the paired d10 */
	partnerDieId?: string
	theme: string
	themeColor: string
	value: number
	data?: string
}

export interface GroupResult {
	id?: number
	qty: number
	sides: DieSides
	modifier: number
	value: number
	rolls: DieResult[]
	[key: string]: unknown
}

export interface ThemeConfig {
	name?: string
	systemName: string
	diceAvailable: string[]
	diceExtended?: Record<string, string>
	extends?: string
	meshFile?: string
	material: Record<string, unknown>
	basePath: string
	meshFilePath: string
	meshName: string
	theme: string
	[key: string]: unknown
}

export interface Arena {
	size: number
	aspect: number
}

export interface RecordedDie {
	dieId: string
	sides?: DieSides
	dieType?: string
	theme?: string
	themeColor?: string
	meshName?: string
	colorSuffix?: string
	partnerOf?: string
	virtual?: boolean
	value: number
	startFrame: number
	/** 7 floats per frame: px, py, pz, qx, qy, qz, qw */
	frames: Float32Array
	/** resting transform: px, py, pz, qx, qy, qz, qw */
	final: number[] | null
}

export interface Collision {
	frame: number
	a: string
	b: string
	force: number
}

export interface Recording {
	format: 'dice-box-recording'
	version: number
	id: string
	clientId: string
	createdAt: number
	mode: 'roll' | 'add'
	seed: number
	notation: Notation
	theme: string
	themeColor: string
	/** board revision this roll was simulated against */
	baseRevision: number
	arena: Arena
	frameRate: number
	/** playback length in ms */
	duration: number
	dice: RecordedDie[]
	rolls: Array<DieResult & { groupUid: string }>
	groups: Array<Record<string, unknown> & { uid: string }>
	collisions: Collision[]
}

export interface Snapshot {
	format: 'dice-box-snapshot'
	version: number
	revision: number
	arena: Arena
	clientId: string
	opIds: string[]
	dice: Array<Omit<RecordedDie, 'frames'>>
	rolls: Array<DieResult & { groupUid: string }>
	groups: Array<Record<string, unknown> & { uid: string }>
}

export type Operation =
	| { type: 'recording', id: string, baseRevision: number, clientId: string, recording: Recording }
	| { type: 'remove', id: string, baseRevision: number, clientId: string, dieIds: string[] }
	| { type: 'clear', id: string, baseRevision: number, clientId: string }

export interface DesyncInfo {
	type: string
	id: string
	expected: number
	actual: number
}

export interface DiceBoxConfig {
	/** css selector of the element the canvas is appended to (default: body) */
	container?: string | null
	id?: string
	assetPath?: string
	origin?: string
	theme?: string
	themeColor?: string
	preloadThemes?: string[]
	externalThemes?: Record<string, string>
	scale?: number
	delay?: number
	offscreen?: boolean
	suspendSimulation?: boolean
	enableShadows?: boolean
	shadowTransparency?: number
	/** default 1024 on touch devices, 2048 otherwise */
	shadowMapSize?: number
	lightIntensity?: number
	/** fixed width/depth ratio of the dice box. Use the same value on every client for multiplayer. */
	arenaAspect?: number | null
	devicePixelRatio?: number
	maxDevicePixelRatio?: number
	preserveDrawingBuffer?: boolean
	collisionThreshold?: number
	clientId?: string
	// physics
	gravity?: number
	mass?: number
	friction?: number
	restitution?: number
	linearDamping?: number
	angularDamping?: number
	spinForce?: number
	throwForce?: number
	startingHeight?: number
	settleTimeout?: number
	// callbacks
	onBeforeRoll?: (notation: RollObject[]) => void
	onDieComplete?: (die: DieResult) => void
	onRollComplete?: (results: GroupResult[]) => void
	onRemoveComplete?: (die: DieResult) => void
	onThemeConfigLoaded?: (theme: ThemeConfig) => void
	onThemeLoaded?: (theme: ThemeConfig) => void
	onCollision?: (a: string, b: string, force: number) => void
	/** a local roll was simulated - broadcast it, other clients call playRecording() */
	onRollRecorded?: (recording: Recording) => void
	/** every local board change (roll/add, remove, clear) - broadcast it, other clients call applyOperation() */
	onOperation?: (operation: Operation) => void
	onDesync?: (info: DesyncInfo) => void
}

export interface RollOptions {
	theme?: string
	themeColor?: string
	newStartPoint?: boolean
}

export default class DiceBox {
	constructor(config?: DiceBoxConfig)
	config: Required<Omit<DiceBoxConfig, `on${string}`>>
	canvas?: HTMLCanvasElement
	isVisible: boolean
	readonly arena: Arena
	readonly revision: number

	onBeforeRoll: NonNullable<DiceBoxConfig['onBeforeRoll']>
	onDieComplete: NonNullable<DiceBoxConfig['onDieComplete']>
	onRollComplete: NonNullable<DiceBoxConfig['onRollComplete']>
	onRemoveComplete: NonNullable<DiceBoxConfig['onRemoveComplete']>
	onThemeConfigLoaded: NonNullable<DiceBoxConfig['onThemeConfigLoaded']>
	onThemeLoaded: NonNullable<DiceBoxConfig['onThemeLoaded']>
	onCollision: NonNullable<DiceBoxConfig['onCollision']>
	onRollRecorded: NonNullable<DiceBoxConfig['onRollRecorded']>
	onOperation: NonNullable<DiceBoxConfig['onOperation']>
	onDesync: NonNullable<DiceBoxConfig['onDesync']>

	init(): Promise<this>
	roll(notation: Notation, options?: RollOptions): Promise<DieResult[]>
	add(notation: Notation, options?: RollOptions): Promise<DieResult[]>
	reroll(notation: DieResult | DieResult[], options?: { remove?: boolean, hide?: boolean, newStartPoint?: boolean }): Promise<DieResult[]>
	remove(notation: DieResult | DieResult[], options?: { hide?: boolean }): Promise<DieResult[]>
	clear(): this
	getRollResults(): GroupResult[]

	/** play a recording from another client (queued) */
	playRecording(recording: Recording | string): Promise<DieResult[]>
	/** apply an operation from another client's onOperation (queued, duplicates are ignored) */
	applyOperation(operation: Operation | string): Promise<unknown>
	/** board state incl. dice still animating - send to late joiners */
	getSnapshot(): Snapshot
	/** replace the board with a snapshot (queued) */
	loadSnapshot(snapshot: Snapshot | string): Promise<GroupResult[]>
	/** resolves when every queued operation has finished */
	idle(): Promise<void>

	loadTheme(theme: string): Promise<ThemeConfig | undefined>
	getThemeConfig(theme: string): Promise<ThemeConfig>
	updateConfig(options: Partial<DiceBoxConfig>): Promise<this>
	show(): this
	hide(className?: string): this
	/** @deprecated resizing is automatic */
	resizeWorld(): this
	destroy(): Promise<void>

	static encodeRecording(recording: Recording): string
	static decodeRecording(data: string | object): Recording
	static encodeOperation(operation: Operation): string
	static decodeOperation(data: string | object): Operation
}
