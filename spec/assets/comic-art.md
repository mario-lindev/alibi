# The comic strip's artwork

A design asset: the drawings of the strip's panels, as SVG templates. Use them as they are.
`${...}` marks where a value goes; `escapeXml` is the function of the same name in `comic.ts`.
What each panel says, how the panels are framed and captioned, and when each drawing is used are
in ticket T16.

## Sizes and colours

```ts
const PANEL_W = 288;
const PANEL_H = 330;
const GAP = 16;
const ART_H = 210;
const INK = "#1d1b18";
const PAPER = "#f4efe4";
const NIGHT = "#1f2a44";
const RED = "#b3261e";
const GREEN = "#1f7a4d";
const AMBER = "#d9a441";
```

## The drawings

Each function returns the SVG of one drawing, sized `PANEL_W` by `ART_H`, with its top left corner
at the origin. `stamp` and `detective` are parts used by the others.

```ts
function stamp(x: number, y: number, text: string, colour: string, angle: number): string {
  const width = text.length * 9.5 + 20;
  return `<g transform="translate(${x} ${y}) rotate(${angle})"><rect x="${-width / 2}" y="-15" width="${width}" height="28" rx="3" fill="none" stroke="${colour}" stroke-width="3"/><text x="0" y="5" text-anchor="middle" font-size="15" font-weight="700" letter-spacing="1.5" fill="${colour}">${escapeXml(text)}</text></g>`;
}

/** The crew's mechanic: a robot in a fedora, seen from the front. */
function detective(x: number, y: number, eye: string): string {
  return [
    `<g transform="translate(${x} ${y})">`,
    `<rect x="-34" y="46" width="68" height="74" rx="10" fill="#2f3b52"/>`,
    `<rect x="-26" y="0" width="52" height="46" rx="9" fill="#c9cfd8" stroke="${INK}" stroke-width="2"/>`,
    `<circle cx="-11" cy="22" r="6" fill="${eye}"/><circle cx="11" cy="22" r="6" fill="${eye}"/>`,
    `<rect x="-10" y="34" width="20" height="3" fill="${INK}"/>`,
    `<path d="M-40 4 L40 4 L30 -4 L24 -26 L-24 -26 L-30 -4 Z" fill="${INK}"/><rect x="-25" y="-10" width="50" height="5" fill="${RED}"/>`,
    "</g>"
  ].join("");
}

function nightDesk(cases: number): string {
  const folders = Array.from({ length: Math.min(Math.max(cases, 1), 7) }, (_, index) => `<rect x="${150 + (index % 2) * 4}" y="${150 - index * 9}" width="92" height="8" rx="1" fill="${index % 2 === 0 ? "#c8a96a" : "#b8955a"}" stroke="${INK}" stroke-width="1"/>`).join("");
  return [
    `<rect width="${PANEL_W}" height="${ART_H}" fill="${NIGHT}"/>`,
    `<rect x="24" y="22" width="96" height="84" fill="#0f1830" stroke="#8fa0c4" stroke-width="3"/><circle cx="92" cy="50" r="15" fill="#f2e9c9"/>`,
    `<path d="M24 50 H120 M24 78 H120" stroke="#8fa0c4" stroke-width="2" opacity="0.5"/>`,
    `<path d="M196 58 L236 158 L156 158 Z" fill="${AMBER}" opacity="0.28"/><path d="M196 34 L196 58 M178 58 L214 58" stroke="#d8dbe2" stroke-width="5" stroke-linecap="round"/>`,
    `<rect x="0" y="158" width="${PANEL_W}" height="${ART_H - 158}" fill="#3a2a1c"/>`,
    folders,
    `<text x="196" y="186" text-anchor="middle" font-size="13" fill="${PAPER}">${cases} on the desk</text>`
  ].join("");
}

function theWork(merged: number, waiting: number): string {
  const ticks = Array.from({ length: Math.min(merged, 6) }, (_, index) => `<path d="M${176 + (index % 3) * 34} ${44 + Math.floor(index / 3) * 34} l8 9 l15 -18" fill="none" stroke="${GREEN}" stroke-width="5" stroke-linecap="round"/>`).join("");
  return [
    `<rect width="${PANEL_W}" height="${ART_H}" fill="#27324d"/>`,
    `<path d="M70 0 L150 ${ART_H} L-10 ${ART_H} Z" fill="${AMBER}" opacity="0.16"/>`,
    detective(78, 62, "#7fe3a3"),
    `<rect x="30" y="176" width="110" height="34" fill="#3a2a1c"/><rect x="50" y="160" width="62" height="18" rx="3" fill="#14161a" stroke="#8fa0c4" stroke-width="2"/>`,
    ticks,
    `<text x="212" y="140" text-anchor="middle" font-size="30" font-weight="700" fill="${PAPER}">${merged}</text><text x="212" y="160" text-anchor="middle" font-size="12" fill="${PAPER}">merged</text>`,
    waiting > 0 ? `<text x="212" y="186" text-anchor="middle" font-size="12" fill="${AMBER}">${waiting} waiting for you</text>` : ""
  ].join("");
}

