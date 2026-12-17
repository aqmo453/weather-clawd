import { atom, read, update } from 'claude-code'
import type { Register, StateDollar, ThemeResult, ThemeSetArgs } from 'claude-code'

type Kind = 'clear-day' | 'clear-night' | 'cloudy' | 'rain' | 'snow' | 'storm' | 'fog'
type Activity = 'idle' | 'fail' | 'done' | 'typing' | 'think' | 'bash' | 'read' | 'edit' | 'search'
  | 'web' | 'agent' | 'plan' | 'test' | 'git' | 'install'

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
// Celebrations over the sky, each with its own letter in the scene's name.
type Party = 'fireworks' | 'confetti' | 'stars' | 'balloons'
const PARTY_LETTER = { fireworks: 'y', confetti: 'c', stars: 'k', balloons: 'b' } as const
type Sky = { night: boolean; arc: number; ground: boolean; deep: boolean; rain: boolean; snow: boolean; storm: boolean; fog: boolean; overcast: boolean; party?: Party }

const STORM_CODES = CODES.storm
const SNOW_CODES = CODES.snow
const RAIN_CODES = [...CODES.rain, ...CODES.storm]
const FOG_CODES = CODES.fog
const CLOUD_CODES = CODES.cloudy

// Today's sunrise and sunset in hours (7.5 is 7:30), from the weather service; until the
// first weather check, 7:00 and 19:00.
let sunRise = 7
let sunSet = 19
// Under 12°C: no sunglasses and cold drink on a sunny day; a beanie on clear or cloudy ones.
let cold = false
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
  'wx-' + (s.night ? 'n' : 'd') + (Object.keys(FLAGS) as (keyof typeof FLAGS)[]).filter(k => s[k]).map(k => FLAGS[k]).join('') + (s.party ? PARTY_LETTER[s.party] : '') + '_' + Math.round(s.arc * 50)
const skyFromName = (name: string): Sky => {
  const [f = 'ds', at = '25'] = (name.startsWith('wx-') ? name.slice(3) : 'ds').split('_')
  return { night: f[0] === 'n', arc: Math.min(1, Math.max(0, Number(at) / 50 || 0)), ground: f.includes('g'), deep: f.includes('p'), rain: f.includes('r'), snow: f.includes('s'), storm: f.includes('t'), fog: f.includes('f'), overcast: f.includes('o'), party: (Object.keys(PARTY_LETTER) as Party[]).find(k => f.includes(PARTY_LETTER[k])) }
}

const defs = (x: number, y: number) => `<defs>
<radialGradient id="sunglow"><stop offset="0" stop-color="#ffd66b" stop-opacity=".35"/><stop offset="1" stop-color="#ffd66b" stop-opacity="0"/></radialGradient>
<radialGradient id="boltglow"><stop offset="0" stop-color="#e8e2ff" stop-opacity=".55"/><stop offset="1" stop-color="#e8e2ff" stop-opacity="0"/></radialGradient>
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
/* lightning: two bolts out of step, each lighting the clouds and the sky a little. It rises
   over a fifth of a second and fades over most of a second, never a hard flash, since the app
   holds a scene still if it flashes */
.strikeA{animation:strike 7s ease-out infinite}
.strikeB{animation:strike 7s ease-out -3.4s infinite}
@keyframes strike{0%,63%,79%,100%{opacity:0}66%,69%{opacity:1}}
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

// Each strike: a glow in the clouds (drawn behind them), a bolt, and a faint lift of the sky.
const STRIKES = [['strikeA', 600, 'M620 60L570 200L615 200L560 360'], ['strikeB', 1060, 'M1080 80L1035 210L1075 210L1020 380']] as const
const cloudGlow = STRIKES.map(([c, x]) =>
  `<ellipse class="${c}" cx="${x}" cy="160" rx="280" ry="130" fill="url(#boltglow)" opacity="0"/>`).join('')
const lightning = STRIKES.map(([c, , d]) =>
  `<g class="${c}" opacity="0"><rect x="0" y="0" width="1600" height="900" fill="#fff" opacity=".05"/>` +
  `<path d="${d}" stroke="#fff6c8" stroke-width="6" fill="none" stroke-linejoin="round"/>` +
  `<path d="${d}" stroke="#fff6c8" stroke-width="18" fill="none" stroke-linejoin="round" opacity=".18"/></g>`).join('')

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

// The celebrations are scattered by hand-made "randomness": the same numbers every time, so nothing jumps on a
// redraw, but no two pieces are alike in place, size, speed or timing.
const rnd = (i: number, k: number) => {
  const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453
  return v - Math.floor(v)
}
const spread = (i: number, k: number, lo: number, hi: number) => lo + rnd(i, k) * (hi - lo)
const CONFETTI_COLOURS = ['#ffd166', '#ff6b9d', '#7ee0ff', '#a5f07a', '#c79bff', '#ff9f5a']
const colourOf = (i: number) => CONFETTI_COLOURS[Math.floor(rnd(i, 9) * CONFETTI_COLOURS.length)]

// Fireworks: rings of sparks, each its own size, colour and rhythm, bursting at scattered places.
const fireworks =
  `<style>.fw{animation:fw 1.8s ease-out infinite}@keyframes fw{0%{transform:scale(.05);opacity:0}8%{opacity:1}65%{transform:scale(1);opacity:.9}100%{transform:scale(1.15) translateY(14px);opacity:0}}</style>` +
  Array.from({ length: 9 }, (_, i) => {
    const [x, y, size, rays] = [spread(i, 1, 130, 1470), spread(i, 2, 90, 520), spread(i, 3, 0.55, 1.15), 10 + Math.floor(rnd(i, 4) * 9)]
    const colour = colourOf(i + 3)
    return `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) scale(${size.toFixed(2)})"><g class="fw" opacity="0" style="animation-delay:-${spread(i, 5, 0, 2.6).toFixed(2)}s;animation-duration:${spread(i, 6, 1.4, 2.4).toFixed(2)}s">` +
      Array.from({ length: rays }, (_, n) => {
        const a = (n * 2 * Math.PI) / rays
        const [dx, dy] = [Math.cos(a), Math.sin(a)]
        return `<path d="M${(dx * 55).toFixed(1)} ${(dy * 55).toFixed(1)}L${(dx * 105).toFixed(1)} ${(dy * 105).toFixed(1)}" stroke="${colour}" stroke-width="5" stroke-linecap="round"/>` +
          `<circle cx="${(dx * 132).toFixed(1)}" cy="${(dy * 132).toFixed(1)}" r="4" fill="#fff"/>`
      }).join('') + `</g></g>`
  }).join('')

