import { atom, read, update } from 'claude-code'
import type { Register, StateDollar, ThemeResult, ThemeSetArgs } from 'claude-code'

type Kind = 'clear-day' | 'clear-night' | 'cloudy' | 'rain' | 'snow' | 'storm' | 'fog'
type Activity = 'idle' | 'fail' | 'typing' | 'think' | 'bash' | 'read' | 'edit' | 'search'

const activity = atom({ plugin: 'weather-clawd', key: 'activity' } as const, 'idle')
const kind = atom({ plugin: 'weather-clawd', key: 'kind' } as const, 'clear-day')
const frame = atom({ plugin: 'weather-clawd', key: 'frame' } as const, 0)

const BODY = '#d97757'
// ---------- the weather behind the chat: clouds, raindrops, snowflakes only ----------
const rand = (() => {
  let s = 11
  return () => ((s = (s * 16807) % 2147483647) / 2147483647)
})()
const range = (n: number) => Array.from({ length: n }, (_, i) => i)

const cloud = (x: number, y: number, s: number, fill: string, delay: number, opacity = 0.05) =>
  `<g class="drift" style="animation-delay:-${delay}s"><g transform="translate(${x} ${y}) scale(${s})" fill="${fill}" opacity="${opacity}">` +
  `<ellipse cx="0" cy="0" rx="100" ry="30"/><circle cx="-35" cy="-22" r="38"/><circle cx="25" cy="-34" r="48"/><circle cx="68" cy="-10" r="30"/></g></g>`

// Rain and snow are laid out over the whole height from the first frame, each drop drawn
// twice (once a screen higher), and the layer slides down one screen and starts over, as
// Anthropic's Snow Pines does. So a still frame shows them too, and the loop has no seam.
const SCREEN = 900
const fallingLayer = (cls: string, n: number, dx: number, one: (x: number, y: number, i: number) => string) =>
  `<g class="${cls}">` +
  range(n).map(i => {
    const x = Math.round(rand() * 2000 - 200)
    const y = Math.round(rand() * SCREEN)
    return one(x, y, i) + one(x + dx, y - SCREEN, i)
  }).join('') +
  '</g>'

const drops = (n: number) =>
  ['rainA', 'rainB'].map(cls => fallingLayer(cls, n / 2, 190, (x, y) =>
    `<path d="M${x} ${y} l-6 28" stroke="#9fc3ee" stroke-opacity=".55" stroke-width="2" fill="none"/>`)).join('')

// A six-armed snowflake, like the sketch.
const FLAKE = 'M-10 0H10M-5 -8.7L5 8.7M5 -8.7L-5 8.7'
const flakes = (n: number) =>
  ['snowA', 'snowB'].map(cls => fallingLayer(cls, n / 2, 0, (x, y, i) => {
    const s = (0.6 + ((i * 37) % 11) / 10).toFixed(2)
    const turn = (i * 47) % 60
    return `<path transform="translate(${x} ${y}) scale(${s}) rotate(${turn})" d="${FLAKE}" stroke="#fff" stroke-opacity=".85" stroke-width="2.4" stroke-linecap="round" fill="none"/>`
  })).join('')

const CSS = `
.drift{animation:drift 70s ease-in-out infinite alternate}
@keyframes drift{from{transform:translateX(-140px)}to{transform:translateX(140px)}}
.rainA{animation:rain 1.3s linear infinite}
.rainB{animation:rain 1.7s linear -.6s infinite}
@keyframes rain{from{transform:translate(0,0)}to{transform:translate(-190px,900px)}}
.snowA{animation:snow 26s linear infinite,sway 9s ease-in-out infinite alternate}
.snowB{animation:snow 38s linear -11s infinite}
@keyframes snow{from{transform:translateY(0)}to{transform:translateY(900px)}}
@keyframes sway{from{translate:-20px 0}to{translate:20px 0}}
.tw{animation:tw 6s ease-in-out infinite}
@keyframes tw{0%,100%{opacity:.2}50%{opacity:.9}}
`

// ---------- weather ----------
// The weather comes from Open-Meteo (updated every 15 minutes) for the latitude and longitude
// set in the plugin's options. Left empty, the place is guessed once from the internet
// connection, through wttr.in.
const weatherUrl = (lat: number, lon: number) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
  '&current=temperature_2m,weather_code,snow_depth&daily=sunrise,sunset,snowfall_sum&timezone=auto&past_days=1&forecast_days=1'

// A latitude or longitude from the options: a number within its range, else undefined.
const coordinate = (value: unknown, limit: number) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined
}

// Weather codes are WMO's, as Open-Meteo reports them.
const CODES: Record<Exclude<Kind, 'clear-day' | 'clear-night'>, number[]> = {
  storm: [95, 96, 99],
  snow: [71, 73, 75, 77, 85, 86],
  rain: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82],
  fog: [45, 48],
  cloudy: [3],
}

// What the status line says for each code.
const WMO_TEXT: Record<number, string> = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers',
  82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail',
}

const kindFor = (code: number, hour: number): Kind => {
  for (const k of Object.keys(CODES) as (keyof typeof CODES)[]) {
    if (CODES[k].includes(code)) {
      return k
    }
  }
  return isNight(hour) ? 'clear-night' : 'clear-day'
}

// ---------- the background in layers: sky (sun or moon, stars), weather, ground ----------
// Each layer is on or off by itself, so they combine: snow at night is the moon, falling
// snow and drifts; a storm adds flashes to the rain.
// arc: how far the sun (by day) or moon (by night) is across the sky, 0 rising to 1 setting.
// ground: snow lying outside, whether or not it is snowing now; deep: 3 cm or more, else a dusting.
type Sky = { night: boolean; arc: number; ground: boolean; deep: boolean; rain: boolean; snow: boolean; storm: boolean; fog: boolean; overcast: boolean }

