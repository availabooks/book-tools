import van from "./van.js";

const s = van.tags("http://www.w3.org/2000/svg");

const ICONS = {
  "alert-triangle": () => [
    s.path({ d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" }),
    s.path({ d: "M12 9v4" }),
    s.path({ d: "M12 17h.01" }),
  ],
  lock: () => [
    s.rect({ width: "18", height: "11", x: "3", y: "11", rx: "2", ry: "2" }),
    s.path({ d: "M7 11V7a5 5 0 0 1 10 0v4" }),
  ],
  "lock-open": () => [
    s.rect({ width: "18", height: "11", x: "3", y: "11", rx: "2", ry: "2" }),
    s.path({ d: "M7 11V7a5 5 0 0 1 9.9-1" }),
  ],
  "arrow-left": () => [
    s.path({ d: "m12 19-7-7 7-7" }),
    s.path({ d: "M19 12H5" }),
  ],
  bold: () => [
    s.path({ d: "M14 12a4 4 0 0 0 0-8H6v8" }),
    s.path({ d: "M15 20a4 4 0 0 0 0-8H6v8Z" }),
  ],
  "book-open": () => [
    s.path({ d: "M12 7v14" }),
    s.path({ d: "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" }),
  ],
  "check-square": () => [
    s.path({ d: "M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11.5" }),
    s.path({ d: "m9 11 3 3L22 4" }),
  ],
  "chevron-down": () => [
    s.path({ d: "m6 9 6 6 6-6" }),
  ],
  "chevron-right": () => [
    s.path({ d: "m9 18 6-6-6-6" }),
  ],
  "chevron-up": () => [
    s.path({ d: "m18 15-6-6-6 6" }),
  ],
  code: () => [
    s.path({ d: "m16 18 6-6-6-6" }),
    s.path({ d: "m8 6-6 6 6 6" }),
  ],
  copy: () => [
    s.rect({ width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }),
    s.path({ d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }),
  ],
  download: () => [
    s.path({ d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }),
    s.polyline({ points: "7 10 12 15 17 10" }),
    s.line({ x1: "12", x2: "12", y1: "15", y2: "3" }),
  ],
  eye: () => [
    s.path({ d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" }),
    s.circle({ cx: "12", cy: "12", r: "3" }),
  ],
  "file-down": () => [
    s.path({ d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" }),
    s.path({ d: "M14 2v4a2 2 0 0 0 2 2h4" }),
    s.path({ d: "M12 18v-6" }),
    s.path({ d: "m9 15 3 3 3-3" }),
  ],
  "file-up": () => [
    s.path({ d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" }),
    s.path({ d: "M14 2v4a2 2 0 0 0 2 2h4" }),
    s.path({ d: "M12 12v6" }),
    s.path({ d: "m15 15-3-3-3 3" }),
  ],
  folder: () => [
    s.path({ d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" }),
  ],
  "grip-vertical": () => [
    s.circle({ cx: "9", cy: "12", r: "1" }),
    s.circle({ cx: "9", cy: "5", r: "1" }),
    s.circle({ cx: "9", cy: "19", r: "1" }),
    s.circle({ cx: "15", cy: "12", r: "1" }),
    s.circle({ cx: "15", cy: "5", r: "1" }),
    s.circle({ cx: "15", cy: "19", r: "1" }),
  ],
  italic: () => [
    s.line({ x1: "19", x2: "10", y1: "4", y2: "4" }),
    s.line({ x1: "14", x2: "5", y1: "20", y2: "20" }),
    s.line({ x1: "15", x2: "9", y1: "4", y2: "20" }),
  ],
  link: () => [
    s.path({ d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }),
    s.path({ d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }),
  ],
  list: () => [
    s.path({ d: "M8 6h13" }),
    s.path({ d: "M8 12h13" }),
    s.path({ d: "M8 18h13" }),
    s.path({ d: "M3 6h.01" }),
    s.path({ d: "M3 12h.01" }),
    s.path({ d: "M3 18h.01" }),
  ],
  "list-ordered": () => [
    s.line({ x1: "10", x2: "21", y1: "6", y2: "6" }),
    s.line({ x1: "10", x2: "21", y1: "12", y2: "12" }),
    s.line({ x1: "10", x2: "21", y1: "18", y2: "18" }),
    s.path({ d: "M4 6h1v4" }),
    s.path({ d: "M4 10h2" }),
    s.path({ d: "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" }),
  ],
  package: () => [
    s.path({ d: "m7.5 4.27 9 5.15" }),
    s.path({ d: "M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" }),
    s.path({ d: "m3.3 7 8.7 5 8.7-5" }),
    s.path({ d: "M12 22V12" }),
  ],
  pencil: () => [
    s.path({ d: "M21.174 6.812a1 1 0 0 0-3.986-3.986L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" }),
    s.path({ d: "m15 5 4 4" }),
  ],
  "refresh-cw": () => [
    s.path({ d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }),
    s.path({ d: "M21 3v5h-5" }),
    s.path({ d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }),
    s.path({ d: "M8 16H3v5" }),
  ],
  search: () => [
    s.circle({ cx: "11", cy: "11", r: "8" }),
    s.path({ d: "m21 21-4.3-4.3" }),
  ],
  x: () => [
    s.path({ d: "M18 6 6 18" }),
    s.path({ d: "m6 6 12 12" }),
  ],
  send: () => [
    s.path({ d: "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" }),
    s.path({ d: "m21.854 2.147-10.94 10.939" }),
  ],
  plus: () => [
    s.path({ d: "M5 12h14" }),
    s.path({ d: "M12 5v14" }),
  ],
  square: () => [
    s.rect({ width: "18", height: "18", x: "3", y: "3", rx: "2" }),
  ],
  terminal: () => [
    s.polyline({ points: "4 17 10 11 4 5" }),
    s.line({ x1: "12", x2: "20", y1: "19", y2: "19" }),
  ],
  "trash-2": () => [
    s.path({ d: "M3 6h18" }),
    s.path({ d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }),
    s.path({ d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }),
    s.line({ x1: "10", x2: "10", y1: "11", y2: "17" }),
    s.line({ x1: "14", x2: "14", y1: "11", y2: "17" }),
  ],
  underline: () => [
    s.path({ d: "M6 4v6a6 6 0 0 0 12 0V4" }),
    s.line({ x1: "4", x2: "20", y1: "20", y2: "20" }),
  ],
  upload: () => [
    s.path({ d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }),
    s.polyline({ points: "17 8 12 3 7 8" }),
    s.line({ x1: "12", x2: "12", y1: "3", y2: "15" }),
  ],
  "external-link": () => [
    s.path({ d: "M15 3h6v6" }),
    s.path({ d: "M10 14 21 3" }),
    s.path({ d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }),
  ],
  "user-plus": () => [
    s.path({ d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }),
    s.circle({ cx: "9", cy: "7", r: "4" }),
    s.line({ x1: "19", x2: "19", y1: "8", y2: "14" }),
    s.line({ x1: "22", x2: "16", y1: "11", y2: "11" }),
  ],
  // The Admin Tools mark: book-open with a gear knocked out of its lower
  // right corner. The mask id must be unique per rendered copy.
  "book-cog": () => {
    bookCogMasks += 1;
    const maskId = `book-cog-mask-${bookCogMasks}`;
    return [
      s.defs(
        s.mask(
          { id: maskId },
          s.rect({ width: "24", height: "24", fill: "white", stroke: "none" }),
          s.circle({ cx: "18", cy: "17.5", r: "6.1", fill: "black", stroke: "none" }),
        ),
      ),
      s.g(
        { mask: `url(#${maskId})` },
        s.path({ d: "M12 7v14" }),
        s.path({ d: "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" }),
      ),
      s.circle({ cx: "18", cy: "17.5", r: "2.6" }),
      s.path({ d: "M20.9 17.5h1.3M18 20.4v1.3M15.1 17.5h-1.3M18 14.6v-1.3M20.05 19.55l.92.92M15.95 19.55l-.92.92M15.95 15.45l-.92-.92M20.05 15.45l.92-.92" }),
    ];
  },
};

let bookCogMasks = 0;

/**
 * Lucide-style stroke icon. Creates fresh SVG nodes on each call.
 * @param {string} name - Key in the icon map (e.g. "download").
 * @param {string} [className] - Extra CSS class for the svg.
 */
export function Icon(name, className) {
  const make = ICONS[name];
  if (!make) {
    return null;
  }
  return s.svg(
    {
      class: className ? `icon ${className}` : "icon",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    ...make(),
  );
}