// Confetti: paper falling and turning, drifting sideways, every piece its own size and speed.
const confetti =
  `<style>.cf{animation:cf 3.2s linear infinite}@keyframes cf{0%{transform:translate(0,-40px) rotate(0)}100%{transform:translate(var(--dx),960px) rotate(var(--turn))}}</style>` +
  Array.from({ length: 70 }, (_, i) =>
    `<g transform="translate(${spread(i, 1, 0, 1600).toFixed(0)} 0)"><rect class="cf" x="0" y="0" width="${spread(i, 2, 7, 17).toFixed(0)}" height="${spread(i, 3, 10, 24).toFixed(0)}" rx="2" fill="${colourOf(i)}" style="--dx:${spread(i, 4, -140, 140).toFixed(0)}px;--turn:${spread(i, 5, -900, 900).toFixed(0)}deg;animation-delay:-${spread(i, 6, 0, 5).toFixed(2)}s;animation-duration:${spread(i, 7, 2.2, 4.6).toFixed(2)}s;transform-box:fill-box;transform-origin:center"/></g>`).join('')

// Sparkles: gold four-point stars of every size that pop in and out at scattered places and times.
const stars4 =
  `<style>.sp{animation:sp 1.4s ease-in-out infinite}@keyframes sp{0%,100%{transform:scale(0) rotate(0);opacity:0}50%{transform:scale(1) rotate(25deg);opacity:1}}</style>` +
  Array.from({ length: 22 }, (_, i) =>
    `<g transform="translate(${spread(i, 1, 60, 1540).toFixed(0)} ${spread(i, 2, 50, 620).toFixed(0)}) scale(${spread(i, 3, 0.35, 1.3).toFixed(2)})"><g class="sp" opacity="0" style="animation-delay:-${spread(i, 4, 0, 3).toFixed(2)}s;animation-duration:${spread(i, 5, 0.9, 2.2).toFixed(2)}s">` +
    `<path d="M0 -26L6 -6L26 0L6 6L0 26L-6 6L-26 0L-6 -6Z" fill="${rnd(i, 6) > 0.5 ? '#fff3b0' : '#ffd166'}"/></g></g>`).join('')

// Balloons: of every colour and size, rising at their own pace and swaying their own way, starting at scattered times.
const balloons =
  `<style>.bl{animation:bl 5s ease-in infinite}@keyframes bl{0%{transform:translate(0,0);opacity:0}6%{opacity:1}35%{transform:translate(var(--sx),-380px)}70%{transform:translate(calc(var(--sx) * -0.6),-780px)}100%{transform:translate(calc(var(--sx) * 0.5),-1150px);opacity:1}}</style>` +
  Array.from({ length: 13 }, (_, i) =>
    `<g transform="translate(${spread(i, 1, 70, 1530).toFixed(0)} 900) scale(${spread(i, 2, 0.6, 1.35).toFixed(2)})"><g class="bl" opacity="0" style="--sx:${spread(i, 3, -70, 70).toFixed(0)}px;animation-delay:-${spread(i, 4, 0, 6).toFixed(2)}s;animation-duration:${spread(i, 5, 4.2, 8).toFixed(2)}s">` +
    `<path d="M0 44Q-8 90 2 140" stroke="#cfd6e4" stroke-width="2" fill="none"/>` +
    `<ellipse cx="0" cy="0" rx="34" ry="44" fill="${colourOf(i + 5)}"/><ellipse cx="-11" cy="-16" rx="7" ry="11" fill="#fff" opacity=".35"/></g></g>`).join('')