const STORM_CODES = CODES.storm
const SNOW_CODES = CODES.snow
const RAIN_CODES = [...CODES.rain, ...CODES.storm]
const FOG_CODES = CODES.fog
const CLOUD_CODES = CODES.cloudy

// Today's sunrise and sunset in hours (7.5 is 7:30), from the weather service; until the
// first weather check, 7:00 and 19:00.
let sunRise = 7
let sunSet = 19
// "2026-12-15T07:34" as 7.57; undefined for anything else.
const hoursOf = (time: unknown) => {
  const m = typeof time === 'string' ? /T(\d{2}):(\d{2})/.exec(time) : null
  return m === null ? undefined : Number(m[1]) + Number(m[2]) / 60
}

const isNight = (hour: number) => hour < sunRise || hour >= sunSet
// The day runs sunrise to sunset and the night sunset to sunrise; in steps of 2%.
const arcOf = (hours: number) => {
  const day = sunSet - sunRise
  const t = isNight(hours) ? ((hours - sunSet + 24) % 24) / (24 - day) : (hours - sunRise) / day
  return Math.round(Math.min(1, Math.max(0, t)) * 50) / 50
}
// Where the sun or moon stands: low on the left, high in the middle, low on the right.
const skyPos = (arc: number) => [Math.round(250 + arc * 1150), Math.round(430 - Math.sin(Math.PI * arc) * 300)] as const

const skyFor = (code: number, hour: number, snowDepth = 0, dusting = false): Sky => {
  const arc = arcOf(hour)
  const sky = {
    night: isNight(hour),
    arc,
    ground: snowDepth > 0 || dusting,
    deep: snowDepth >= 0.03,
    rain: RAIN_CODES.includes(code),
    snow: SNOW_CODES.includes(code),
    storm: STORM_CODES.includes(code),
    fog: FOG_CODES.includes(code),
    overcast: CLOUD_CODES.includes(code),
  }
  return { ...sky, overcast: sky.overcast || sky.rain || sky.snow || sky.storm || sky.fog }
}

// The sky of one of the mascot's weathers, for the demo.
const skyOfKind = (k: Kind, night: boolean, arc = 0.5): Sky => ({
  night: k === 'clear-night' ? true : k === 'clear-day' ? false : night,
  arc,
  ground: k === 'snow',
  deep: k === 'snow',
  rain: k === 'rain' || k === 'storm',
  snow: k === 'snow',
  storm: k === 'storm',
  fog: k === 'fog',
  overcast: !(k === 'clear-day' || k === 'clear-night'),
})

// The scene's name carries the layers and the arc, such as "wx-nso_25" (night, snow, overcast, halfway).
// The app takes only letters, digits, _ and - in a scene's name.
const FLAGS = { ground: 'g', deep: 'p', rain: 'r', snow: 's', storm: 't', fog: 'f', overcast: 'o' } as const
const sceneName = (s: Sky) =>
  'wx-' + (s.night ? 'n' : 'd') + (Object.keys(FLAGS) as (keyof typeof FLAGS)[]).filter(k => s[k]).map(k => FLAGS[k]).join('') + '_' + Math.round(s.arc * 50)
const skyFromName = (name: string): Sky => {
  const [f = 'ds', at = '25'] = (name.startsWith('wx-') ? name.slice(3) : 'ds').split('_')
  return { night: f[0] === 'n', arc: Math.min(1, Math.max(0, Number(at) / 50 || 0)), ground: f.includes('g'), deep: f.includes('p'), rain: f.includes('r'), snow: f.includes('s'), storm: f.includes('t'), fog: f.includes('f'), overcast: f.includes('o') }
}

const defs = (x: number, y: number) => `<defs>
<radialGradient id="sunglow"><stop offset="0" stop-color="#ffd66b" stop-opacity=".35"/><stop offset="1" stop-color="#ffd66b" stop-opacity="0"/></radialGradient>
<radialGradient id="moonglow"><stop offset="0" stop-color="#dfe6ff" stop-opacity=".22"/><stop offset="1" stop-color="#dfe6ff" stop-opacity="0"/></radialGradient>
<radialGradient id="mist"><stop offset="0" stop-color="#fff" stop-opacity=".09"/><stop offset=".6" stop-color="#fff" stop-opacity=".05"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".08"/></linearGradient>
<mask id="crescent-${x}-${y}"><rect x="0" y="0" width="1600" height="900" fill="#fff"/><circle cx="${x + 22}" cy="${y - 16}" r="44" fill="#000"/></mask>
</defs>`

const SKY_CSS = `
.sunrays{animation:spin 90s linear infinite;transform-box:fill-box;transform-origin:center}
@keyframes spin{to{transform:rotate(360deg)}}
.mistA{animation:drift 60s ease-in-out infinite alternate}
.mistB{animation:drift 85s ease-in-out -30s infinite alternate-reverse}
.ripple{animation:ripple 2.4s ease-out infinite;transform-box:fill-box;transform-origin:center}
@keyframes ripple{from{transform:scale(.15);opacity:.7}to{transform:scale(1);opacity:0}}
.flash{animation:flash 9s linear infinite}
@keyframes flash{0%,90%,93%,100%{opacity:0}91%,92%{opacity:.14}}
.bolt{animation:bolt 9s linear infinite}
@keyframes bolt{0%,90%,93%,100%{opacity:0}91%,92%{opacity:.9}}
`

const sun = (dim: number, x: number, y: number) =>
  `<g opacity="${dim}">` +
  `<circle cx="${x}" cy="${y}" r="170" fill="url(#sunglow)"/>` +
  `<g class="sunrays" stroke="#f6c453" stroke-width="5" stroke-linecap="round" opacity=".55">` +
  range(12).map(i => {
    const a = (i * Math.PI) / 6
    const p = (r: number) => `${Math.round(x + Math.cos(a) * r)} ${Math.round(y + Math.sin(a) * r)}`
    return `<path d="M${p(72)}L${p(98)}"/>`
  }).join('') +
  `</g><circle cx="${x}" cy="${y}" r="54" fill="#f6c453"/></g>`

