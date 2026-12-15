/**
 * Content filtering -- extract glossary terms from source text.
 *
 * Port of filterGlossaryForSource logic from the translation pipeline.
 * Strips non-translatable elements before matching.
 */

import {
  getCaseSensitiveForms,
  getSurfaceFormIndex,
  getMatchPattern,
  getTerms,
  loadTranslations,
  type GlossaryTerm,
} from "./glossary-data"
import alwaysLatinTokens from "../data/always-latin-tokens.json"

interface MatchInfo {
  entryId: string
  /** Lowercased surface form -> how often it matched. */
  forms: Map<string, number>
  count: number
}

// Programmatic identifier families that follow a uniform format and are
// always kept in Latin script across all languages. The PARENT entry on
// the master glossary carries the rule (note field); the filter matches
// any instance (ERC-20, ERC-4337, EIP-1559, EIP-7702, BIP-39, ...) and
// emits the surface form with an always-Latin translation.
//
// Adding a new family: append to STANDARD_PATTERNS. Do NOT add instance
// entries to the master glossary; that defeats the DRY rule.
interface StandardPattern {
  family: string
  regex: RegExp
  parentTermKey: string
  normalize: (raw: string) => string
}

const STANDARD_PATTERNS: StandardPattern[] = [
  {
    family: "ERC",
    regex: /\bERC[-\s]?(\d+)\b/gi,
    parentTermKey: "ethereum request for comments (erc)",
    normalize: (raw) => `ERC-${raw.match(/\d+/)![0]}`,
  },
  {
    family: "EIP",
    regex: /\bEIP[-\s]?(\d+)\b/gi,
    parentTermKey: "ethereum improvement proposal (eip)",
    normalize: (raw) => `EIP-${raw.match(/\d+/)![0]}`,
  },
]

interface PatternMatchInfo {
  surface: string
  parentTermKey: string
  count: number
}

function findStandardPatternMatches(text: string): Map<string, PatternMatchInfo> {
  const matches = new Map<string, PatternMatchInfo>()
  for (const p of STANDARD_PATTERNS) {
    p.regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = p.regex.exec(text)) !== null) {
      const surface = p.normalize(m[0])
      const existing = matches.get(surface)
      if (existing) {
        existing.count++
      } else {
        matches.set(surface, {
          surface,
          parentTermKey: p.parentTermKey,
          count: 1,
        })
      }
    }
  }
  return matches
}

// Curated always-Latin token list. Programming languages, OS/platform names,
// dev tools, brands without established native-script forms, person names
// without widely-established transliterations. Sourced from
// src/data/always-latin-tokens.json (Gemini 3.1 Pro review per v1 policy).
//
// The filter matches any surface form here and emits a keep-Latin hint
// (translation === english) with a category-specific note. To promote a
// token to a full master entry with per-language data, see
// docs/common-fixes.md "Promote a flat-list token to a master entry".

const NOTE_FOR_CATEGORY: Record<string, string> = {
  programming_languages: "Programming language; always Latin per v1 translation policy section 4.",
  os_platforms: "Operating system or platform name; always Latin per v1 translation policy section 4.",
  ticker_standards: "Technical standard or format identifier; always Latin per v1 translation policy section 7.1.",
  dev_tools: "Developer tool or library; kept Latin for technical clarity and code searchability.",
  brands: "Brand or project; Latin preserved (no established native-script form across target languages per Gemini 3.1 Pro review).",
  people: "Person name; Latin preserved (no widely-established transliterations).",
}

interface AlwaysLatinMatchInfo {
  surface: string
  category: string
  count: number
}