const PARTIES: Record<Party, string> = { fireworks, confetti, stars: stars4, balloons }

const svgFor = (s: Sky) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 1600 900" preserveAspectRatio="xMaxYMax slice"><style>${CSS}${SKY_CSS}</style>${defs(...skyPos(s.arc))}` +
  (s.night ? (s.overcast ? '' : stars) + moon(lightOf(s), ...skyPos(s.arc)) : sun(lightOf(s), ...skyPos(s.arc))) +
  (s.storm ? cloudGlow : '') +
  cloudsFor(s) +
  (s.storm ? lightning : '') +
  (s.fog ? mist : '') +
  (s.rain && (s.snow || s.ground) ? mudGround(true) + `<g opacity=".55">${snowGround}</g>` : s.snow || s.deep ? snowGround : s.ground ? dusting : s.rain ? mudGround(true) : '') +
  (s.rain ? (s.storm ? STORM_RAIN : RAIN) : '') +
  (s.snow ? SNOW : '') +
  (s.party ? PARTIES[s.party] : '') +
  `</svg>`

// What he acts out for a tool call: by the tool, and for a terminal command by what it runs.
const activityFor = (tool: string, command = ''): Activity => {
  if (/^(Edit|Write|NotebookEdit)$/.test(tool)) return 'edit'
  if (tool === 'Read') return 'read'
  if (/^(WebSearch|WebFetch)$/.test(tool) || /browser|chrome|navigate/i.test(tool)) return 'web'
  if (/^(Agent|Task)$/.test(tool) || /start_session/.test(tool)) return 'agent'
  if (/^TodoWrite$/.test(tool) || /update_plan/.test(tool)) return 'plan'
  if (/^(Grep|Glob|ToolSearch)$/.test(tool) || /search|fetch/i.test(tool)) return 'search'
  if (/^(Bash|PowerShell|Monitor)$/.test(tool)) {
    if (TEST_RE.test(command)) return 'test'
    if (/^\s*(git|gh)\b/.test(command)) return 'git'
    if (/\b(npm|pnpm|yarn|bun|pip3?|cargo|winget|choco|brew|apt(-get)?|dotnet|gem) (i|install|add)\b/.test(command)) return 'install'
    return 'bash'
  }
  return 'think'
}

// ---------- the still weather pattern behind the chat ----------
// The app's panels (sidebars) over the backdrop: mostly see-through, lightly blurred, so the weather shows.
const GLASS = { blur: 4, opacity: 0.3 }

let current: Activity = 'idle'

// The scene's name goes under both keys, as Anthropic's theme-examples does: newer engines read scene, older ones id.
async function setScene($: { theme: { set(args: ThemeSetArgs): Promise<ThemeResult> } }, scene: string): Promise<ThemeResult> {
  return $.theme.set({ backdrop: { scene, id: scene, glass: GLASS } } as unknown as ThemeSetArgs)
}

// A few seconds of celebration over the sky, then the sky as it was; he cheers along.
const PARTY_MS: Record<Party, number> = { fireworks: 7000, confetti: 5000, stars: 4000, balloons: 6000 }
let partying = false
async function celebrate($: {
  theme: { set(args: ThemeSetArgs): Promise<ThemeResult> }
  clock: { now(): Promise<number>; after(ms: number, run: () => void): unknown }
}, kind: Party): Promise<void> {
  if (partying || demo !== undefined) return
  partying = true
  doneUntil = (await $.clock.now()) + PARTY_MS[kind]
  $.clock.after(PARTY_MS[kind], () => {
    partying = false
    void setScene($, realScene)
  })
  await setScene($, sceneName({ ...skyFromName(realScene), party: kind }))
}

const TEST_RE = /\b(npm|pnpm|yarn|bun)( run)? test\b|\b(jest|vitest|pytest|mocha|playwright)\b|\b(cargo|go|dotnet) test\b|plugin test/
// What a finished terminal command is worth celebrating with: work that left this computer (a push, or a
// pull request combined into its branch) gets fireworks; passing tests, confetti; a commit, sparkles.
const celebrationFor = (command: string): Party | undefined => {
  if (/--dry-run/.test(command)) return undefined
  if (/\b(git\s+push|gh\s+pr\s+merge)\b/.test(command)) return 'fireworks'
  if (TEST_RE.test(command)) return 'confetti'
  if (/\bgit\s+commit\b/.test(command)) return 'stars'
  return undefined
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
type Pose = { eyes: Eyes; dir: number; armL: boolean; armR: boolean; hat: Hat; f: number; crossed?: boolean; tap?: boolean; fuming?: boolean; sweat?: boolean; step: number; dx: number; dy: number }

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
  block(g, x + 1, y - 4, 10, 1, p.hat === 'santa' ? WHITE : p.hat === 'beanie' ? '#a3adb1' : BODY)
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
  if (p.sweat) {
    // a long job: a drop of sweat, and now and then he wipes his brow
    put(g, x + 12, y - 4 + (p.f % 3), '٥', SKY)
  }
  if (p.fuming) {
    put(g, x, y - 5 - (p.f % 2), '≈', '#cfcfcf')
    put(g, x + 11, y - 6 + (p.f % 2), '≈', '#cfcfcf')
  }
  if (p.hat === 'cloud') {
    // a grey flat cap for a cloudy day: sitting on his head, brim out to the side
    block(g, x + 2, y - 5, 8, 1, '#7d8796')
    block(g, x + 10, y - 5, 2, 1, '#5d6674')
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
    case 'clear-day': return cold ? 'beanie' : idle ? undefined : 'cap'
    case 'clear-night': return 'night'
    case 'fog': return 'beanie'
    case 'cloudy': return cold ? 'beanie' : idle ? undefined : 'cloud'
  }
}