const moon = (dim: number, x: number, y: number) =>
  `<g opacity="${dim}">` +
  `<circle cx="${x}" cy="${y}" r="150" fill="url(#moonglow)"/>` +
  `<circle cx="${x}" cy="${y}" r="50" fill="#f1eedf" mask="url(#crescent-${x}-${y})"/></g>`

const stars = range(40).map(() =>
  `<circle class="tw" style="animation-delay:-${(rand() * 6).toFixed(1)}s" cx="${Math.round(rand() * 1800 - 100)}" cy="${Math.round(rand() * 650)}" r="${(1 + rand() * 1.6).toFixed(1)}" fill="#fff"/>`).join('')

// Soft mist: wide feathered ellipses drifting at two speeds, and a haze pooling at the bottom.
const mist =
  `<rect x="0" y="420" width="1600" height="480" fill="url(#haze)"/>` +
  ([[300, 380, 'mistA'], [1100, 470, 'mistB'], [650, 600, 'mistA'], [1300, 720, 'mistB'], [200, 780, 'mistB']] as const)
    .map(([x, y, c]) => `<ellipse class="${c}" cx="${x}" cy="${y}" rx="620" ry="120" fill="url(#mist)"/>`).join('')

// Snow lying along the bottom, with a little sparkle.
const snowGround =
  `<path d="M0 900V838C150 818 250 852 400 840S650 816 800 842S1100 852 1250 830S1500 846 1600 834V900Z" fill="#cfd9e5" opacity=".9"/>` +
  `<path d="M0 900V852C180 836 300 862 470 852S720 834 880 856S1150 862 1300 846S1500 858 1600 850V900Z" fill="#eef2f7" opacity=".95"/>` +
  [120, 380, 610, 905, 1180, 1420].map((x, i) => `<circle class="tw" style="animation-delay:-${i}s" cx="${x}" cy="${848 + (i % 3) * 6}" r="2" fill="#fff"/>`).join('')

// A thin dusting: the same snow, half as high and fainter.
const dusting = `<g opacity=".7" transform="translate(0 450) scale(1 .5)">${snowGround}</g>`

// Mud along the bottom, with puddles that ripple in the rain.
const mudGround = (rippling: boolean) =>
  `<path d="M0 900V846C200 832 330 858 520 848S860 834 1040 852S1380 840 1600 846V900Z" fill="#3b2a1f"/>` +
  `<path d="M0 900V866C260 858 420 874 700 868S1200 860 1600 870V900Z" fill="#2e2018"/>` +
  ([[300, 874, 95, 9], [900, 882, 135, 11], [1360, 872, 75, 8]] as const).map(([x, y, rx, ry], i) =>
    `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="#24303b"/>` +
    `<ellipse cx="${x - rx * 0.3}" cy="${y - 2}" rx="${rx * 0.35}" ry="2" fill="#5a6b7c" opacity=".5"/>` +
    (rippling ? `<ellipse class="ripple" style="animation-delay:-${i * 0.8}s" cx="${x}" cy="${y}" rx="${rx * 0.7}" ry="${ry * 0.7}" fill="none" stroke="#9fc3ee" stroke-width="1.5"/>` : '')).join('')

const lightning =
  `<rect class="flash" x="0" y="0" width="1600" height="900" fill="#fff" opacity="0"/>` +
  `<path class="bolt" d="M620 60L570 200L615 200L560 360" stroke="#fff2a8" stroke-width="5" fill="none" stroke-linejoin="round" opacity="0"/>`

// A deck of clouds across the top. Two of them sit over the sun or moon, wherever it is, drifting
// out of step. The clouds are solid, so the sun or moon is behind them and peeks through gaps.
const DECK: readonly (readonly [number, number, number, number])[] = [
  [250, 130, 1.6, 10], [620, 90, 1.4, 50],
  [900, 170, 1.7, 22], [420, 250, 1.3, 61], [1500, 290, 1.3, 15], [760, 300, 1.2, 44],
]
const deck = (s: Sky, n: number, fill: string, opacity: number) => {
  const [sx, sy] = skyPos(s.arc)
  const cover = [[sx - 70, sy + 25, 1.8, 0], [sx + 90, sy - 15, 1.5, 35]] as const
  return [...cover, ...DECK.slice(0, n - 2)].map(([x, y, sc, d]) => cloud(x, y, sc, fill, d, opacity)).join('')
}

const cloudsFor = (s: Sky) => {
  if (s.storm) return deck(s, 8, '#2f343c', 0.97)
  if (s.rain) return deck(s, 8, '#3a4049', 0.95)
  if (s.snow) return deck(s, 6, '#454b53', 0.93)
  if (s.fog) return ''
  if (s.overcast) return deck(s, 6, '#383c42', 0.9)
  if (!s.night) return cloud(650, 200, 1.1, '#fff', 0) + cloud(1000, 120, 0.9, '#fff', 25)
  return ''
}

// Drawn once: the same drops and flakes on every redraw, so nothing jumps.
const RAIN = drops(80)
const STORM_RAIN = drops(120)
const SNOW = flakes(70)

// How much of the sun or moon shows: all of it when clear, barely any in fog.
const lightOf = (s: Sky) => (s.fog ? 0.12 : s.storm ? 0.35 : s.rain || s.snow ? 0.45 : s.overcast ? 0.6 : 1)

const svgFor = (s: Sky) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 1600 900" preserveAspectRatio="xMaxYMax slice"><style>${CSS}${SKY_CSS}</style>${defs(...skyPos(s.arc))}` +
  (s.night ? (s.overcast ? '' : stars) + moon(lightOf(s), ...skyPos(s.arc)) : sun(lightOf(s), ...skyPos(s.arc))) +
  cloudsFor(s) +
  (s.storm ? lightning : '') +
  (s.fog ? mist : '') +
  (s.rain && (s.snow || s.ground) ? mudGround(true) + `<g opacity=".55">${snowGround}</g>` : s.snow || s.deep ? snowGround : s.ground ? dusting : s.rain ? mudGround(true) : '') +
  (s.rain ? (s.storm ? STORM_RAIN : RAIN) : '') +
  (s.snow ? SNOW : '') +
  `</svg>`

