/**
 * Glossary data loading and indexing.
 *
 * Loads JSON data at module scope (bundled into the server). Builds lookup
 * indexes for term resolution and content filtering.
 */

import termsData from "../data/glossary-terms-enhanced.json"

// Types derived from the JSON structure
export interface GlossaryTerm {
  id: string
  /**
   * Stable identifier: ten characters of [0-9a-z], minted once by
   * `scripts/term-uid.mjs` and never changed. Feedback and change history
   * key on this, because both the canonical name and the `id` slug change
   * when a term is renamed.
   */
  uid: string
  term: string
  category: string
  term_role?:
    | "concept"
    | "brand-or-project"
    | "person-name"
    | "programming-language"
    | "os-platform"
    | "cryptographic-primitive"
    | "network-name"
    | "file-extension"
    | "cli-command"
    | "ticker-or-standard"
    | "identifier"
  definition: string
  references?: Array<{ label: string; url: string }>
  has_tooltip: boolean
  in_glossary: boolean
  content_occurrences: number
  forms: { base: string; plural?: string; adjective?: string }
  script_rule: string
  casing: string
  aliases?: Array<string | { term: string; status: string; note?: string }>
  avoid?: string[]
  note?: string
  translation_note?: string
}

export interface TranslationEntry {
  term: string
  /**
   * A romanization of THIS entry's translation -- the target-language term
   * spelled in Latin letters, as a pronunciation aid. It is not the English
   * transliterated into the target script.
   *
   * Present only for the 13 non-Latin-script languages, and only where there
   * is something to romanize: in Russian, 405/409 `translate` terms carry one
   * and 0/32 `always_latin` terms do, because those are already Latin.
   * Undocumented in docs/data-shape.md until now.
   */
  transliteration?: string | null
  /** Other accepted renderings in the target language. */
  aliases?: string[] | null
  /** Noun/verb/adjective forms and compounds, where the language has them. */
  morphology?: Record<string, unknown> | null
  contexts?: {
    prose?: { term: string; example?: string }
    heading?: { term: string }
    tag?: { term: string }
    ui?: { term: string }
    code?: { term: string }
  }
  plurals?: {
    one: string | null
    two?: string | null
    few?: string | null
    many?: string | null
    other: string | null
  }
  grammar?: {
    gender?: string
    part_of_speech?: string
    formality?: string
  }
  confidence?: string
  notes?: string
}

// Load confirmed terms from the glossary data
const glossary = termsData as {
  metadata: { total_confirmed: number }
  confirmed_terms: Record<string, GlossaryTerm>
}

const confirmedTerms = glossary.confirmed_terms

// Build lookup index: lowercase surface form -> entry ID
const surfaceFormIndex = new Map<string, string>()

for (const [key, entry] of Object.entries(confirmedTerms)) {
  // Index the term itself
  surfaceFormIndex.set(entry.term.toLowerCase(), key)

  // Index the base form
  if (entry.forms?.base) {
    surfaceFormIndex.set(entry.forms.base.toLowerCase(), key)
  }

  // Index the plural form. A plural is not an alias, but it is a surface
  // form: without this, merging "events" into "event" would make the plural
  // unresolvable and stop /filter matching it in submitted content.
  if (entry.forms?.plural) {
    surfaceFormIndex.set(entry.forms.plural.toLowerCase(), key)
  }

  // The adjective is a surface form too ("composable" on "composability").
  // /filter answers it with the language's morphology.adjective, not the noun.
  if (entry.forms?.adjective) {
    surfaceFormIndex.set(entry.forms.adjective.toLowerCase(), key)
  }

  // Index aliases (handles both object and string forms)
  if (entry.aliases) {
    for (const alias of entry.aliases) {
      const aliasStr = typeof alias === "string" ? alias : alias.term
      if (aliasStr) surfaceFormIndex.set(aliasStr.toLowerCase(), key)
    }
  }

  // Index avoid forms (so "on-chain" resolves to "onchain")
  if (entry.avoid) {
    for (const avoidForm of entry.avoid) {
      surfaceFormIndex.set(avoidForm.toLowerCase(), key)
    }
  }
}

