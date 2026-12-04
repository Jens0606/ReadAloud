import { HIGHLIGHT_COLORS, hexOf, INK_COLORS } from './colors';
import { getSetting, setSetting } from './db';
import { isApp } from './platform';
import type { FontId, TextWidth } from './look';
import type { Fix, SpeechRules } from './spoken';

/** builtin = ReadAloud's own voices; device = browser speech (website);
 *  native = the tablet's speech engine (Android app). */
export type EngineKind = 'builtin' | 'device' | 'native';

export interface Settings {
  rate: number;
  /** Which voice system reads aloud. */
  engine: EngineKind;
  /** Built-in (Piper) voice id. */
  builtinVoice: string | null;
  /** Device (Web Speech) voice. */
  voiceURI: string | null;
  /** Tablet speech engine voice name (Android app). */
  nativeVoice: string | null;
  autoScroll: boolean;
  /** Prepare natural-voice audio automatically for newly added documents. */
  autoPrepare: boolean;
  /** How the document is shown: real PDF pages or reflowed text. */
  view: 'pages' | 'text';
  /** Page view zoom (1 = fit width). */
  pageZoom: number;
  notesOpen: boolean;
  /** The marking tool that is switched on. */
  tool: Tool;
  /** The colour each marking tool keeps until it is changed. */
  toolColors: Record<ColorTool, string>;
  /** Colours the user mixed themselves. */
  customColors: string[];
  /** Pen thickness in page units (1 = a fine line). */
  penWidth: number;
  /** Whether the floating tool panel is showing. */
  toolsOpen: boolean;
  /** Where the tool panel was dragged to (0–1 across and down the free space). */
  toolPos: { x: number; y: number } | null;
  /** Let a finger mark and draw like the pen (then two fingers scroll). */
  fingerDraws: boolean;
  /** How often each tool's short explanation has been shown (it stops after a few times). */
  toolHints: Partial<Record<Tool, number>>;
  /** Background colour while reading: 'auto' (follows the tablet), a paper name, or "#rrggbb". */
  paper: string;
  /** The background the reader mixed themselves (offered again next time). */
  paperCustom: string | null;
  /** Give the PDF pages the background colour too. */
  tintPages: boolean;
  /** Text view: font, size (1 = normal), line spacing and column width. */
  font: FontId;
  fontSize: number;
  lineHeight: number;
  textWidth: TextWidth;
  /** New documents open as text with bionic reading (off: like the last document was shown, without bionic). */
  bionicDefault: boolean;
  /** How often the note about new documents opening as text has been shown. */
  lookHints: number;
  /** Left out when reading aloud (they stay visible on the page). */
  skipFootnotes: boolean;
  skipTables: boolean;
  skipCitations: boolean;
  skipContents: boolean;
  /** Words and names the voice gets wrong, and how they should sound. */
  fixes: Fix[];
  /** How often the note about something being left out has been shown. */
  skipHints: number;
  /** How hard the tablet works when preparing audio in the background. */
  effort: Effort;
  /** Only prepare audio while the tablet is charging. */
  prepOnlyCharging: boolean;
}

export type Effort = 'gentle' | 'balanced' | 'fast';

/** hand = read, scroll and select as usual; the others mark the document. */
export type Tool = 'hand' | 'highlight' | 'underline' | 'strike' | 'pen' | 'note' | 'eraser';
export type ColorTool = 'highlight' | 'underline' | 'strike' | 'pen' | 'note';
export const isColorTool = (t: Tool): t is ColorTool => t !== 'hand' && t !== 'eraser';
export const PEN_WIDTHS = [1, 2, 3.5, 6];

const TOOL_COLORS: Record<ColorTool, string> = {
  highlight: HIGHLIGHT_COLORS[0].css,
  underline: INK_COLORS[2].css,
  strike: INK_COLORS[2].css,
  pen: INK_COLORS[7].css,
  note: HIGHLIGHT_COLORS[0].css,
};

const DEFAULTS: Settings = {
  rate: 1,
  engine: isApp ? 'native' : 'builtin',
  builtinVoice: null,
  voiceURI: null,
  nativeVoice: null,
  autoScroll: true,
  autoPrepare: true,
  view: 'pages',
  pageZoom: 1,
  notesOpen: false,
  tool: 'hand',
  toolColors: TOOL_COLORS,
  customColors: [],
  penWidth: 2,
  toolsOpen: true,
  toolPos: null,
  fingerDraws: false,
  toolHints: {},
  paper: 'auto',
  paperCustom: null,
  tintPages: true,
  font: 'standard',
  fontSize: 1,
  lineHeight: 1.7,
  textWidth: 'medium',
  bionicDefault: true,
  lookHints: 0,
  skipFootnotes: true,
  skipTables: true,
  skipCitations: true,
  skipContents: true,
  fixes: [],
  skipHints: 0,
  effort: 'balanced',
  prepOnlyCharging: false,
};

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

export async function loadSettings(): Promise<Settings> {
  const saved = await getSetting<Partial<Settings>>('settings', {});
  current = { ...DEFAULTS, ...saved };
  // Older versions remembered one highlight colour, by name.
  const old = (saved as { hlColor?: string }).hlColor;
  current.toolColors = { ...TOOL_COLORS, ...(old ? { highlight: hexOf(old) } : {}), ...saved.toolColors };
  delete (current as { hlColor?: string }).hlColor;
  current.customColors = (saved.customColors ?? []).map(hexOf);
  // The eraser and the one-shot sticky note never stay on between visits.
  if (current.tool === 'eraser' || current.tool === 'note') current.tool = 'hand';
  // Browser speech is not available in the app, the tablet engine not on the website.
  if (isApp && current.engine === 'device') current.engine = 'native';
  if (!isApp && current.engine === 'native') current.engine = 'builtin';
  return current;
}

export function settings(): Settings {
  return current;
}

/** What is left out when reading aloud, and the pronunciation fixes. */
export function speechRules(s: Settings = current): SpeechRules {
  return { footnotes: s.skipFootnotes, tables: s.skipTables, citations: s.skipCitations, contents: s.skipContents, fixes: s.fixes ?? [] };
}

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  setSetting('settings', current);
  listeners.forEach((l) => l(current));
}

export function onSettings(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