const activityFor = (tool: string): Activity => {
  if (/^(Edit|Write|NotebookEdit)$/.test(tool)) return 'edit'
  if (tool === 'Read') return 'read'
  if (/^(Grep|Glob|WebSearch|WebFetch|ToolSearch)$/.test(tool) || /search|fetch/i.test(tool)) return 'search'
  if (/^(Bash|PowerShell|Monitor)$/.test(tool)) return 'bash'
  return 'think'
}

// ---------- the still weather pattern behind the chat ----------
const GLASS = { blur: 0, opacity: 0.6 }

let current: Activity = 'idle'

// The scene's name goes under both keys, as Anthropic's theme-examples does: newer engines read scene, older ones id.
async function setScene($: { theme: { set(args: ThemeSetArgs): Promise<ThemeResult> } }, scene: string): Promise<ThemeResult> {
  return $.theme.set({ backdrop: { scene, id: scene, glass: GLASS } } as unknown as ThemeSetArgs)
}

// ---------- the mascot beside the message box, in block characters ----------
const RED = '#c0392b'
const WHITE = '#f4f4f4'

// ---------- the mascot beside the message box: a little animated scene in coloured cells ----------
// The scene is a grid of cells (a character, its colour, its background); empty cells show
// what is behind. Neighbouring cells of the same colours are drawn as one Text.
type Px = { ch: string; fg?: string; bg?: string }
type Grid = (Px | undefined)[][]

const CW = 24
const CH = 11
const BX = 9
const FEET = CH - 1

const SHADE = '#b85f44'
const DARK = '#1a1a1a'
const PINK = '#f0a08c'
const GRAY = '#9aa0ad'
const LIGHT = '#e8e8e8'
const PAPER = '#f2ead8'
const INK = '#8a7f68'
const YELLOW = '#f2c14e'
const SKY = '#9fc3ee'
const GREEN = '#58d68d'
const BUBBLE = '#3a3a3a'

const grid = (): Grid => range(CH).map(() => range(CW).map(() => undefined))
const put = (g: Grid, x: number, y: number, ch: string, fg?: string, bg?: string) => {
  const row = g[y]
  if (row !== undefined && x >= 0 && x < CW) {
    row[x] = { ch, fg, bg }
  }
}
const write = (g: Grid, x: number, y: number, s: string, fg?: string, bg?: string) =>
  Array.from(s).forEach((c, i) => put(g, x + i, y, c, fg, bg))
const block = (g: Grid, x: number, y: number, w: number, h: number, bg: string) => {
  for (let j = 0; j < h; j++) write(g, x, y + j, ' '.repeat(w), undefined, bg)
}
// 0, 1, ... n, ... 1, 0, back and forth.
const pingPong = (f: number, n: number) => (f % (2 * n) < n ? f % (2 * n) : 2 * n - (f % (2 * n)))

type Eyes = 'x' | 'open' | 'blink' | 'up' | 'down' | 'shades' | 'wide' | 'flat' | 'angry'
// How he feels about your typing: curious at first, then unimpressed, then annoyed; deleting gets an eye roll.
type Mood = 'curious' | 'unimpressed' | 'annoyed' | 'eyeroll'
type Hat = 'santa' | 'rain' | 'cap' | 'night' | 'beanie' | 'cloud' | undefined
type Pose = { eyes: Eyes; dir: number; armL: boolean; armR: boolean; hat: Hat; f: number; crossed?: boolean; tap?: boolean; fuming?: boolean; step: number; dx: number; dy: number }

function mascot(g: Grid, p: Pose) {
  const x = BX + p.dx
  const y = FEET + p.dy
  ;[1, 3, 6, 8].forEach(i => {
    const up = p.tap ? i === 1 && p.f % 2 === 0 : p.step === 1 && (i === 1 || i === 6)
    put(g, x + 1 + i, y, up ? '▀' : '█', BODY)
  })
  block(g, x + 1, y - 1, 10, 1, SHADE)
  block(g, x + 1, y - 2, 10, 1, BODY)
  const cheek = p.fuming ? '#e74c3c' : PINK
  put(g, x + 2, y - 2, '•', cheek, BODY)
  put(g, x + 9, y - 2, '•', cheek, BODY)
  if (p.crossed) {
    write(g, x + 2, y - 1, '▀▀▀▀▀▀▀▀', BODY, SHADE)
  } else {
    put(g, x, p.armL ? y - 3 : y - 2, '▐', BODY)
    put(g, x + 11, p.armR ? y - 3 : y - 2, '▌', BODY)
  }
  block(g, x + 1, y - 3, 10, 1, BODY)
  if (p.eyes === 'shades') {
    write(g, x + 3, y - 3, '██▀▀██', DARK, BODY)
  } else {
    const eye = { open: '█', blink: '▁', up: '▀', down: '▄', wide: '▓', flat: '▃', angry: '▜', x: '✕' }[p.eyes]
    put(g, x + 3 + p.dir, y - 3, eye, DARK, BODY)
    put(g, x + 8 + p.dir, y - 3, p.eyes === 'angry' ? '▛' : eye, DARK, BODY)
  }
  block(g, x + 1, y - 4, 10, 1, p.hat === 'santa' ? WHITE : p.hat === 'beanie' ? '#5f6b6d' : BODY)
  if (p.hat === 'santa') {
    block(g, x + 3, y - 5, 6, 1, RED)
    write(g, x + 6, y - 6, '▄▄', RED)
    put(g, x + 8, y - 6, '●', WHITE)
  } else if (p.hat === 'rain') {
    block(g, x, y - 5, 12, 1, YELLOW)
    block(g, x + 3, y - 6, 6, 1, YELLOW)
  } else if (p.hat === 'cap') {
    // a sun cap: crown on his head, brim out to the side
    block(g, x + 2, y - 5, 8, 1, YELLOW)
    block(g, x + 10, y - 5, 3, 1, '#d4a017')
    put(g, x + 5, y - 6, '▄', YELLOW)
  } else if (p.hat === 'night') {
    block(g, x + 2, y - 5, 8, 1, '#3b4f9a')
    write(g, x + 5, y - 6, '▄▄▄▄', '#3b4f9a')
    put(g, x + 9, y - 6, '✦', YELLOW)
  } else if (p.hat === 'beanie') {
    block(g, x + 2, y - 5, 8, 1, '#7f8c8d')
    put(g, x + 6, y - 6, '●', '#aab4b8')
  }
  if (p.fuming) {
    put(g, x, y - 5 - (p.f % 2), '≈', '#cfcfcf')
    put(g, x + 11, y - 6 + (p.f % 2), '≈', '#cfcfcf')
  }
  if (p.hat === 'cloud') {
    write(g, x + 4, y - 7, '▄▄▄', '#bfc5cc')
    block(g, x + 2, y - 6, 7, 1, '#bfc5cc')
    if (p.f % 4 === 0) put(g, x + 4, y - 5, '╷', SKY)
  }
}