// ---------- the scenes ----------
// ---------- play: what he gets up to when idle for a while ----------
// t runs 0..29 through one play spell (about 18 seconds). Draws what goes behind him into g
// now, sets his pose, and returns what goes in front of him.
function play(g: Grid, pose: Pose, weather: Kind, t: number): ((g: Grid) => void)[] {
  const after: ((g: Grid) => void)[] = []
  const running = (span: number, speed = 1) => {
    const dx = -pingPong(Math.floor(t * speed), span)
    const goingLeft = Math.floor(t * speed) % (2 * span) < span
    pose.dx = dx
    pose.step = t % 2
    pose.dir = goingLeft ? -1 : 1
    return { x: BX + dx, goingLeft }
  }

  if (weather === 'snow') {
    // the snowman he built stands at the left through both games
    after.push(g => {
      write(g, 2, 6, '▄▄', DARK)
      write(g, 2, 7, '••', DARK, WHITE)
      put(g, 4, 7, '▸', '#e67e22')
      block(g, 1, 8, 4, 2, WHITE)
      put(g, 2, 8, '•', DARK, WHITE)
      put(g, 2, 9, '•', DARK, WHITE)
    })
    if (t < 15) {
      // running back and forth, kicking up snow behind him
      const { x, goingLeft } = running(4)
      after.push(g => {
        const kick = goingLeft ? x + 12 : x - 1
        put(g, kick, FEET, '⁘', LIGHT)
        put(g, kick + (goingLeft ? 1 : -1), FEET - 1, '·', LIGHT)
      })
    } else {
      // a snowball fight with the snowman: throw, fly, splat
      const s = (t - 15) % 5
      pose.armL = s === 0
      pose.dir = -1
      const path: readonly (readonly [number, number])[] = [[BX - 1, 6], [7, 5], [5, 6]]
      after.push(g => {
        const at = path[s - 1]
        if (at !== undefined) put(g, at[0], at[1], '●', WHITE)
        if (s === 4) {
          write(g, 1, 6, '✱ ✱', WHITE)
          put(g, 3, 5, '*', WHITE)
        }
      })
    }
  } else if (weather === 'rain') {
    // jumping in a puddle, umbrella down
    pose.dx = -3
    pose.dy = [0, -1, -2, -1][t % 4] ?? 0
    pose.armL = pose.dy < 0
    pose.armR = pose.dy < 0
    const x = BX - 3
    write(g, x - 1, FEET, '▂▃▃▃▃▃▃▃▃▃▃▃▂', '#2f4f7a')
    if (t % 4 === 0) {
      after.push(g => {
        put(g, x - 1, FEET - 1, '╲', SKY)
        put(g, x + 12, FEET - 1, '╱', SKY)
        put(g, x - 2, FEET - 2, '˙', SKY)
        put(g, x + 13, FEET - 2, '˙', SKY)
      })
    }
  } else if (weather === 'clear-day') {
    // chasing a butterfly that stays just ahead of him (none in the cold)
    pose.eyes = cold ? 'open' : 'shades'
    const { x, goingLeft } = running(6)
    if (!cold) after.push(g => {
      const bx = goingLeft ? x - 2 : x + 13
      put(g, bx, 4 + (t % 2), t % 2 === 0 ? 'ж' : 'x', '#f29ad8')
    })
  } else if (weather === 'clear-night') {
    // walking about, catching fireflies that blink on and off
    pose.eyes = 'up'
    running(4, 0.5)
    ;([[2, 3], [6, 1], [13, 2], [19, 4], [4, 6], [22, 1]] as const).forEach(([fx, fy], k) => {
      if ((t + k * 2) % 5 < 3) put(g, (fx + Math.floor(t / 3)) % CW, fy, '•', '#f7e26b')
    })
  } else if (weather === 'cloudy') {
    // running with his kite trailing behind
    pose.eyes = 'up'
    pose.armL = true
    const { x } = running(5)
    after.push(g => {
      const kx = Math.max(0, x - 8)
      put(g, kx + 1, 0, '▄', RED)
      put(g, kx, 1, '█', RED)
      put(g, kx + 1, 1, '█', YELLOW)
      put(g, kx + 2, 1, '█', RED)
      put(g, kx + 1, 2, '▀', RED)
      put(g, kx + 1 + (t % 2), 3, '~', RED)
      ;[0.33, 0.66].forEach(f => put(g, Math.round(kx + 2 + (x - kx - 2) * f), Math.round(2 + (FEET - 5) * f), '·', LIGHT))
    })
  } else if (weather === 'fog') {
    // wandering with his lantern, peering about
    const { x } = running(5, 0.5)
    after.push(g => {
      put(g, x + 12, FEET - 3, '▄', DARK)
      put(g, x + 12, FEET - 2, ' ', undefined, t % 2 === 0 ? '#ffd66b' : '#e8b84a')
      put(g, x + 13, FEET - 2, '░', '#ffd66b')
    })
  }
  return after
}