// Index the id slug last, so it wins any collision with an alias or avoid
// form. URLs are built from `id`, so this is what /style-guide/:termId and
// /translate/:lang/:termId actually look up -- without it, every term whose
// id differs from its key (200 of 532: any multi-word term) returns 404.
for (const [key, entry] of Object.entries(confirmedTerms)) {
  if (entry.id) surfaceFormIndex.set(entry.id.toLowerCase(), key)
}

/*
 * Plural fallback. Only a handful of entries carry forms.plural, so without
 * this "validators" or "full nodes" match nothing in /filter. A regular
 * English plural of the last word is derived for countable roles and added
 * only where the index has no such key yet: an explicit plural, alias, avoid
 * form, id or another entry's form always wins. Rules and the reasoning
 * behind each exclusion: docs/design-decisions.md "Plural fallback".
 */
const PLURAL_ROLES = new Set<GlossaryTerm["term_role"]>(["concept", "cryptographic-primitive"])

/**
 * Last words whose regular plural is wrong, or that NO_PLURAL would skip. A
 * list replaces the regular form.
 */
const IRREGULAR_PLURALS = new Map([
  ["epoch", ["epochs"]],
  ["mechanism", ["mechanisms"]],
  ["witness", ["witnesses"]],
])

/**
 * Last words that take no plural: gerunds, participles, adjectives, mass
 * nouns, and the ether denominations, whose plural is the singular.
 */
const NO_PLURAL = /(ing|[^e]ed|ness|ity|ism|ics|able|less|ic|safe|graphy|data|space)$|^(wei|gwei|finney|szabo)$/

/** Derived plurals whose usual meaning in prose is not the entry's. */
const EXCLUDED_PLURALS = new Set([
  "requires", // the English verb, not Solidity's require()
  "asserts", // the English verb, not Solidity's assert()
  "states", // "the spec states", not chain state
  "tips", // advice, not the priority fee
  "claims", // assertions, not an airdrop claim
  "slashes", // the punctuation mark
  "ethers", // ethers.js; ether is a mass noun
  "difficulties", // "technical difficulties", not mining difficulty
  "discoveries", // findings, not node discovery
  "builders", // developers ("web3 builders"), not PBS block builders
  "libraries", // code libraries in general, not Solidity's library
  "messages", // chat or signed messages, not EVM internal messages
  "stakes", // "high stakes", not a validator's stake
  "strategies", // plans in general ("sync strategies"), not vault strategies
  "solvers", // SMT solvers, not intent solvers
  "delegates", // mostly the verb outside governance
  "stakers", // the staker alias sits on stake, so this would hint the noun "stake"
])

/**
 * Acronym plurals, matched in one of these exact spellings only: "TEEs" is
 * the entry, "tees" is not. The singular must already resolve to an entry.
 */
const ACRONYM_PLURALS: Record<string, string[]> = {
  ABI: ["ABIs"],
  AMM: ["AMMs"],
  API: ["APIs"],
  ASIC: ["ASICs"],
  CRQC: ["CRQCs"],
  DAG: ["DAGs"],
  DAO: ["DAOs"],
  DEX: ["DEXs", "DEXes"],
  DID: ["DIDs"],
  EIP: ["EIPs"],
  EOA: ["EOAs"],
  ERC: ["ERCs"],
  EVM: ["EVMs"],
  IDE: ["IDEs"],
  L1: ["L1s"],
  L2: ["L2s"],
  LST: ["LSTs"],
  NFT: ["NFTs"],
  SBT: ["SBTs"],
  SNARK: ["SNARKs"],
  STARK: ["STARKs"],
  TEE: ["TEEs"],
  UserOperation: ["UserOperations"],
  UTXO: ["UTXOs"],
  "ZK-SNARK": ["ZK-SNARKs", "zk-SNARKs"],
  "ZK-STARK": ["ZK-STARKs", "zk-STARKs"],
  zkEVM: ["zkEVMs"],
  ZKP: ["ZKPs"],
  zkVM: ["zkVMs"],
}
const ACRONYM_ROLES = new Set<GlossaryTerm["term_role"]>(["concept", "ticker-or-standard"])