// ---------- what falls or drifts around him, drawn first so everything else is in front ----------
function weatherAround(g: Grid, weather: Kind, f: number) {
  const fall = (cols: number[], speed: number, ch: string, fg: string) =>
    cols.forEach((x, k) => put(g, x, (Math.floor(f * speed) + k * 3) % CH, ch, fg))
  if (weather === 'snow') fall([0, 6, 2, 22, 23, 13, 17], 0.5, '*', LIGHT)
  if (weather === 'rain') fall([0, 2, 4, 6, 22, 23, 7], 2, '╷', SKY)
  if (weather === 'storm') fall([0, 1, 3, 5, 7, 22, 23], 3, '╱', SKY)
  if (weather === 'fog') {
    ;[2, 5, 8].forEach((y, k) => write(g, (f + k * 9) % CW, y, '≈≈≈', '#5a5a5a'))
  }
  if (weather === 'clear-night') {
    ;([[0, 0], [7, 1], [12, 0], [17, 2], [23, 0], [20, 4], [2, 4]] as const).forEach(([x, y], k) =>
      put(g, x, y, (f + k) % 4 === 0 ? '✦' : '·', (f + k) % 4 === 0 ? '#ffffff' : '#8a8f9c'))
  }
}

function umbrella(g: Grid, color: string, flipped: boolean) {
  if (flipped) {
    write(g, BX - 1, 3, '▀▄▄▀▀▄▄▀▀▄▄▀▀▄', color)
  } else {
    write(g, BX + 1, 2, '▄▄▄▄▄▄▄▄▄▄', color)
    block(g, BX - 1, 3, 14, 1, color)
    write(g, BX - 1, 4, '▀ ▀ ▀ ▀ ▀ ▀ ▀ ', color)
  }
  for (let y = 4; y <= FEET - 2; y++) put(g, BX + 12, y, '│', GRAY)
  put(g, BX + 12, FEET - 1, '╯', GRAY)
}

// His outfit for the weather, kept while he works. Idle, the full weather scene has its own
// props (umbrella, sunglasses, kite), so those weathers need no hat then.
const hatFor = (act: Activity, weather: Kind): Hat => {
  const idle = act === 'idle'
  switch (weather) {
    case 'snow': return 'santa'
    case 'rain':
    case 'storm': return idle ? undefined : 'rain'
    case 'clear-day': return idle ? undefined : 'cap'
    case 'clear-night': return 'night'
    case 'fog': return 'beanie'
    case 'cloudy': return idle ? undefined : 'cloud'
  }
}