function pulledPlug(killed: boolean): string {
  return [
    `<rect width="${PANEL_W}" height="${ART_H}" fill="#07080b"/>`,
    `<circle cx="96" cy="84" r="6" fill="#f2e9c9"/><circle cx="122" cy="84" r="6" fill="#f2e9c9"/>`,
    `<rect x="214" y="124" width="34" height="46" rx="4" fill="#2b2f38" stroke="#8fa0c4" stroke-width="2"/><circle cx="224" cy="142" r="3" fill="#07080b"/><circle cx="238" cy="142" r="3" fill="#07080b"/>`,
    `<path d="M40 180 C80 150 110 196 150 160" fill="none" stroke="#d8dbe2" stroke-width="4"/><rect x="148" y="148" width="26" height="22" rx="4" fill="#d8dbe2"/><path d="M174 153 h12 M174 165 h12" stroke="#d8dbe2" stroke-width="3"/>`,
    `<path d="M196 150 l8 -10 l-4 12 l9 -3 l-10 14 l3 -11 z" fill="${AMBER}"/>`,
    `<text x="144" y="40" text-anchor="middle" font-size="15" font-weight="700" letter-spacing="2" fill="${RED}">${killed ? "KILL -9" : "LIGHTS OUT"}</text>`
  ].join("");
}

function coldCase(count: number): string {
  return [
    `<rect width="${PANEL_W}" height="${ART_H}" fill="#3a3340"/>`,
    `<rect x="60" y="56" width="168" height="118" rx="4" fill="#c8a96a" stroke="${INK}" stroke-width="2" transform="rotate(-4 144 115)"/>`,
    `<path d="M84 96 H204 M84 114 H190 M84 132 H204" stroke="${INK}" stroke-width="2" opacity="0.5" transform="rotate(-4 144 115)"/>`,
    stamp(150, 118, "PARKED", RED, -14),
    `<text x="144" y="198" text-anchor="middle" font-size="12" fill="${PAPER}">${count} left on your desk</text>`
  ].join("");
}

function quietNight(): string {
  return [
    `<rect width="${PANEL_W}" height="${ART_H}" fill="${NIGHT}"/><circle cx="214" cy="56" r="22" fill="#f2e9c9"/><circle cx="224" cy="50" r="20" fill="${NIGHT}"/>`,
    `<rect x="0" y="158" width="${PANEL_W}" height="${ART_H - 158}" fill="#3a2a1c"/>`,
    `<rect x="96" y="128" width="44" height="32" rx="4" fill="${PAPER}" stroke="${INK}" stroke-width="2"/><path d="M140 136 q16 8 0 18" fill="none" stroke="${PAPER}" stroke-width="4"/>`,
    `<path d="M108 120 q-6 -10 4 -18 M124 120 q-6 -10 4 -18" fill="none" stroke="#d8dbe2" stroke-width="2" opacity="0.7"/>`
  ].join("");
}

function morning(verified: boolean, receipts: number): string {
  const rays = Array.from({ length: 7 }, (_, index) => {
    const angle = Math.PI + (index * Math.PI) / 6;
    return `<path d="M${72 + Math.cos(angle) * 30} ${108 + Math.sin(angle) * 30} L${72 + Math.cos(angle) * 46} ${108 + Math.sin(angle) * 46}" stroke="${AMBER}" stroke-width="4" stroke-linecap="round"/>`;
  }).join("");
  const slips = Array.from({ length: 5 }, (_, index) => `<rect x="${186 + (index % 2) * 5}" y="${150 - index * 13}" width="52" height="10" fill="${PAPER}" stroke="${INK}" stroke-width="1" transform="rotate(${index % 2 === 0 ? -5 : 4} 212 ${150 - index * 13})"/>`).join("");
  return [
    `<rect width="${PANEL_W}" height="${ART_H}" fill="#f6d9a8"/><rect x="0" y="108" width="${PANEL_W}" height="${ART_H - 108}" fill="#e9b872"/>`,
    `<circle cx="72" cy="108" r="24" fill="#f4a340"/>`,
    rays,
    `<path d="M212 78 L212 164" stroke="${INK}" stroke-width="3"/><rect x="190" y="162" width="44" height="8" rx="2" fill="${INK}"/>`,
    slips,
    `<text x="212" y="192" text-anchor="middle" font-size="12" fill="${INK}">${receipts} receipts</text>`,
    stamp(96, 168, verified ? "CHAIN INTACT" : "CHAIN BROKEN", verified ? GREEN : RED, -8)
  ].join("");
}
```
