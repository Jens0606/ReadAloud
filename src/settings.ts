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
  /** The short tour of the app has been shown (or what is new has been mentioned). */
  tourSeen: boolean;
  /** The library's line about the tablet slowing audio preparation was dismissed. */
  /** When the 'preparing is slowed down' banner was last dismissed (0: never); it comes back after a week. */
  bgNoticeDismissedAt: number;
  /** Left out when reading aloud (they stay visible on the page). */
  skipFootnotes: boolean;
  skipTables: boolean;
  skipCitations: boolean;
  skipContents: boolean;
  /** Left out when reading aloud: page numbers and headings repeated on every page. */
  skipRunning: boolean;
  /** Text view: show "Page 12" dividers between pages (off: the text just flows from heading to heading). */
  showPageNumbers: boolean;
  /** Words and names the voice gets wrong, and how they should sound. */
  fixes: Fix[];
  /** How often the note about something being left out has been shown. */
  skipHints: number;
  /** What each marking colour stands for ("#ffe45c" → "Important"), in every document. */
  colorMeanings: Record<string, string>;
  /** How the summary of notes was last made. */
  summaryFormat: 'docx' | 'pdf' | 'text';
  summaryArrange: 'page' | 'colour';
  /** The folders of the library, in the order they are shown. */
  folders: string[];
  /** How the library is ordered. */
  libSort: LibSort;
  /** How hard the tablet works when preparing audio in the background. */
  effort: Effort;
  /** App: which copy of the natural voice model prepares audio. Only 'quality' is offered: the smaller 8-bit copy measured slower. */
  voiceModel: VoiceModel;
  /** Only prepare audio while the tablet is charging. */
  prepOnlyCharging: boolean;
  /** How loud the reading voice is (0–1), separate from the background sound. */
  voiceVolume: number;
  /** Background sound: alpha waves and built-in classical pieces, each with its own volume. */
  musicAlpha: boolean;
  alphaVolume: number;
  alphaStyle: 'binaural' | 'pulse';
  musicClassical: boolean;
  classicalVolume: number;
  /** 'all', or the id of one piece. */
  classicalPiece: string;
}

export type Effort = 'gentle' | 'balanced' | 'fast';
export type VoiceModel = 'quality' | 'fast';
/** opened = last opened first; added = newest first; title = A to Z; progress = least read first. */
export type LibSort = 'opened' | 'added' | 'title' | 'progress';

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
  tourSeen: false,
  bgNoticeDismissedAt: 0,
  skipFootnotes: true,
  skipTables: true,
  skipCitations: true,
  skipContents: true,
  skipRunning: true,
  showPageNumbers: false,
  fixes: [],
  skipHints: 0,
  colorMeanings: {},
  summaryFormat: 'docx',
  summaryArrange: 'page',
  folders: [],
  libSort: 'opened',
  effort: 'balanced',
  voiceModel: 'quality',
  prepOnlyCharging: false,
  voiceVolume: 1,
  musicAlpha: true,
  alphaVolume: 0.5,
  alphaStyle: 'binaural',
  musicClassical: false,
  classicalVolume: 0.5,
  classicalPiece: 'all',
};

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

/** The longest meaning a colour can be given. */
export const MEANING_MAX = 30;

/** Colour meanings as they are kept: by "#rrggbb", short, never empty. */
export function cleanMeanings(saved: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
  for (const [color, meaning] of Object.entries(saved as Record<string, unknown>)) {
    if (typeof meaning !== 'string' || !/^#?[0-9a-f]{6}$/i.test(color.trim())) continue;
    const text = meaning.replace(/\s+/g, ' ').trim().slice(0, MEANING_MAX).trim();
    if (text) out[hexOf(color)] = text;
  }
  return out;
}

/** Saved settings (possibly from an older version or another device) made complete and usable here. */
function complete(saved: Partial<Settings>): Settings {
  const out: Settings = { ...DEFAULTS, ...saved };
  // Older versions remembered one highlight colour, by name.
  const old = (saved as { hlColor?: string }).hlColor;
  out.toolColors = { ...TOOL_COLORS, ...(old ? { highlight: hexOf(old) } : {}), ...saved.toolColors };
  delete (out as { hlColor?: string }).hlColor;
  out.customColors = (saved.customColors ?? []).map(hexOf);
  out.folders = Array.isArray(saved.folders) ? saved.folders.filter((f) => typeof f === 'string' && f.trim() !== '') : [];
  out.fixes = Array.isArray(saved.fixes) ? saved.fixes : [];
  out.colorMeanings = cleanMeanings(saved.colorMeanings);
  if (!['docx', 'pdf', 'text'].includes(out.summaryFormat)) out.summaryFormat = 'docx';
  if (out.summaryArrange !== 'colour') out.summaryArrange = 'page';
  const unit = (v: number, fallback: number) => (typeof v === 'number' && isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
  out.voiceVolume = unit(out.voiceVolume, 1);
  out.alphaVolume = unit(out.alphaVolume, 0.5);
  out.classicalVolume = unit(out.classicalVolume, 0.5);
  if (out.alphaStyle !== 'pulse') out.alphaStyle = 'binaural';
  // The eraser and the one-shot sticky note never stay on between visits.
  if (out.tool === 'eraser' || out.tool === 'note') out.tool = 'hand';
  // Browser speech is not available in the app, the tablet engine not on the website.
  if (isApp && out.engine === 'device') out.engine = 'native';
  if (!isApp && out.engine === 'native') out.engine = 'builtin';
  return out;
}

export async function loadSettings(): Promise<Settings> {
  current = complete(await getSetting<Partial<Settings>>('settings', {}));
  return current;
}

/** Replaces all settings at once (restoring a backup). Values of the wrong kind are ignored. */
export async function replaceSettings(saved: Partial<Settings>) {
  const ok: Record<string, unknown> = {};
  for (const [key, standard] of Object.entries(DEFAULTS)) {
    const v = (saved as Record<string, unknown>)[key];
    if (v === undefined) continue;
    const fits = standard === null
      ? v === null || typeof v === 'string' || typeof v === 'object'
      : Array.isArray(standard) ? Array.isArray(v) : v !== null && typeof v === typeof standard && !Array.isArray(v);
    if (fits) ok[key] = v;
  }
  current = complete(ok as Partial<Settings>);
  await setSetting('settings', current);
  listeners.forEach((l) => l(current));
}

export function settings(): Settings {
  return current;
}

/** What is left out when reading aloud, and the pronunciation fixes. */
export function speechRules(s: Settings = current): SpeechRules {
  return { footnotes: s.skipFootnotes, tables: s.skipTables, citations: s.skipCitations, contents: s.skipContents, running: s.skipRunning, fixes: s.fixes ?? [] };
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