// ---------- the scenes ----------
function scene(act: Activity, weather: Kind, f: number, mood: Mood = 'curious'): Grid {
  const g = grid()
  const pose: Pose = {
    eyes: f % 9 === 0 ? 'blink' : 'open',
    dir: 0,
    armL: false,
    armR: false,
    hat: hatFor(act, weather),
    f,
    step: act === 'idle' ? Math.floor(f / 3) % 2 : 0,
    dx: 0,
    dy: 0,
  }
  const after: ((g: Grid) => void)[] = []

  weatherAround(g, weather, f)

  if (act === 'fail') {
    pose.eyes = 'x'
    pose.armL = true
    pose.armR = true
    pose.dy = 1
    pose.step = 0
    after.push(g => {
      write(g, BX + 3, 1, '▄▄▄▄', '#4a4f5a')
      block(g, BX + 1, 2, 9, 1, '#4a4f5a')
      ;[BX + 2, BX + 5, BX + 8].forEach((x, k) => put(g, x, 3 + ((f + k) % 2), '╷', SKY))
      put(g, BX + 12 + (f % 2), 5, '٥', SKY)
      const say = f % 6 < 3 ? 'oops' : 'my bad'
      block(g, 0, 4, say.length + 2, 1, BUBBLE)
      write(g, 1, 4, say, '#ff8a7a', BUBBLE)
      put(g, say.length, 5, '▀', BUBBLE)
    })
  } else if (act === 'think') {
    pose.eyes = 'up'
    pose.dir = f % 8 < 4 ? 1 : -1
    pose.armR = f % 4 < 2
    const thought = ['·', '· ·', '· · ·', '?', '? !', '!'][Math.floor(f / 2) % 6] ?? ''
    after.push(g => {
      put(g, BX + 9, 4, '∘', LIGHT)
      put(g, BX + 10, 3, '○', LIGHT)
      block(g, BX + 5, 1, 9, 2, LIGHT)
      write(g, BX + 9 - Math.floor(thought.length / 2), 1, thought, DARK, LIGHT)
    })
  } else if (act === 'bash') {
    pose.eyes = 'down'
    pose.dir = -1
    pose.armL = f % 2 === 0
    pose.armR = f % 2 === 1
    const n = f % 8
    after.push(g => {
      block(g, 1, 6, 8, 3, '#14261a')
      ;[5, 3, 6].forEach((w, i) => {
        const len = Math.min(w, Math.max(0, n * 2 - i * 5))
        write(g, 2, 6 + i, '━'.repeat(len), GREEN, '#14261a')
        if (len > 0 && len < w && f % 2 === 0) put(g, 2 + len, 6 + i, '▌', GREEN, '#14261a')
      })
      write(g, 0, 9, '▀▀▀▀▀▀▀▀▀▀', GRAY)
    })
  } else if (act === 'read') {
    pose.eyes = 'down'
    pose.dir = Math.floor(f / 2) % 2 === 0 ? -1 : 0
    pose.armL = true
    after.push(g => {
      block(g, 1, 7, 8, 2, PAPER)
      ;[7, 8].forEach(y => put(g, 5, y, '┃', INK, PAPER))
      write(g, 2, 7, '───', INK, PAPER)
      write(g, 2, 8, '── ', INK, PAPER)
      write(g, 6, 7, '───', INK, PAPER)
      write(g, 6, 8, '─ ─', INK, PAPER)
      write(g, 1, 9, '▀▀▀▀▀▀▀▀', '#8b3a3a')
      if (f % 6 === 0) put(g, 6, 6, '╱', PAPER)
    })
  } else if (act === 'edit') {
    pose.eyes = 'down'
    pose.dir = -1
    pose.armL = f % 2 === 0
    const p = f % 18
    after.push(g => {
      block(g, 1, 6, 7, 4, PAPER)
      for (let r = 0; r < 4; r++) {
        const len = Math.min(5, Math.max(0, p - r * 4))
        write(g, 2, 6 + r, '─'.repeat(len), INK, PAPER)
        if (len > 0 && len < 5) put(g, 2 + len, 6 + r, '✎', '#d08a1e', PAPER)
      }
    })
  } else if (act === 'search') {
    const sx = pingPong(f, 5)
    pose.eyes = f % 12 >= 10 ? 'wide' : 'down'
    pose.dir = sx < 3 ? -1 : 0
    pose.armL = true
    pose.step = f % 2
    after.push(g => {
      write(g, sx, 6, '╭─╮', LIGHT)
      write(g, sx, 7, '│', LIGHT)
      put(g, sx + 1, 7, ' ', undefined, '#2a4a6a')
      write(g, sx + 2, 7, '│', LIGHT)
      write(g, sx, 8, '╰─╯', LIGHT)
      put(g, sx + 3, 9, '╲', GRAY)
      if (f % 12 >= 10) put(g, sx + 1, 5, '!', YELLOW)
    })
  } else if (act === 'typing') {
    pose.dx = -1
    let say = ''
    if (mood === 'curious') {
      pose.eyes = 'down'
      pose.dir = -1
    } else if (mood === 'unimpressed') {
      pose.eyes = f % 9 === 0 ? 'blink' : 'flat'
      pose.crossed = true
      pose.tap = true
      say = '…'
    } else if (mood === 'annoyed') {
      pose.eyes = 'angry'
      pose.crossed = true
      pose.tap = true
      pose.fuming = true
      say = f % 6 < 4 ? 'tl;dr' : '!!'
    } else {
      pose.eyes = 'up'
      pose.dir = f % 2 === 0 ? 1 : -1
      say = '-_-'
    }
    after.push(g => {
      const w = (say || '•••').length + 2
      const bx = Math.min(BX + 9, CW - w)
      block(g, bx, 1, w, 1, BUBBLE)
      if (say) {
        write(g, bx + 1, 1, say, mood === 'annoyed' ? '#ff8a7a' : '#ffffff', BUBBLE)
      } else {
        ;[0, 1, 2].forEach(i => put(g, bx + 1 + i, 1, '•', i === f % 3 ? '#ffffff' : '#7a7a7a', BUBBLE))
      }
      put(g, bx + 1, 2, '▀', BUBBLE)
    })
  } else if (weather === 'snow') {
    const sip = f % 10 < 2
    pose.armR = sip
    after.push(g => {
      const my = sip ? FEET - 3 : FEET - 2
      put(g, BX + 12, my, ' ', undefined, RED)
      put(g, BX + 13, my, '◗', RED)
      put(g, BX + 12 + (f % 2), my - 1, '~', LIGHT)
      put(g, BX + 12 + ((f + 1) % 2), my - 2, '~', '#9a9a9a')
      // the snowman he built
      write(g, 2, 6, '▄▄', DARK)
      write(g, 2, 7, '••', DARK, WHITE)
      put(g, 4, 7, '▸', '#e67e22')
      block(g, 1, 8, 4, 2, WHITE)
      put(g, 2, 8, '•', DARK, WHITE)
      put(g, 2, 9, '•', DARK, WHITE)
      put(g, 0, 8, f % 8 < 4 ? '╲' : '─', '#8b5a2b')
    })
  } else if (weather === 'rain' || weather === 'storm') {
    const storm = weather === 'storm'
    if (storm) {
      pose.dx = f % 2 === 0 ? 0 : -1
      pose.eyes = 'wide'
    } else {
      pose.eyes = f % 9 === 0 ? 'blink' : 'up'
      pose.dir = f % 10 < 5 ? 0 : -1
    }
    after.push(g => {
      umbrella(g, storm ? '#7a3fa8' : '#4a78c9', storm && f % 6 === 0)
      write(g, 1, FEET, '▁▂▁', SKY)
      if (storm && f % 7 < 2) {
        ;[[4, 0, '╱'], [3, 1, '╱'], [4, 1, '━'], [4, 2, '╱'], [3, 3, '╱']].forEach(([x, y, c]) => put(g, x as number, y as number, c as string, YELLOW))
      }
    })
  } else if (weather === 'clear-day') {
    pose.eyes = 'shades'
    pose.dy = f % 25 === 0 ? -1 : 0
    const sip = f % 8 < 2
    pose.armR = sip
    after.push(g => {
      const gy = sip ? FEET - 3 : FEET - 2
      put(g, BX + 12, gy, ' ', undefined, '#f2b632')
      put(g, BX + 12, gy - 1, '╿', '#d63d3d')
    })
  } else if (weather === 'clear-night') {
    pose.eyes = 'up'
    pose.dir = -1
    pose.armL = true
    after.push(g => {
      put(g, 3, 3, '▄', '#b8bfd0')
      put(g, 4, 4, '█', '#b8bfd0')
      put(g, 5, 5, '█', '#b8bfd0')
      put(g, 6, 6, '▀', '#b8bfd0')
      write(g, 4, 7, '╱ ╲', GRAY)
      write(g, 3, 8, '╱   ╲', GRAY)
      const s = f % 16
      if (s < 5) write(g, 18 - s * 4, 0, '━━✦', '#ffffff')
    })
  } else if (weather === 'cloudy') {
    const kx = 2 + pingPong(f, 2)
    pose.eyes = 'up'
    pose.dir = -1
    pose.armL = true
    after.push(g => {
      put(g, kx + 1, 0, '▄', RED)
      write(g, kx, 1, '█', RED)
      put(g, kx + 1, 1, '█', YELLOW)
      put(g, kx + 2, 1, '█', RED)
      put(g, kx + 1, 2, '▀', RED)
      put(g, kx + 1 + (f % 2), 3, '~', RED)
      put(g, kx + 1 + ((f + 1) % 2), 4, '~', YELLOW)
      ;[0.25, 0.5, 0.75].forEach(t =>
        put(g, Math.round(kx + 2 + (BX - kx - 2) * t), Math.round(2 + (FEET - 3 - 2) * t), '·', LIGHT))
    })
  } else if (weather === 'fog') {
    pose.dir = pingPong(f, 2) - 1
    after.push(g => {
      put(g, BX + 12, FEET - 3, '▄', DARK)
      put(g, BX + 12, FEET - 2, ' ', undefined, f % 2 === 0 ? '#ffd66b' : '#e8b84a')
      put(g, BX + 13, FEET - 2, '░', '#ffd66b')
      put(g, BX + 12, FEET - 1, '░', '#ffd66b')
    })
  }

  mascot(g, pose)
  after.forEach(draw => draw(g))
  return g
}