const HEAD_INITIAL = /^(of|for|to|in|on|as|by|with|per|and|or|the|a|an)$/i

/**
 * Regular English plurals of one surface form, lowercased, or none when the
 * form should not be pluralized. Only the last word inflects, so a phrase
 * whose head comes first ("proof of stake") is skipped.
 */
export function derivePlurals(form: string): string[] {
  if (!/^[A-Za-z][A-Za-z' -]*[A-Za-z]$/.test(form)) return []
  const words = form.split(/[ -]/)
  if (words.slice(1).some((w) => HEAD_INITIAL.test(w))) return []
  const last = words[words.length - 1]
  if (/[A-Z]/.test(last.slice(1))) return []
  const word = last.toLowerCase()
  const prefix = form.slice(0, form.length - last.length).toLowerCase()
  const irregular = IRREGULAR_PLURALS.get(word)
  if (irregular) return irregular.map((p) => prefix + p)
  if (word.length < 3 || (word.endsWith("s") && !word.endsWith("ss")) || NO_PLURAL.test(word)) return []
  const plural = /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(ss|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`
  return [prefix + plural]
}

const lastWord = (form: string) => form.split(/[ -]/).pop() ?? ""

/**
 * Add the regular derived plurals of `terms` to `index` (lowercase surface
 * form -> entry key) without displacing any key already there. Returns what
 * was added.
 */
export function addDerivedPlurals(
  terms: Record<string, GlossaryTerm>,
  index: Map<string, string>
): Map<string, string> {
  const added = new Map<string, string>()
  for (const [key, entry] of Object.entries(terms)) {
    // Proper names (Poseidon, Danksharding) take no plural.
    if (!PLURAL_ROLES.has(entry.term_role) || entry.casing === "proper" || entry.casing === "uppercase") continue
    // An explicit forms.plural replaces the derived plural of the term and base.
    const sources = [
      ...(entry.forms?.plural ? [] : [entry.term, entry.forms?.base]),
      ...(entry.aliases ?? []).map((a) => (typeof a === "string" ? a : a.status === "deprecated" ? "" : a.term)),
    ].filter((s): s is string => !!s)
    // forms.base is stored lowercase, so "defi" must not slip past the rule that skips "DeFi".
    const acronyms = new Set(sources.filter((s) => /[A-Z]/.test(lastWord(s).slice(1))).map((s) => s.toLowerCase()))
    for (const source of new Set(sources)) {
      if (acronyms.has(source.toLowerCase())) continue
      // A form shared with another entry belongs to that entry, and so does its plural.
      if (index.get(source.toLowerCase()) !== key) continue
      for (const plural of derivePlurals(source)) {
        if (index.has(plural) || EXCLUDED_PLURALS.has(plural)) continue
        index.set(plural, key)
        added.set(plural, key)
      }
    }
  }
  return added
}

/** Derived plural (lowercase) -> entry key. Kept for tests and debugging. */
const derivedPlurals = addDerivedPlurals(confirmedTerms, surfaceFormIndex)

/** Lowercase key -> the only spellings /filter accepts for it. */
const caseSensitiveForms = new Map<string, string[]>()

for (const [singular, plurals] of Object.entries(ACRONYM_PLURALS)) {
  const key = surfaceFormIndex.get(singular.toLowerCase())
  if (!key || !ACRONYM_ROLES.has(confirmedTerms[key].term_role)) {
    throw new Error(`acronym plural ${plurals[0]} needs ${singular} to resolve to a concept or ticker-or-standard entry`)
  }
  for (const plural of plurals) {
    const lower = plural.toLowerCase()
    if (derivedPlurals.get(lower) === key && caseSensitiveForms.has(lower)) {
      caseSensitiveForms.get(lower)!.push(plural)
      continue
    }
    // Taken by another form, the key would match in any case; refuse rather than lose the case check.
    if (surfaceFormIndex.has(lower)) {
      throw new Error(`acronym plural ${plural} is already the surface form of ${surfaceFormIndex.get(lower)}`)
    }
    surfaceFormIndex.set(lower, key)
    derivedPlurals.set(lower, key)
    caseSensitiveForms.set(lower, [plural])
  }
}

/**
 * A character that continues a Latin-script word: `\b` counts only [A-Za-z0-9_], so it ended "Bogotá" before the "á".
 * Latin only, so CJK or Arabic text touching a term ("以太坊ETH支付", "ETHを") still bounds it; ASCII digits only, so
 * a footnote mark ("Ethereum²") still ends the word.
 */
const WORD_CHAR = String.raw`[\p{scx=Latin}\p{M}0-9_]`
/** `\b` over WORD_CHAR. A punctuation edge (".NET", "C++") therefore keeps what `\b` did there. */
const BOUNDARY = `(?:(?<=${WORD_CHAR})(?!${WORD_CHAR})|(?<!${WORD_CHAR})(?=${WORD_CHAR}))`

/** One regex matching any of `forms` as a whole word, case-insensitively and longest first, captured in group 1. */
export function wholeWordPattern(forms: Iterable<string>): RegExp {
  const escaped = Array.from(forms)
    .sort((a, b) => b.length - a.length)
    .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  return new RegExp(`${BOUNDARY}(${escaped.join("|")})${BOUNDARY}`, "giu")
}

const matchPattern = wholeWordPattern(surfaceFormIndex.keys())

// Translation cache
const translationCache = new Map<string, Record<string, TranslationEntry>>()

/**
 * Every `id` has to survive being put in a URL path, unencoded.
 *
 * `51% attack` shipped with `id: "51%-attack"`, and `%-a` is a malformed
 * percent-escape: Cloudflare rejected it at the edge with a 400 before the
 * Worker ever ran, so the term was unreachable on the site AND through
 * `/api/v1/style-guide/{termId}`, which documents `id` as the thing you put
 * in the path. Encoding at each call site would have hidden it; this makes
 * the shape impossible instead.
 *
 * Called at module load so a bad id fails fast rather than 400ing one term.
 */
function assertIdsAreUrlSafe(): void {
  const shape = /^[a-z0-9]+(-[a-z0-9]+)*$/
  const bad = Object.values(confirmedTerms)
    .filter((entry) => !shape.test(entry.id))
    .map((entry) => `${entry.term} -> ${entry.id}`)

  if (bad.length) {
    throw new Error(
      `glossary ids must be lowercase kebab-case to be URL-safe -- ${bad.join("; ")}`
    )
  }
}

assertIdsAreUrlSafe()

/**
 * Every entry carries a stable `uid`, and no two share one. Feedback and
 * change history are keyed on it, so a missing or duplicated uid would
 * silently attach one term's feedback to another. Fail at load instead.
 */
function assertUidsAreUnique(): void {
  const shape = /^[0-9a-z]{10}$/
  const seen = new Map<string, string>()
  const bad: string[] = []
  for (const entry of Object.values(confirmedTerms)) {
    if (!entry.uid || !shape.test(entry.uid)) bad.push(`${entry.term} -> ${entry.uid ?? "missing"}`)
    else if (seen.has(entry.uid)) bad.push(`${entry.term} shares uid with ${seen.get(entry.uid)}`)
    else seen.set(entry.uid, entry.term)
  }
  if (bad.length) {
    throw new Error(`glossary uids must be present and unique -- ${bad.join("; ")}`)
  }
}

assertUidsAreUnique()

export function getTerms(): Record<string, GlossaryTerm> {
  return confirmedTerms
}

export function getTermCount(): number {
  return Object.keys(confirmedTerms).length
}

export function getTermById(id: string): GlossaryTerm | undefined {
  return confirmedTerms[id]
}

/**
 * The `id` of an entry merged into another -> the survivor's `id`. Keeps the
 * deleted entry's URLs and API paths resolving. Consulted only on a miss, and
 * deliberately not part of the surface-form index, so /filter never sees it.
 */
export const RETIRED_IDS = new Map<string, string>([
  ["web-3-0", "web3"],
  ["public-goods", "public-good"],
  ["state-channels", "state-channel"],
])

for (const [from, to] of RETIRED_IDS) {
  if (!surfaceFormIndex.has(to)) throw new Error(`retired id ${from} points at missing id ${to}`)
  // A live entry reusing the old id would be silently shadowed by the redirect.
  if (surfaceFormIndex.has(from)) {
    throw new Error(`retired id ${from} is also a live id or surface form of ${surfaceFormIndex.get(from)}`)
  }
}

export function resolveTerm(query: string): GlossaryTerm | undefined {
  const q = query.toLowerCase()
  const key = surfaceFormIndex.get(q) ?? surfaceFormIndex.get(RETIRED_IDS.get(q) ?? "")
  if (key) return confirmedTerms[key]
  return undefined
}

export function getSurfaceFormIndex(): Map<string, string> {
  return surfaceFormIndex
}

export function getMatchPattern(): RegExp {
  return matchPattern
}

export function getDerivedPlurals(): ReadonlyMap<string, string> {
  return derivedPlurals
}

export function getCaseSensitiveForms(): ReadonlyMap<string, readonly string[]> {
  return caseSensitiveForms
}

export async function loadTranslations(
  lang: string
): Promise<Record<string, TranslationEntry>> {
  if (translationCache.has(lang)) {
    return translationCache.get(lang)!
  }

  try {
    // Dynamic import for translation files
    const mod = await import(`../data/translations/glossary-${lang}.json`)
    const translations = mod.default as Record<string, TranslationEntry>
    translationCache.set(lang, translations)
    return translations
  } catch {
    return {}
  }
}

export const SUPPORTED_LANGUAGES = [
  "ar",
  "bn",
  "cs",
  "de",
  "es",
  "fr",
  "hi",
  "id",
  "it",
  "ja",
  "ko",
  "mr",
  "pl",
  "pt-br",
  "ru",
  "sw",
  "ta",
  "te",
  "tr",
  "uk",
  "ur",
  "vi",
  "zh",
  "zh-tw",
]

export interface LanguageStats {
  code: string
  translatedTerms: number
  totalTerms: number
  completionPercent: number
  confidenceBreakdown: { high: number; medium: number; low: number }
}

/**
 * Coverage figures for one language.
 *
 * Shared by /api/v1/languages and the /languages page. They were separate
 * copies of the same loop, which meant the page's claim that the two "can
 * never disagree" was false the moment either was edited.
 *
 * Only keys present in the master list are counted -- translation files carry
 * 9 orphans that are not master terms. See docs/gotchas.md section 5.
 */
export async function computeLanguageStats(code: string): Promise<LanguageStats> {
  const totalTerms = getTermCount()
  const masterKeys = new Set(Object.keys(getTerms()))
  const translations = await loadTranslations(code)
  const validKeys = Object.keys(translations).filter((k) => masterKeys.has(k))

  const confidenceBreakdown = { high: 0, medium: 0, low: 0 }
  for (const key of validKeys) {
    const conf = translations[key].confidence ?? "high"
    if (conf in confidenceBreakdown) {
      confidenceBreakdown[conf as keyof typeof confidenceBreakdown]++
    }
  }

  return {
    code,
    translatedTerms: validKeys.length,
    totalTerms,
    completionPercent: Math.round((validKeys.length / totalTerms) * 100),
    confidenceBreakdown,
  }
}