const ALWAYS_LATIN_INDEX = (() => {
  // Build a lowercase->{canonical, category} map and a single regex covering
  // all tokens. Case-insensitive matching; canonical casing is preserved in
  // the response so the consumer sees consistent capitalization.
  const tokens: Array<{ token: string; category: string }> = []
  for (const [category, value] of Object.entries(alwaysLatinTokens as Record<string, unknown>)) {
    if (category === "_metadata") continue
    if (!Array.isArray(value)) continue
    for (const t of value as string[]) tokens.push({ token: t, category })
  }
  // Sort longest first to prevent shorter tokens shadowing longer ones.
  tokens.sort((a, b) => b.token.length - a.token.length)
  const escaped = tokens.map(({ token }) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  const regex = new RegExp(`\\b(${escaped.join("|")})\\b`, "gi")
  const byLower = new Map<string, { canonical: string; category: string }>()
  for (const { token, category } of tokens) {
    byLower.set(token.toLowerCase(), { canonical: token, category })
  }
  return { regex, byLower }
})()

type Span = [start: number, end: number]

function findAlwaysLatinMatches(text: string): { matches: Map<string, AlwaysLatinMatchInfo>; spans: Span[] } {
  const matches = new Map<string, AlwaysLatinMatchInfo>()
  const spans: Span[] = []
  ALWAYS_LATIN_INDEX.regex.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ALWAYS_LATIN_INDEX.regex.exec(text)) !== null) {
    const info = ALWAYS_LATIN_INDEX.byLower.get(m[1].toLowerCase())
    if (!info) continue
    spans.push([m.index, m.index + m[0].length])
    const existing = matches.get(info.canonical)
    if (existing) {
      existing.count++
    } else {
      matches.set(info.canonical, {
        surface: info.canonical,
        category: info.category,
        count: 1,
      })
    }
  }
  return { matches, spans }
}

