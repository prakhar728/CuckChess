const ink = '#18241f'
const svg = (body, box = '0 0 64 64') =>
  '<svg aria-hidden="true" viewBox="' + box + '" xmlns="http://www.w3.org/2000/svg">' + body + '</svg>'
export function piece(c) {
  const k = c.toUpperCase(),
    black = c !== k,
    fill = black ? '#202925' : '#fffdf1',
    line = black ? '#f1efdb' : ink
  const bodies = {
    P: 'M19 47Q25 41 26 33A11 11 0 1 1 38 33Q39 41 45 47Z',
    N: 'M14 48Q15 38 27 30L19 33L14 37L7 30L20 16L20 8L30 12L36 8L37 14Q52 20 51 48Z',
    B: 'M16 48Q26 42 25 37C10 30 25 16 32 10C39 16 54 30 39 37Q38 42 48 48Z',
    R: 'M17 47L20 26L14 22V10H22V17H28V10H36V17H42V10H50V22L44 26L47 47Z',
    Q: 'M16 47L9 18L22 28L23 13L32 26L41 13L42 28L55 18L48 47Z',
    K: 'M17 48L12 31Q9 18 24 21L32 26L40 21Q55 18 52 31L47 48Z',
  }
  const marks = {
    P: 'M23 41H41',
    N: 'M29 19L26 21M30 29Q37 28 36 24M38 17Q47 25 46 37',
    B: 'M24 37H40M37 18L30 27',
    R: 'M20 26H44M19 41H45',
    Q: 'M16 37H48M17 42H47',
    K: 'M16 39Q32 33 48 39M32 26V34',
  }
  return svg(
    '<g stroke="' +
      ink +
      '" stroke-width="3.4" stroke-linejoin="round" stroke-linecap="round" fill="' +
      fill +
      '">' +
      (k === 'K' ? '<path d="M29 24V16H23V10H29V5H35V10H41V16H35V24Z"/>' : '') +
      '<path d="' +
      bodies[k] +
      '"/>' +
      (k === 'Q'
        ? [
            [9, 17],
            [23, 12],
            [41, 12],
            [55, 17],
          ]
            .map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="3.3"/>')
            .join('')
        : '') +
      '<path d="' +
      marks[k] +
      '" fill="none" stroke="' +
      line +
      '" stroke-width="2.8"/>' +
      '<path d="M' +
      (k === 'P' ? '18 47H46L49 53V56H15V53Z' : '14 47H50L54 53V56H10V53Z') +
      '"/>' +
      (black ? '<path d="M17 48H47" stroke="' + line + '" stroke-width="2.4"/>' : '') +
      '</g>',
  )
}
const faces = [
  [
    '..x.......x..',
    '.xx.......xx.',
    '.xrx..x..xrx.',
    '.xrrxxxxxrrx.',
    '..xrrrrrrrx..',
    '.xrrrwwwrrrx.',
    'xrrxxxxxxxrrx',
    'xrxwwxxxwwxrx',
    'xrxxwwxwwxxrx',
    '.xrrxxxxxrrx.',
    '..xrrwwwrrx..',
    '...xxxxxxx...',
  ],
  [
    '......xx.....',
    '.....xvwx....',
    '....xvvvwx...',
    '...xvvyvvvvx.',
    '..xvvvvvyvvx.',
    '.xxxxxxxxxxx.',
    'xvvvwwwwvvvvx',
    'xxxxxxxxxxxxx',
    '..xxyxxxyxx..',
    '..xxyxxxyxx..',
    '...xwwwwwx...',
    '....xxxxx....',
  ],
  [
    '......xxx....',
    '......xyx....',
    '......xxx....',
    '..xxxxx.xxxx.',
    '.xyyyyyyyyyx.',
    '.xywwyyyyyyx.',
    'xxxyxxxxxyxxx',
    'xyxwwxwwwwxyx',
    'xyxwwxwwwwxyx',
    'xxxyxxxxxyxxx',
    '.xyyyxxxyyyx.',
    '..xxxxxxxxx..',
  ],
  [
    '....xxxxx....',
    '...xwwwwwx...',
    '..xwwxxxwwx..',
    '..xxx..xwwx..',
    '......xwwx...',
    '.....xwwx....',
    '.....xxx.....',
    '.............',
    '.....xxx.....',
    '.....xwx.....',
    '.....xxx.....',
  ],
]
export function avatar(i) {
  const colors = { x: ink, r: '#ff654d', w: '#fffdf3', v: '#a884ff', y: '#ffce3c' }
  return svg(
    '<g shape-rendering="crispEdges">' +
      faces[i]
        .map((row, y) =>
          [...row]
            .map((c, x) =>
              c === '.'
                ? ''
                : '<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="' + colors[c] + '"/>',
            )
            .join(''),
        )
        .join('') +
      '</g>',
    '-1 -1 15 14',
  )
}
export function icon(name) {
  const d = {
    arrow: 'M4 12H20M14 6L20 12L14 18',
    help: 'M12 22A10 10 0 1 1 12 2A10 10 0 1 1 12 22M9 9C9 5 15 5 15 9C15 11 12 11 12 14M12 17V17.2',
    sound: 'M3 9H7L12 5V19L7 15H3ZM16 8Q20 12 16 16M19 5Q26 12 19 19',
    mute: 'M3 9H7L12 5V19L7 15H3ZM16 9L22 15M22 9L16 15',
    copy: 'M8 8H20V21H8ZM4 16V3H16',
    close: 'M6 6L18 18M18 6L6 18',
    flip: 'M3 10A9 9 0 0 1 19 6L21 9M21 4V9H16M21 14A9 9 0 0 1 5 18L3 15M3 20V15H8',
    left: 'M15 5L8 12L15 19',
    right: 'M9 5L16 12L9 19',
    check: 'M4 12L9 17L20 6',
    down: 'M6 9L12 15L18 9',
    play: 'M6 4L19 12L6 20Z',
    pause: 'M8 5V19M16 5V19',
    terminal: 'M3 5L10 12L3 19M12 19H21',
  }
  return svg(
    '<path d="' +
      d[name] +
      '" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    '0 0 24 24',
  )
}
