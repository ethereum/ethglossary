import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  addDerivedPlurals,
  derivePlurals,
  getCaseSensitiveForms,
  getDerivedPlurals,
  getTerms,
  loadTranslations,
  resolveTerm,
  type GlossaryTerm,
} from "./glossary-data"

function entry(term: string, fields: Partial<GlossaryTerm> = {}): GlossaryTerm {
  return {
    id: term.replace(/\W+/g, "-"),
    uid: "0000000000",
    term,
    category: "general",
    term_role: "concept",
    definition: "",
    has_tooltip: false,
    in_glossary: false,
    content_occurrences: 0,
    forms: { base: term.toLowerCase() },
    script_rule: "translate",
    casing: "standard",
    ...fields,
  }
}

/** A minimal index before plurals: term, base, plural, aliases, avoid forms (no adjective or id pass). */
function indexOf(terms: Record<string, GlossaryTerm>): Map<string, string> {
  const index = new Map<string, string>()
  for (const [key, e] of Object.entries(terms)) {
    for (const f of [e.term, e.forms.base, e.forms.plural, ...(e.aliases ?? []).map((a) => (typeof a === "string" ? a : a.term)), ...(e.avoid ?? [])]) {
      if (f) index.set(f.toLowerCase(), key)
    }
  }
  return index
}

describe("derivePlurals", () => {
  it("inflects the last word by the regular rules", () => {
    assert.deepEqual(derivePlurals("strategy"), ["strategies"])
    assert.deepEqual(derivePlurals("relay"), ["relays"])
    assert.deepEqual(derivePlurals("address"), ["addresses"])
    assert.deepEqual(derivePlurals("hash"), ["hashes"])
    assert.deepEqual(derivePlurals("full node"), ["full nodes"])
    assert.deepEqual(derivePlurals("Merkle tree"), ["merkle trees"])
    assert.deepEqual(derivePlurals("index"), ["indexes"])
    // "constructor" is a key on every bare object; lookups must not find Object.prototype.constructor.
    assert.deepEqual(derivePlurals("constructor"), ["constructors"])
  })

  it("uses the irregular list, ahead of the no-plural suffixes", () => {
    assert.deepEqual(derivePlurals("epoch"), ["epochs"])
    assert.deepEqual(derivePlurals("consensus mechanism"), ["consensus mechanisms"])
    assert.deepEqual(derivePlurals("witness"), ["witnesses"])
  })

  it("skips forms that take no regular plural", () => {
    for (const form of [
      "proof of stake", // head-initial phrase
      "peer-to-peer",
      "gas", // ends in s
      "staking", // gerund
      "permissioned", // participle
      "composability", // mass noun
      "trustless", // adjective
      "gwei", // invariant unit
      "DeFi", // mixed-case acronym
      "ETH",
      "layer 2 (L2)", // digits, parentheses
      "Shor’s algorithm",
    ]) {
      assert.deepEqual(derivePlurals(form), [], form)
    }
  })
})