function extractMarkdownText(content: string): string {
  let text = content

  // Strip frontmatter
  text = text.replace(/^---[\s\S]*?---\n?/, "")

  // Strip code fences
  text = text.replace(/```[\s\S]*?```/g, " ")

  // Strip inline code
  text = text.replace(/`[^`]+`/g, " ")

  // Strip HTML/JSX tags but keep text content
  text = text.replace(/<[^>]+>/g, " ")

  // Extract link text, strip URLs
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")

  // Strip image references
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")

  // Strip heading anchor IDs
  text = text.replace(/\{#[^}]+\}/g, "")

  return text
}

function extractJsonValues(content: string): string {
  try {
    const parsed = JSON.parse(content)
    const values: string[] = []

    function walk(obj: unknown) {
      if (typeof obj === "string") {
        values.push(obj)
      } else if (Array.isArray(obj)) {
        obj.forEach(walk)
      } else if (obj && typeof obj === "object") {
        Object.values(obj).forEach(walk)
      }
    }

    walk(parsed)
    return values.join(" ")
  } catch {
    return content
  }
}

export function extractSourceText(
  content: string,
  fileType: "markdown" | "json"
): string {
  return fileType === "json"
    ? extractJsonValues(content)
    : extractMarkdownText(content)
}

/**
 * `latinSpans` are the always-Latin matches. A master form inside one, or
 * crossing its edge, is part of a name, not a use of the term: "Web3" in
 * "Web3.js", "node" in "Node.js", "full node" in "full Node.js".
 */
function findMatches(text: string, latinSpans: Span[]): Map<string, MatchInfo> {
  const index = getSurfaceFormIndex()
  const pattern = getMatchPattern()
  const caseSensitive = getCaseSensitiveForms()
  const matches = new Map<string, MatchInfo>()

  pattern.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (latinSpans.some(([s, e]) => s < end && start < e && !(start <= s && e <= end))) continue

    const surfaceForm = match[1].toLowerCase()
    const exact = caseSensitive.get(surfaceForm)
    if (exact && !exact.includes(match[1])) continue
    const entryId = index.get(surfaceForm)

    if (entryId) {
      const existing = matches.get(entryId)
      if (existing) {
        existing.forms.set(surfaceForm, (existing.forms.get(surfaceForm) ?? 0) + 1)
        existing.count++
      } else {
        matches.set(entryId, {
          entryId,
          forms: new Map([[surfaceForm, 1]]),
          count: 1,
        })
      }
    }
  }

  return matches
}

export interface FilteredTerm {
  english: string
  translation: string
  note?: string
  example?: string
  occurrences: number
}

export async function filterForContent(
  content: string,
  fileType: "markdown" | "json",
  lang: string,
  includeExamples: boolean
): Promise<FilteredTerm[]> {
  const text = extractSourceText(content, fileType)
  const { matches: alwaysLatinMatches, spans: latinSpans } = findAlwaysLatinMatches(text)
  const matches = findMatches(text, latinSpans)
  const patternMatches = findStandardPatternMatches(text)
  const terms = getTerms()
  const translations = await loadTranslations(lang)

  const results: FilteredTerm[] = []

  // Track the lowercased English surface forms we have already emitted so
  // the always-Latin matcher does not double-emit a token that also resolved
  // via the master surface-form index or a pattern family.
  const emittedSurfacesLower = new Set<string>()

  for (const [entryId, matchInfo] of matches) {
    const term = terms[entryId]
    if (!term) continue

    const translation = translations[entryId]

    // An adjective form gets its own row with the adjective translation, so
    // "composable" never reaches the model as the noun "composability".
    let nounCount = matchInfo.count
    const adjective = term.forms?.adjective
    const adjectiveCount = adjective ? matchInfo.forms.get(adjective.toLowerCase()) ?? 0 : 0
    const adjectiveTranslation = translation?.morphology?.adjective
    if (adjective && adjectiveCount && typeof adjectiveTranslation === "string" && adjectiveTranslation) {
      const entry: FilteredTerm = {
        english: adjective,
        translation: adjectiveTranslation,
        occurrences: adjectiveCount,
      }
      const ownNote = translation?.morphology?.adjective_note
      const notes = [
        translation?.term ? `Adjective of "${term.term}" (${translation.term}).` : "",
        typeof ownNote === "string" ? ownNote : "",
      ].filter(Boolean)
      if (notes.length) entry.note = notes.join(" ")
      results.push(entry)
      emittedSurfacesLower.add(adjective.toLowerCase())
      nounCount -= adjectiveCount
      if (nounCount === 0) continue
    }

    const entry: FilteredTerm = {
      english: term.term,
      translation: translation?.term ?? "",
      occurrences: nounCount,
    }

    const note = translation?.notes ?? term.translation_note
    if (note) entry.note = note

    if (
      includeExamples &&
      nounCount >= 2 &&
      translation?.contexts?.prose?.example
    ) {
      entry.example = translation.contexts.prose.example
    }

    results.push(entry)
    emittedSurfacesLower.add(term.term.toLowerCase())
  }

  // Pattern matches: ERC-N, EIP-N, etc. Always-Latin across all languages;
  // translation === english by design. The note is sourced from the parent
  // entry that documents the family rule.
  for (const { surface, parentTermKey, count } of patternMatches.values()) {
    const parent = terms[parentTermKey] as GlossaryTerm | undefined
    const entry: FilteredTerm = {
      english: surface,
      translation: surface,
      occurrences: count,
    }
    const note = parent?.translation_note ?? parent?.note
    if (note) entry.note = note
    results.push(entry)
    emittedSurfacesLower.add(surface.toLowerCase())
  }

  // Always-Latin token matches (Gemini-curated flat list). Same shape as
  // pattern matches: translation === english, with a category-specific note.
  // Dedupe: skip any surface form already emitted via the master glossary
  // or a pattern family.
  for (const { surface, category, count } of alwaysLatinMatches.values()) {
    if (emittedSurfacesLower.has(surface.toLowerCase())) continue
    const entry: FilteredTerm = {
      english: surface,
      translation: surface,
      occurrences: count,
    }
    const note = NOTE_FOR_CATEGORY[category]
    if (note) entry.note = note
    results.push(entry)
  }

  // Sort by occurrence count descending
  results.sort((a, b) => b.occurrences - a.occurrences)

  return results
}