// While idle he relaxes for half a minute, then plays for half a minute (frames are 0.6 s).
const PLAY_CYCLE = 60
const playTime = (f: number) => (f % PLAY_CYCLE >= PLAY_CYCLE / 2 ? (f % PLAY_CYCLE) - PLAY_CYCLE / 2 : -1)

function scene(act: Activity, weather: Kind, f: number, mood: Mood = 'curious', playAt = -1, sweaty = false): Grid {
  const g = grid()
  const pose: Pose = {
    eyes: f % 9 === 0 ? 'blink' : 'open',
    dir: 0,
    armL: false,
    armR: false,
    hat: hatFor(act, weather),
    f,
    sweat: sweaty && !['idle', 'typing', 'fail', 'done'].includes(act),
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
  } else if (act === 'think' && playAt >= 0) {
    // thinking, take two: pacing back and forth, hand on chin
    pose.eyes = 'up'
    pose.dx = -pingPong(f, 4)
    pose.step = f % 2
    pose.dir = Math.floor(f / 4) % 2 === 0 ? -1 : 1
    pose.armR = true
    after.push(g => put(g, BX + pose.dx + 12, 4 + (f % 2), f % 4 < 2 ? '?' : '·', LIGHT))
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
  } else if (act === 'web') {
    // browsing: a little browser window, the page loading in
    pose.eyes = 'down'
    pose.dir = -1
    pose.armL = f % 3 === 0
    after.push(g => {
      block(g, 0, 5, 9, 1, '#5a6b7c')
      write(g, 1, 5, '•••', '#e8e8e8', '#5a6b7c')
      block(g, 0, 6, 9, 3, '#ececec')
      write(g, 1, 6, '▬▬▬▬', '#4a78c9', '#ececec')
      write(g, 1, 7, '──── ──', '#9a9a9a', '#ececec')
      write(g, 0, 8, '█'.repeat(1 + (f % 9)), '#4a78c9', '#ececec')
    })
  } else if (act === 'agent') {
    // sending helpers: two little ones run about while he points the way
    pose.eyes = 'down'
    pose.dir = -1
    pose.armL = true
    const helper = (x: number, step: number) => {
      block(g, x, FEET - 1, 3, 1, BODY)
      put(g, x, FEET - 1, '•', DARK, BODY)
      put(g, x + 2, FEET - 1, '•', DARK, BODY)
      put(g, x, FEET, step === 0 ? '▘' : '▝', BODY)
      put(g, x + 2, FEET, step === 0 ? '▝' : '▘', BODY)
    }
    after.push(() => {
      helper(pingPong(f, 5), f % 2)
      helper(5 - pingPong(f + 3, 5), (f + 1) % 2)
      if (f % 8 < 3) {
        block(g, 2, 5, 5, 1, BUBBLE)
        write(g, 3, 5, 'go!', '#ffffff', BUBBLE)
      }
    })
  } else if (act === 'plan') {
    // planning: ticking items off a clipboard
    pose.eyes = 'down'
    pose.dir = -1
    pose.armL = f % 2 === 0
    const done = Math.floor(f / 3) % 5
    after.push(g => {
      block(g, 1, 5, 7, 5, '#a07a48')
      put(g, 4, 5, '▀', GRAY, '#a07a48')
      block(g, 2, 6, 5, 3, PAPER)
      for (let r = 0; r < 3; r++) {
        put(g, 2, 6 + r, r < done ? '✔' : '□', r < done ? '#2e8b57' : INK, PAPER)
        write(g, 3, 6 + r, '───', INK, PAPER)
      }
    })
  } else if (act === 'test') {
    // testing: a test tube bubbles, then the ticks come in
    pose.eyes = f % 12 >= 9 ? 'wide' : 'down'
    pose.dir = -1
    const level = f % 6
    after.push(g => {
      for (let y = 5; y <= 9; y++) {
        put(g, 1, y, '│', GRAY)
        put(g, 3, y, '│', GRAY)
        put(g, 2, y, ' ', undefined, 9 - y < level ? GREEN : undefined)
      }
      write(g, 1, 10, '╰─╯', GRAY)
      if (level > 2) put(g, 2 + (f % 2), 4 - (f % 2), 'o', GREEN)
      const ticks = Math.max(0, Math.floor((f % 12) / 3) - 0)
      for (let r = 0; r < ticks && r < 3; r++) put(g, 6, 6 + r, '✔', GREEN)
    })
  } else if (act === 'git') {
    // git: a branch grows off the main line and merges back
    pose.eyes = 'down'
    pose.dir = -1
    const stage = f % 6
    after.push(g => {
      for (let y = 4; y <= 9; y++) put(g, 2, y, '│', GRAY)
      put(g, 2, 4, '●', BODY)
      if (stage >= 1) put(g, 3, 5, '╲', GREEN)
      if (stage >= 2) put(g, 4, 6, '●', GREEN)
      if (stage >= 3) put(g, 4, 7, '│', GREEN)
      if (stage >= 4) put(g, 3, 8, '╱', GREEN)
      if (stage >= 5) put(g, 2, 9, '◆', YELLOW)
    })
  } else if (act === 'install') {
    // installing: boxes drop in and stack up
    pose.eyes = 'up'
    pose.dir = -1
    pose.armL = f % 6 >= 4
    const stacked = Math.floor(f / 6) % 4
    after.push(g => {
      for (let k = 0; k < stacked; k++) {
        block(g, 2, FEET - k, 5, 1, '#b8864b')
        put(g, 4, FEET - k, '╪', '#7a5230', '#b8864b')
      }
      const y = 2 + (f % 6) * Math.max(1, Math.floor((FEET - stacked - 2) / 5))
      if (y < FEET - stacked) {
        block(g, 2, y, 5, 1, '#c9965b')
        put(g, 4, y, '╪', '#7a5230', '#c9965b')
      }
    })
  } else if (act === 'done') {
    // the job is done: a little celebration
    pose.dy = [0, -1, -2, -1][f % 4] ?? 0
    pose.armL = true
    pose.armR = true
    pose.dir = 0
    after.push(g => {
      ;([[1, 2], [5, 1], [8, 3], [21, 2], [23, 4], [3, 5], [18, 1]] as const).forEach(([x, y], k) =>
        put(g, x, (y + f + k) % 7, '▪', ['#f2c14e', '#e74c3c', '#58d68d', '#4a78c9', '#f29ad8'][k % 5]))
      block(g, BX + 8, 1, 7, 1, BUBBLE)
      write(g, BX + 9, 1, 'done!', '#ffffff', BUBBLE)
      put(g, BX + 9, 2, '▀', BUBBLE)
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
  } else if (act === 'idle' && playAt >= 0 && weather !== 'storm') {
    after.push(...play(g, pose, weather, playAt))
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
    pose.eyes = cold ? 'open' : 'shades'
    pose.dy = f % 25 === 0 ? -1 : 0
    const sip = !cold && f % 8 < 2
    pose.armR = sip
    if (!cold) after.push(g => {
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

// ---------- wandering: when idle he goes where he likes ----------
// x is where his left arm stands, in cells from the message box's right edge: negative is
// over the box. Three places: the ground left of the box, the box's top edge, and the ground
// right of it, where home is (his full weather scene). Between them he hops up or down.
const MASCOT_W = 12
const HOME_X = 11 // the home scene puts him here: drawn 2 cells right of the box, him 9 into it

type Move = 'walk' | 'home' | 'look' | 'jump' | 'wave' | 'dance'
type Wander = { x: number; target: number; speed: number; move: Move; until: number; lastF: number; dir: number; hop: boolean; seed: number }

const wander: Wander = { x: HOME_X, target: HOME_X, speed: 2, move: 'home', until: 0, lastF: -1, dir: -1, hop: false, seed: 7 }

const roll = (w: Wander) => ((w.seed = (w.seed * 16807) % 2147483647) / 2147483647)
const between = (w: Wander, lo: number, hi: number) => Math.round(lo + roll(w) * (hi - lo))

// The places he can stand, for a box of this width and a gutter of this width on each side.
const places = (box: number, gutter: number) => ({
  left: [-box - gutter + 1, -box - MASCOT_W - 2] as const,
  top: [-box, -MASCOT_W] as const,
  right: [2, Math.max(2, gutter - MASCOT_W - 2)] as const,
})

const goHome = (f: number) => {
  Object.assign(wander, { x: HOME_X, target: HOME_X, move: 'home', until: f + 40, dir: -1, hop: false })
}

// One step of his day, once per frame.
function wanderStep(f: number, box: number, gutter: number) {
  const w = wander
  if (f === w.lastF) return
  w.lastF = f
  w.hop = false
  const p = places(box, gutter)

  if (w.move === 'walk') {
    const d = Math.sign(w.target - w.x)
    let x = w.x + d * Math.min(w.speed, Math.abs(w.target - w.x))
    // the gaps between the ground and the box's top: hop across
    if (x > p.top[1] && x < p.right[0]) {
      x = d > 0 ? p.right[0] : p.top[1]
      w.hop = true
    }
    if (x > p.left[1] && x < p.top[0]) {
      x = d > 0 ? p.top[0] : p.left[1]
      w.hop = true
    }
    w.x = x
    w.dir = d || w.dir
    if (w.x === w.target) {
      const moves: Move[] = ['look', 'jump', 'wave', 'dance', 'look']
      w.move = w.x === HOME_X ? 'home' : moves[between(w, 0, moves.length - 1)] ?? 'look'
      w.until = f + (w.move === 'home' ? between(w, 40, 90) : between(w, 6, 16))
    }
    return
  }

  if (f < w.until) return
  // somewhere new: home most often, then the box's top, then the far side
  const r = roll(w)
  const [lo, hi] = r < 0.4 ? [HOME_X, HOME_X] : r < 0.75 ? p.top : r < 0.92 ? p.left : p.right
  w.target = between(w, lo, hi)
  w.speed = roll(w) < 0.3 ? 4 : 2
  w.move = 'walk'
}

// Him alone, in his weather outfit, doing what he is doing: the cells around his body.
const wanderer = (weather: Kind, f: number): Grid => {
  const w = wander
  const g = grid()
  const moving = w.move === 'walk'
  const jump = w.move === 'jump' ? ([0, -1, -2, -1][f % 4] ?? 0) : w.move === 'dance' ? -(f % 2) : 0
  mascot(g, {
    eyes: f % 9 === 0 ? 'blink' : w.move === 'look' ? 'open' : moving && w.speed > 2 ? 'wide' : 'open',
    dir: w.move === 'look' ? (Math.floor(f / 3) % 2 === 0 ? -1 : 1) : w.move === 'dance' ? (f % 2 === 0 ? -1 : 1) : w.dir,
    armL: (moving && f % 2 === 0) || w.move === 'jump' || (w.move === 'dance' && f % 2 === 0),
    armR: (moving && f % 2 === 1) || w.move === 'jump' || (w.move === 'wave' && f % 2 === 0) || (w.move === 'dance' && f % 2 === 1),
    hat: hatFor('typing', weather),
    f,
    step: moving ? f % 2 : 0,
    dx: 0,
    dy: w.hop ? -1 : jump,
  })
  return g.map(row => row.slice(BX - 1, BX + MASCOT_W + 1))
}

// In a thunderstorm he hides behind the message box: drawn lowered into it, so the box cuts
// off everything below its top edge. He ducks with only his hat showing, and now and then
// peeks over with wide eyes, shivering. sink is how many rows of him are below the edge.
const HIDE_X = -MASCOT_W - 6
const hiding = (f: number) => {
  const peek = f % 12 >= 5 && f % 12 < 10
  const g = grid()
  mascot(g, {
    eyes: peek ? 'wide' : 'open',
    dir: peek ? (Math.floor(f / 2) % 2 === 0 ? -1 : 1) : 0,
    armL: peek,
    armR: peek,
    hat: 'rain',
    f,
    step: 0,
    dx: f % 2,
    dy: 0,
  })
  return { rows: g.map(row => row.slice(BX - 1, BX + MASCOT_W + 2)), sink: peek ? 3 : 5 }
}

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

// When a turn that took a while ends well, he celebrates for a few seconds; after a while on one
// job he starts to sweat.
let workSince = 0
let doneUntil = 0
const DONE_MS = 3500
const DONE_AFTER_MS = 8000
const SWEAT_AFTER_MS = 30000

// /mascot-demo: every scene in turn, a few seconds each, then back to the real ones.
// [what he does, the weather, its name in the status line, typing mood, where a play spell starts]
const DEMO: readonly (readonly [Activity, Kind, string, Mood?, number?])[] = [
  ['idle', 'snow', 'snow: hat, mug and snowman'],
  ['idle', 'rain', 'rain: under his umbrella'],
  ['idle', 'storm', 'storm: hiding behind the message box'],
  ['idle', 'clear-day', 'sunny: shades and juice'],
  ['idle', 'clear-night', 'night: telescope and shooting stars'],
  ['idle', 'cloudy', 'cloudy: flying a kite'],
  ['idle', 'fog', 'fog: lantern'],
  ['idle', 'snow', 'playing: running in the snow', undefined, 0],
  ['idle', 'snow', 'playing: snowball fight', undefined, 15],
  ['idle', 'rain', 'playing: jumping in puddles', undefined, 0],
  ['idle', 'clear-day', 'playing: chasing a butterfly', undefined, 0],
  ['idle', 'clear-night', 'playing: catching fireflies', undefined, 0],
  ['idle', 'cloudy', 'playing: running with the kite', undefined, 0],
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
  ['think', 'snow', 'thinking, pacing about', undefined, 20],
  ['web', 'snow', 'Claude browses the web'],
  ['agent', 'snow', 'Claude sends helper agents'],
  ['plan', 'snow', 'Claude makes a plan'],
  ['test', 'snow', 'Claude runs the tests'],
  ['git', 'snow', 'Claude uses git'],
  ['install', 'snow', 'Claude installs packages'],
  ['bash', 'snow', 'a long job: sweating'],
  ['done', 'snow', 'Claude finished: celebrating'],
]
const DEMO_STEP_MS = 5000
let weatherStatus = ''
let realScene = sceneName(skyOfKind('snow', false))
// True once the weather has picked realScene.
let hasScene = false
let demo: readonly [Activity, Kind, string, Mood?, number?] | undefined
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
    const apply = async () => {
      if (lastCode === undefined) return
      const at = new Date(await $.clock.now())
      const hour = at.getHours() + at.getMinutes() / 60
      const scene = sceneName(skyFor(lastCode, hour, lastDepth, lastDusting))
      await update($, kind, () => kindFor(lastCode ?? 0, hour))
      // Not drawn yet just means no window is attached yet (as at startup): the look waits for it.
      if (hasScene && scene === realScene) return
      hasScene = true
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
        cold = Number(now.temperature_2m) < 12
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
    await $.command.register({ name: 'party', description: 'Celebrate over your weather: fireworks, confetti, stars or balloons' })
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

  on('command.run', { command: 'party' }, async ($, e) => {
    const kind = e.args.trim().toLowerCase() || 'fireworks'
    if (!(kind in PARTY_MS)) return { text: 'Try /party fireworks, confetti, stars or balloons.' }
    await celebrate($, kind as Party)
    return { text: 'Party!' }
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
    // Another theme plugin may have cleared or covered the sky since the last turn: put it back.
    if (hasScene && demo === undefined && !partying) await setScene($, realScene).catch(() => {})
    draftLength = 0
    workSince = await $.clock.now()
    await setActivity($, 'think')
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const command = (e as { command?: unknown }).command
    await setActivity($, activityFor(e.tool, typeof command === 'string' ? command : '')).catch(() => {})
    const result = await next(e)
    if (result.isError === true) {
      failUntil = (await $.clock.now()) + FAIL_MS
    } else if (typeof command === 'string' && result.deny === undefined) {
      const party = celebrationFor(command)
      if (party !== undefined) await celebrate($, party).catch(() => {})
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const now = await $.clock.now()
    if (e.reason === 'error') {
      failUntil = now + FAIL_MS
    } else if (e.reason === 'answer' && now - workSince > DONE_AFTER_MS) {
      doneUntil = now + DONE_MS
      await celebrate($, 'balloons').catch(() => {})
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
    const shown: Activity = demo !== undefined ? act : now < failUntil ? 'fail' : act === 'idle' && now < doneUntil ? 'done' : act
    const sweaty = demo !== undefined ? demo[2].includes('sweat') : now - workSince > SWEAT_AFTER_MS
    const start = demo?.[4]
    const playAt = demo !== undefined ? (start === undefined ? -1 : start + (f % 15)) : playTime(f)
    // The message box's width: the chat pane less the free gutters on both sides.
    const boxWidth = e.props.floatColumns - 2 * e.props.maxColumns
    const gutter = e.props.maxColumns
    if (act === 'idle' && shown === 'idle' && weather === 'storm' && boxWidth >= 20 && (demo === undefined || demo[4] === undefined)) {
      goHome(f)
      const hide = hiding(f)
      return (
        <Box width={0}>
          <Box position="absolute" anchor="above" left={HIDE_X - 1} bottom={-hide.sink} flexDirection="column">
            {hide.rows.map(runsOf).map(row => (
              <Box flexDirection="row">
                {row.map(({ ch, fg, bg }) => (
                  <Text color={fg} backgroundColor={bg}>{ch}</Text>
                ))}
              </Box>
            ))}
          </Box>
        </Box>
      )
    }
    const canRoam = act === 'idle' && demo === undefined && shown === 'idle' && boxWidth >= 20 && gutter >= MASCOT_W + 4
    if (canRoam) {
      wanderStep(f, boxWidth, gutter)
    } else {
      goHome(f)
    }
    const home = !canRoam || wander.move === 'home'
    const spot = home ? undefined : { x: wander.x, onBox: wander.x < 0 && wander.x >= -boxWidth }
    const rows = (home
      ? scene(shown, weather, f, mood, demo !== undefined ? playAt : playTime(f), sweaty)
      : wanderer(weather, f)).map(runsOf)
    const body = rows.map(row => (
      <Box flexDirection="row">
        {row.map(({ ch, fg, bg }) => (
          <Text color={fg} backgroundColor={bg}>{ch}</Text>
        ))}
      </Box>
    ))

    if (spot !== undefined) {
      // standing on the message box's top edge, or on the ground left of it
      return (
        <Box width={0}>
          {spot.onBox
            ? <Box position="absolute" anchor="above" left={spot.x - 1} flexDirection="column">{body}</Box>
            : <Box position="absolute" left={spot.x - 1} bottom={0} flexDirection="column">{body}</Box>}
        </Box>
      )
    }

    return (
      <Box width={0}>
        <Box position="absolute" left={2} bottom={0} flexDirection="column">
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