describe("addDerivedPlurals", () => {
  it("never displaces another entry's form", () => {
    const terms = { rollup: entry("rollup"), "rollup list": entry("rollup list", { aliases: ["rollups"] }) }
    const index = indexOf(terms)
    const added = addDerivedPlurals(terms, index)
    assert.equal(index.get("rollups"), "rollup list")
    assert.equal(added.has("rollups"), false)
    assert.equal(added.get("rollup lists"), "rollup list")
  })

  it("lets an explicit plural replace the derived one; aliases still derive", () => {
    const terms = {
      "child chain": entry("child chain", { forms: { base: "child chain", plural: "children chains" }, aliases: ["subchain"] }),
    }
    const index = indexOf(terms)
    const added = addDerivedPlurals(terms, index)
    assert.equal(index.get("children chains"), "child chain")
    assert.equal(index.has("child chains"), false)
    assert.equal(added.get("subchains"), "child chain")
  })

  it("leaves brands, networks, people, tickers and proper names alone", () => {
    const terms = {
      metamask: entry("MetaMask", { term_role: "brand-or-project" }),
      lighthouse: entry("Lighthouse", { term_role: "brand-or-project" }),
      sepolia: entry("Sepolia", { term_role: "network-name" }),
      dai: entry("DAI", { term_role: "ticker-or-standard" }),
      poseidon: entry("Poseidon", { casing: "proper" }),
      randao: entry("RANDAO", { casing: "uppercase" }),
      defi: entry("DeFi", { forms: { base: "defi" } }),
    }
    assert.deepEqual([...addDerivedPlurals(terms, indexOf(terms))], [])
  })

  it("lets a shared alias take its plural to the entry that owns it", () => {
    const terms = { slash: entry("slash", { aliases: ["slasher"] }), slasher: entry("slasher") }
    const index = indexOf(terms)
    addDerivedPlurals(terms, index)
    assert.equal(index.get("slashers"), "slasher")
  })

  it("skips excluded plurals", () => {
    const terms = { require: entry("require"), tip: entry("tip") }
    const index = indexOf(terms)
    addDerivedPlurals(terms, index)
    assert.equal(index.has("requires"), false)
    assert.equal(index.has("tips"), false)
  })
})

describe("zh and zh-tw rollup forms", () => {
  it("use Latin Rollup outside aliases, spaced from Han characters", async () => {
    const terms = getTerms()
    for (const lang of ["zh", "zh-tw"]) {
      const entries = await loadTranslations(lang)
      const bad: string[] = []
      const walk = (v: unknown, path: string) => {
        if (typeof v === "string") {
          if (/汇总|卷叠|匯總|卷疊|卷積|[一-鿿]Rollup|Rollup[一-鿿]/.test(v)) bad.push(`${path}: ${v}`)
        } else if (v && typeof v === "object") {
          for (const [k, x] of Object.entries(v)) if (k !== "aliases" && k !== "notes") walk(x, `${path}.${k}`)
        }
      }
      for (const [key, e] of Object.entries(entries)) if (terms[key]) walk(e, key)
      assert.deepEqual(bad, [], lang)
    }
  })
})

describe("plural index on the live glossary", () => {
  const derived = getDerivedPlurals()
  const terms = getTerms()

  it("pluralizes only concepts, primitives and allowlisted acronyms", () => {
    const acronyms = getCaseSensitiveForms()
    for (const [plural, key] of derived) {
      const role = terms[key].term_role
      if (role === "concept" || role === "cryptographic-primitive") continue
      assert.equal(role, "ticker-or-standard", `${plural} -> ${key}`)
      assert.ok(acronyms.has(plural), `${plural} is not an allowlisted acronym plural`)
    }
    for (const form of ["lighthouses", "sepolias", "randaos", "defis", "poseidons", "eths"]) {
      assert.equal(resolveTerm(form), undefined, form)
    }
  })

  it("keeps every explicit plural on its own entry", () => {
    for (const [key, e] of Object.entries(terms)) {
      if (!e.forms?.plural) continue
      assert.equal(derived.has(e.forms.plural.toLowerCase()), false, e.forms.plural)
      assert.equal(resolveTerm(e.forms.plural)?.term, terms[key].term, e.forms.plural)
    }
  })

  it("resolves a derived plural to its singular entry", () => {
    assert.equal(resolveTerm("validators")?.term, "validator")
    assert.equal(resolveTerm("full nodes")?.term, "full node")
  })

  it("resolves merged plural entries and their old ids to the singular", () => {
    for (const [query, term] of [
      ["rollups", "rollup"],
      ["public goods", "public good"],
      ["public-goods", "public good"],
      ["state channels", "state channel"],
      ["state-channels", "state channel"],
    ]) {
      assert.equal(resolveTerm(query)?.term, term, query)
    }
  })
})