// Each row as runs of cells that share their colours.
const runsOf = (row: (Px | undefined)[]): Px[] =>
  row.reduce<Px[]>((out, p) => {
    const q = p ?? { ch: ' ' }
    const last = out[out.length - 1]
    if (last !== undefined && last.fg === q.fg && last.bg === q.bg) {
      last.ch += q.ch
    } else {
      out.push({ ...q })
    }
    return out
  }, [])

// While you type he watches the message box; a moment after you stop, he goes back.
let lastTyped = 0
let draftLength = 0
let lastDeleted = 0

// His mood follows how long your message is, in characters.
const moodAt = (now: number): Mood =>
  now - lastDeleted < 1500 ? 'eyeroll' : draftLength < 60 ? 'curious' : draftLength < 200 ? 'unimpressed' : 'annoyed'

// When a tool call or a turn fails, he shows it for a few seconds.
let failUntil = 0
const FAIL_MS = 4000

// /mascot-demo: every scene in turn, a few seconds each, then back to the real ones.
const DEMO: readonly (readonly [Activity, Kind, string, Mood?])[] = [
  ['idle', 'snow', 'snow: hat, mug and snowman'],
  ['idle', 'rain', 'rain: under his umbrella'],
  ['idle', 'storm', 'storm: lightning, umbrella flips'],
  ['idle', 'clear-day', 'sunny: shades and juice'],
  ['idle', 'clear-night', 'night: telescope and shooting stars'],
  ['idle', 'cloudy', 'cloudy: flying a kite'],
  ['idle', 'fog', 'fog: lantern'],
  ['typing', 'snow', 'you start typing: curious', 'curious'],
  ['typing', 'snow', 'you keep typing: unimpressed', 'unimpressed'],
  ['typing', 'snow', 'a long message: annoyed', 'annoyed'],
  ['typing', 'snow', 'you delete: eye roll', 'eyeroll'],
  ['think', 'clear-day', 'Claude is thinking (sunny)'],
  ['bash', 'rain', 'Claude runs a command (rain)'],
  ['read', 'clear-night', 'Claude reads a file (night)'],
  ['edit', 'cloudy', 'Claude writes (cloudy)'],
  ['search', 'fog', 'Claude searches (fog)'],
  ['think', 'storm', 'Claude is thinking (storm)'],
  ['fail', 'snow', 'a task failed'],
]
const DEMO_STEP_MS = 5000
let weatherStatus = ''
let realScene = sceneName(skyOfKind('snow', false))
let demo: readonly [Activity, Kind, string, Mood?] | undefined
const TYPING_PAUSE = 2500

const setActivity = async ($: StateDollar, next: Activity) => {
  if (next !== current) {
    current = next
    await update($, activity, () => next)
  }
}

// The place from the internet connection, when no latitude and longitude are set.
async function guessPlace($: { process: { run(argv: string[], o: { timeoutMs: number }): Promise<{ stdout: string }> } }): Promise<readonly [number, number]> {
  const out = await $.process.run(['curl', '-s', '--max-time', '15', 'https://wttr.in/?format=j1'], { timeoutMs: 20000 })
  const area = JSON.parse(out.stdout).nearest_area?.[0]
  const lat = coordinate(area?.latitude, 90)
  const lon = coordinate(area?.longitude, 180)
  if (lat === undefined || lon === undefined) throw new Error('could not work out where you are; set latitude and longitude in the plugin options')
  return [lat, lon]
}

export const register: Register = (on, options) => {
  const setLat = coordinate(options.latitude, 90)
  const setLon = coordinate(options.longitude, 180)

  on('session.start', async ($, e, next) => {
    // The look for a weather code at the current hour; run again every few minutes, so the
    // sun gives way to the moon at dusk without waiting for the next weather check.
    let place: readonly [number, number] | undefined
    let lastCode: number | undefined
    let lastDepth = 0
    let lastDusting = false
    let applied = false
    const apply = async () => {
      if (lastCode === undefined) return
      const at = new Date(await $.clock.now())
      const hour = at.getHours() + at.getMinutes() / 60
      const scene = sceneName(skyFor(lastCode, hour, lastDepth, lastDusting))
      await update($, kind, () => kindFor(lastCode ?? 0, hour))
      // Not drawn yet just means no window is attached yet (as at startup): the look waits for it.
      if (applied && scene === realScene) return
      applied = true
      realScene = scene
      if (demo === undefined) await setScene($, realScene)
    }

    const refresh = async () => {
      try {
        if (place === undefined) {
          place = setLat !== undefined && setLon !== undefined ? [setLat, setLon] : await guessPlace($)
        }
        const out = await $.process.run(['curl', '-s', '--max-time', '15', weatherUrl(...place)], { timeoutMs: 20000 })
        const data = JSON.parse(out.stdout)
        const now = data.current
        // daily holds yesterday, then today
        const rise = hoursOf(data.daily?.sunrise?.at(-1))
        const set = hoursOf(data.daily?.sunset?.at(-1))
        if (rise !== undefined && set !== undefined && rise < set) {
          sunRise = rise
          sunSet = set
        }
        lastCode = Number(now.weather_code)
        lastDepth = Number(now.snow_depth) || 0
        // A dusting the model rounds to nothing: snow fell yesterday or today, and it is still cold.
        const fallen = ((data.daily?.snowfall_sum ?? []) as unknown[]).reduce<number>((sum, v) => sum + (Number(v) || 0), 0)
        lastDusting = fallen >= 0.2 && Number(now.temperature_2m) <= 3
        await apply()
        weatherStatus = `${WMO_TEXT[lastCode] ?? 'Weather'}, ${Math.round(Number(now.temperature_2m))}°C` + (lastDepth >= 0.01 ? ` · ${Math.round(lastDepth * 100)} cm snow` : lastDusting ? ' · a little snow' : '')
        if (demo === undefined) $.ui.status(weatherStatus)
      } catch (error) {
        $.ui.log(`weather-clawd: ${String(error)}`)
      }
    }

    await $.command.register({ name: 'mascot-demo', description: 'Show every scene the mascot has, 5 seconds each' })
    await refresh()
    $.clock.every(10 * 60 * 1000, refresh)
    $.clock.every(5 * 60 * 1000, apply)
    // Moves his legs: every tick while Claude works, every third while idle.
    $.clock.every(600, async () => {
      await update($, frame, f => (Number(f) || 0) + 1)
      if (current === 'typing' && (await $.clock.now()) - lastTyped > TYPING_PAUSE) {
        await setActivity($, 'idle')
      }
    })

    return next(e)
  })

  on('command.run', { command: 'mascot-demo' }, async $ => {
    const { night, arc } = skyFromName(realScene)
    DEMO.forEach((step, i) => {
      $.clock.after(i * DEMO_STEP_MS, () => {
        if (demo?.[1] !== step[1]) void setScene($, sceneName(skyOfKind(step[1], night, arc)))
        demo = step
        $.ui.status(`mascot demo ${i + 1}/${DEMO.length}: ${step[2]}`)
      })
    })
    $.clock.after(DEMO.length * DEMO_STEP_MS, () => {
      demo = undefined
      void setScene($, realScene)
      $.ui.status(weatherStatus || undefined)
    })
    return { text: `Showing all ${DEMO.length} scenes, 5 seconds each. The status line names each one.` }
  })

  on('prompt.edit', async ($, e, next) => {
    if (current === 'idle' || current === 'typing') {
      const now = await $.clock.now()
      draftLength = e.text.length - (e.end - e.start) + e.inputText.length
      if (e.end > e.start) lastDeleted = now
      lastTyped = now
      await setActivity($, 'typing').catch(() => {})
    }
    return next(e)
  })

  on('prompt.change', async ($, e, next) => {
    draftLength = e.text.length
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    draftLength = 0
    await setActivity($, 'think')
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    await setActivity($, activityFor(e.tool)).catch(() => {})
    const result = await next(e)
    if (result.isError === true) {
      failUntil = (await $.clock.now()) + FAIL_MS
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.reason === 'error') {
      failUntil = (await $.clock.now()) + FAIL_MS
    }
    await setActivity($, 'idle')
    return next(e)
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    if ((e.surface !== 'desktop') || e.props.plugin !== 'weather-clawd') {
      return next(e)
    }

    const { Svg } = $.ui.resolve(e)
    const name = (e.props as { scene?: unknown }).scene
    const sky = skyFromName(typeof name === 'string' ? name : '')
    return <Svg source={svgFor(sky)} alt="The weather falling behind the chat" isInteractive />
  })

  // The mascot himself, standing on the top-right edge of the message box.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.props.floatColumns < CW + 2 || e.props.floatRows < CH) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const act = demo?.[0] ?? ((await read($, activity)) as Activity)
    const weather = demo?.[1] ?? ((await read($, kind)) as Kind)
    const f = Number(await read($, frame)) || 0
    const now = await $.clock.now()
    const mood = demo?.[3] ?? moodAt(now)
    const shown: Activity = demo === undefined && now < failUntil ? 'fail' : act
    const rows = scene(shown, weather, f, mood).map(runsOf)

    return (
      <Box width={0}>
        <Box position="absolute" anchor="above" right={1} flexDirection="column">
          {rows.map(row => (
            <Box flexDirection="row">
              {row.map(({ ch, fg, bg }) => (
                <Text color={fg} backgroundColor={bg}>{ch}</Text>
              ))}
            </Box>
          ))}
        </Box>
      </Box>
    )
  })
}
