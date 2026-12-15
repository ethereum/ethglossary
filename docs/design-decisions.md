# Design decisions

Load when tempted to introduce a new framework, dependency, storage layer, or to break a v1 convention. These are settled decisions -- relitigating them costs the user time and they are unlikely to change without strong new evidence.

## Stack

**Hono + @hono/zod-openapi + @scalar/hono-api-reference, shipped as a container.**

Reasoning:
- Runtime-portable: the same app ran on Cloudflare Workers and now runs in a container on Ethereum Foundation infrastructure with no application code change. No Google/AWS dependency.
- Zod schemas double as runtime validation and OpenAPI source. Auto-generated docs are a real win we lose if we migrate to Next.js, NestJS, or a framework with separate validation and docs systems.
- TypeScript everywhere; esbuild bundles the server into a single file, Tailwind compiles the stylesheet.

Do not migrate to Next.js or another framework without a strong reason. "I want server components" is not strong enough.

## Storage

**Glossary JSON is bundled into the build.**

Reasoning:
- ~15MB of data, loaded once at startup.
- Read-only data -- no need for a database.
- Bundling eliminates a request hop and keeps cold-start latency tiny.

Phase 2 (built; see "Community feedback" below) adds a database for community feedback. The store is **Postgres**, provisioned and run by Ethereum Foundation devops and handed to the app as a `DATABASE_URL` environment variable. Not a third-party hosted database, not anything Google-touched. The schema is plain SQL in `migrations/`, to be applied by the app itself at startup, so it stays portable. Feedback is advisory: the database never changes what the site or API serves.

## Versioning and API stability

**`/api/v1/` prefix from day one. Breaking changes to the public contract get a new major version.**

The repo uses pragmatic semver:

- **Patch** (0.x.y -> 0.x.y+1): data corrections, typo fixes, audit-script changes, docs-only updates, anything invisible to API consumers.
- **Minor** (0.x.0 -> 0.x+1.0): additive changes -- new optional response fields, new endpoints, new master entries, new pattern families in `content-filter.ts`, internal refactors with no contract change.
- **Major** (pre-1.0: encoded in a minor bump with a CHANGELOG callout; post-1.0: `0.x -> 1.0` or `1.x -> 2.x`): any change to the public contract. Breaking changes also require a new `/api/vN/` route prefix.

### What is public (changes require a version bump)

- Endpoint paths under `/api/v1/` and the root meta-paths (`/openapi.json`, `/docs`, `/llms.txt`).
- Request shapes for each endpoint (per the auto-generated OpenAPI spec at `/openapi.json`).
- Response shapes: field names, types, optionality, enum values that appear in responses.
- Semantic behavior: same input must produce the same response shape, modulo additive optional fields.

The OpenAPI spec at `/openapi.json` is the source of truth. If the OpenAPI declares it, it is part of the public contract.

### What is internal (may change without a major bump)

- The internal shape of `src/data/glossary-terms-enhanced.json` beyond what the API exposes (e.g., `content_occurrences`, `content_files`, `sources`).
- `src/data/glossary-schema.json` -- aspirational; does not validate runtime data today.
- `src/lib/*` helper code, the surface-form index construction.
- `scripts/audit-glossary.mjs` heuristics, report shape, and the term_role assignment logic.
- Enum values that are stored in data but not exposed in API responses.

### Breaking change examples (major bump or `/api/v2/`)

- Removing or renaming a response field.
- Tightening a Zod enum (removing a value from `casing`, `script_rule`, etc.).
- Changing the semantics of an existing field.
- Removing or renaming an endpoint.
- Changing `/api/v1/filter` matching so existing source content produces different matches for the same terms.
- Removing a master entry that a known surface form has resolved to.

### Non-breaking change examples (minor or patch)

- Adding a new optional response field.
- Adding a new endpoint.
- Adding a new pattern family in `STANDARD_PATTERNS` (existing matches unchanged; new matches appear).
- Adding a new master entry (existing entries unaffected; filter may return additional matches in `/filter`).
- Correcting a `script_rule` value on an existing entry (the field value is exposed, but the change reflects existing-policy accuracy, not a contract change). If in doubt, flag in the commit message and bump minor.
- Updating a translation string (the response shape stays the same; the string content changes).

### Deprecation policy

To deprecate a field or endpoint pre-1.0:

1. Update the OpenAPI description to call out the deprecation and the replacement (if any).
2. Keep serving correctly for at least one minor version.
3. Remove in the next minor; document the removal in the CHANGELOG.

Post-1.0, a deprecation-then-removal cycle crosses a major version.

## Auth

**Read auth: open, forever. No API key for reads.**

Write auth (decided 2026-09-09, shipped in the sign-in PR):

- **GitHub, Discord and Sign-In with Ethereum** in the first release;
  **passkeys** next. One sign-in method per account; no linking, no roles,
  no admin users. Farcaster is not planned unless asked.
- **No passwords, no emails.** No email scope is requested from any
  provider; magic links are out for that reason. The only thing stored about
  a person is the provider's stable id, plus an optional display name and a
  verified ENS name.
- **Scopes are the minimum:** none for GitHub, `identify` for Discord.
  Provider tokens are used for one profile request and never stored.
- **Sessions** are opaque random tokens stored hashed in Postgres, sent as an
  HttpOnly cookie. No JWTs. OAuth state and SIWE nonces are stored hashed
  too.
- **OAuth is hand-rolled** (two providers, about sixty lines each). Arctic
  was deprecated in July 2026; `@hono/oauth-providers` bundles Google,
  Microsoft and Facebook modules and is out on that ground.
- **`ETH_RPC_URL` is optional:** without it SIWE accepts EOA wallets only and
  records no ENS name. The default is a keyless public endpoint.
- **Accounts are optional to the site.** Without a database, sign-in is a
  503 and the glossary is unaffected.
- **No Google.** Ever.

## Community feedback

**Advisory, hash-anchored, private by default.** Decided 2026-09-09.

- Feedback never changes the glossary. It is exported and reviewed by
  maintainers; the edit path is a pull request against the JSON files.
- Every vote or suggestion is about the exact value the reviewer saw,
  keyed by its content hash, so a deploy that changes a slot resets that
  slot for everyone and nothing is silently re-attributed.
- Up/down counts are public. Suggestions and proposals are visible to their
  author and to maintainers only, and no visitor ever sees another's name.
- Progress and history are derived from content hashes and the startup
  indexer, never stored as flags.
- Withdrawing keeps the row, as status `withdrawn` (decided 2026-10-01):
  the author still sees it and can re-submit it while its subject is
  unchanged, the review export skips it by default, and suggesting the
  same value again reopens the same row.
- The English entry is reviewable too: a thumb on the definition, hashed
  on its own, and a "Suggest changes" form whose fields each become one
  metadata proposal, recorded together in one transaction so a retry can
  never duplicate half a form.
- A declined suggestion still counts as a review of that slot. Only
  withdrawing un-reviews it; an accepted one changes the slot's hash and
  resets it for everyone by construction.

## Payload caps

**1MB on `/filter`.** Zod-enforced via `FilterRequest`. Most translation pipelines hit much less than this; the cap exists to prevent worker DoS via giant payloads. (Initially set to 100KB; raised to 1MB after a real translation source file exceeded the lower cap.)

## Caching

Aggressive on reads, none on writes:

- `/api/v1/info` -- 1 hour
- `/api/v1/style-guide/*` -- 1 day + 7-day stale-while-revalidate
- `/api/v1/languages` -- 1 day
- `/api/v1/translations/*` -- 1 day + 7-day stale-while-revalidate
- `/api/v1/schema` -- 7 days
- `/api/v1/filter` -- `no-store`

Reasoning: the glossary changes weekly at most. Aggressive caching keeps origin load low and the experience fast.

## Domains

**No domain hardcoded anywhere.**

The OpenAPI spec self-derives `servers` from the request origin (see `src/index.ts`). The README explicitly says "consumers should not hardcode any domain."

The repo lives at `github.com/ethereum/ethglossary` and the site at `https://glossary.ethereum.org`; the code learns neither. The host comes from the request and the scheme from the proxy's `X-Forwarded-Proto` (see `src/lib/request-origin.ts`), so a change of host needs no code change.

## License

**MPL-2.0** (Mozilla Public License 2.0). Weak copyleft -- modifications to MPL files must be MPL, but the license does not "infect" the broader project. Compatible with typical commercial use.

Do not change the license without explicit ask. Do not add a CLA. Do not relicense to a more permissive license; the weak copyleft is intentional.

## Translation policy

**v1 locked on 2026-05-10.** Captured in `docs/translation-policy.md`.

The policy was synthesized from pre-existing ethereum.org translation pipeline guidance and validated by two parallel Gemini 3.1 Pro analyses with explicit disagreement resolution. The v1 lock means:

- The five resolved disagreements (Bengali numerals, ja/ko UI tags, ru/uk brands, Tamil prose, zh-tw style) are not up for re-debate without new evidence.
- The 11-value term-role taxonomy and 6-value `script_rule` enum are the target shape.
- Downstream consumers can rely on these conventions.

Native-speaker review for several confidence-medium decisions is queued but not yet done (see policy §9.2). When native speakers become available, those are the first review tasks -- they do not invalidate the v1 lock.

## UI components

**No component library. shadcn's token convention, not its components.**

The semantic token layer in `src/ui/app.css` follows shadcn's naming --
`background` / `foreground` pairs, `card`, `muted`, `secondary`, `accent`,
`primary`, `border`, `input`, `sidebar`. That half is deliberate and worth
keeping: it is a well-worn vocabulary and it stops tokens being named after
the one element they happen to be used on.

shadcn's *components* are React. They are copy-in source built on Radix
primitives, and there is no vanilla or hono/jsx distribution. Adopting them
means adding React, react-dom, a hydration entry point and a client bundler to
a site that currently ships **~2.5 KB of gzipped JavaScript in total**.
react-dom alone is 43 KB gzipped -- roughly nineteen times the entire client
payload -- before any Radix primitive or the component itself.

What earns most of the benefit at none of the cost is the platform:

- The mobile drawer is a `<dialog>` opened with `showModal()`. The browser
  supplies the focus trap, inerts the page behind it, closes on Escape,
  restores focus to the trigger, and renders the backdrop. Its close button is
  a `<form method="dialog">` and needs no script at all.
- Its transition is `@starting-style` plus `transition-behavior: allow-discrete`,
  which is what an animation library would be wrapping anyway.
- The click-to-explain popovers are one shared 4 KB island, because a native
  `title` never fires on touch.

Revisit this only if the app grows genuinely stateful client UI -- a
multi-step suggestion form, live vote counts, optimistic updates. Reaching for
React to get one drawer is the trade to refuse. If it is revisited, the
question is React-plus-shadcn versus a framework-agnostic headless library
(Zag.js has a vanilla adapter), not shadcn versus hand-rolled.
## Code is not translated

**There is no `code` translation context, and there should not be one.**

The slot existed and was populated for all 24 languages before being removed.
It did not survive contact with its own data:

- It varied by language in **345 of 523 terms (66%)**, despite being documented
  as "almost always the English original, because translating it would break
  the thing it names".
- It was the `id` slug with different casing in **486 of 523 (93%)**.
- Every language mixed **five to seven** casing conventions, and the same term
  drew different ones in different languages -- `accountAbstraction` in 19,
  `account_abstraction` in 4, `account-abstraction` in 1. Language has nothing
  to do with casing, so that is 24 translators guessing independently.
- Several languages translated the identifier outright -- `dompet_dingin`,
  `zimny_portfel`, `signatureNumerique` -- which is precisely what the slot's
  own rule forbade.
- Person names got a `code` form containing a space (`Vitalik Buterin`), which
  is not an identifier in any language.

The reason it could not work: **identifier casing is a property of the codebase
and the position, not of the term.** `gas price` is `gasPrice` in Solidity,
`gas_price` in Python, `GAS_PRICE` as a constant, `gas-price` as a CLI flag. A
glossary cannot know which, so asking a translator to pick one produces noise.

### What replaces it

Nothing needed to. Both sides of the integration already excluded code
structurally, and neither ever read the slot:

- `POST /api/v1/filter` strips fenced blocks and inline code before matching
  (`src/lib/content-filter.ts`), so a term in backticks is never returned.
- The ethereum.org intl-pipeline extracts fenced blocks to placeholders before
  the content reaches a model and restores them verbatim, and marks inline code
  `translatable: false`.
- Code **comments** are the exception on both sides: prose that happens to sit
  inside a block, extracted and translated as prose, then restored.
- Where a term must stay Latin in running prose, that is `script_rule:
  always_latin` / `keep_latin` -- decided once per term, authoritatively.

`docs/translation-policy.md` already relied on the same principle for Bengali
and Urdu numerals: "the pipeline uses markdown structure (code fences, inline
backticks, JSX attributes) for boundary detection".

### Removal

Removed outright rather than deprecated-then-removed. The field appeared in one
response only (`GET /api/v1/translations/{lang}/{termId}`), pre-1.0, and the one
known consumer never read any context slot -- a search for `contexts` across the
whole intl-pipeline returns a single hit, an English word in a comment. Keeping
523 x 24 arbitrary values served only to invite someone to consume them.

## Plural fallback

**Regular English plurals are derived at load, not stored.** Decided 2026-12-14.

`/filter` matches whole surface forms with no stemming, and only 9 of 548 entries carried `forms.plural`, so "validators", "full nodes" and "smart contracts" matched nothing and reached translation prompts without a glossary hint. `src/lib/glossary-data.ts` now derives a plural for every countable entry and adds it to the surface-form index (319 keys at the time of writing; 30 of them are acronym plurals, accepted in 32 spellings).

- **Roles:** `concept` and `cryptographic-primitive`, except entries whose `casing` is `proper` or `uppercase` (Poseidon, Danksharding, RANDAO). Brands, networks, people, programming languages and identifiers are proper names. Tickers and standards get no regular plural; a fixed list of countable acronyms is the only exception (below).
- **Sources:** the term, `forms.base` and non-deprecated aliases, each only when the index resolves it to this entry, so an alias shared with another entry takes its plural with it. Avoid forms are not sources.
- **Rule:** inflect the last word: consonant + y -> ies; ss, x, z, ch, sh -> +es; otherwise +s. Irregular: epoch -> epochs. "indices" is left out: in ethereum.org prose it means validator or SSZ indices, not the query-index entry.
- **Skipped:** a form with digits or punctuation other than a hyphen or straight apostrophe (so parenthetical forms like "non-fungible token (NFT)"); a head-initial phrase (a function word after the first word: "proof of stake", "peer-to-peer"); a mixed-case or all-caps last word, also in a lowercase spelling of that same form (`forms.base` "defi" next to "DeFi"); a last word under 3 letters, ending in a single s, or in -ing, -ed (not -eed: "price feeds" stays), -ness, -ity, -ism, -ics, -able, -less, -ic, -safe, -graphy, -data or -space; the units wei, gwei, finney and szabo. The irregular list is consulted first, so it also rescues words a suffix would skip (mechanism, witness).
- **Never overrides:** a derived plural is added only where the index has no such key, so an explicit `forms.plural`, alias, avoid form, id or another entry's form always wins. The first entry to derive a form keeps it. An entry with `forms.plural` derives nothing from its term and base (its aliases still derive), so `forms.plural` replaces a wrong derived plural rather than adding to it.
- **Excluded plurals,** whose usual meaning in prose is not the entry's: requires, asserts, states, tips, claims, slashes, ethers, difficulties, discoveries, builders, libraries, messages, stakes, strategies, solvers, delegates, stakers (the `staker` alias sits on `stake`, so the plural would be answered with the noun "stake"). "protocols" stays although most uses mean DeFi protocols: every language renders both senses with the same word.
- **Acronym plurals** are an explicit list (NFTs, DAOs, L2s, SNARKs, zk-SNARKs, zkEVMs, TEEs and so on), matched in the listed spellings only, because their lowercase forms are English words ("tees", "dais"). Each singular must resolve to a `concept` or `ticker-or-standard` entry or the module refuses to load; so does an acronym plural whose key another form already holds, since it would then match in any case. The case check is a `/filter` rule: single-term resolution is case-insensitive throughout, so `/style-guide/tees` still finds TEE.
- **Behaves like an explicit plural:** counted under its entry in `/filter`, and resolved by `/style-guide/{termId}`, `/translations/{lang}/{termId}` and the new-term duplicate check.

Forms that never occur in prose ("privacies", "turing completes") are left in rather than chased with more suffix rules: they cannot match anything.

**Compatibility.** Additive, in the same class as a new master entry: the response shape is unchanged, and existing content returns the same terms plus plural occurrences that used to be missed.

**Gemini 3.1 Pro review (2026-12-14).** Asked to critique roles, rules, irregulars, false positives, acronyms and runtime-vs-data.

- Adopted: the role set; skipping -able, -less, -ic, -safe, -graphy, -data and -space; invariant ether units; excluding requires, asserts, slashes and ethers; case-sensitive acronym plurals with currencies and mass nouns (ETHs, DAIs, MEVs, TVLs, PoWs) left out; resolving derived plurals in single-term lookups too, as explicit plurals already are.
- Rejected: skipping -al and -ive (would drop withdrawals, proposals, derivatives) and -code (opcodes); excluding reverts, deploys, approves, burns, mints and syncs, whose entries are defined as those verbs, so the plural is the same sense the singular already matches; leaf, matrix and vertex irregulars (no such entries); index -> indices (taken at first, dropped after review).
- Rejected: generating `forms.plural` into the data. `forms.plural` holds one string, so alias plurals ("zk-proofs", "shard chains", "drainers") cannot be stored; 300-odd mechanical edits would bury the few irregular ones; and a new term would match its plural only if its author remembered to add one. The derivation is deterministic and unit-tested, and `forms.plural` stays the override.
- Deferred: deriving from the part before a parenthesis in general. The expanded singular of "decentralized exchange (DEX)" and similar entries is not an index key either, so that is a gap in singular matching to fix first, with its plural. One case could not wait: "non-fungible token(s)" matched the `fungible token` entry across the hyphen, which the new plural would have made far more frequent, so the NFT entry gained the alias "non-fungible token" (and with it the plural).
- Added beyond the review: excluding states, tips, claims, difficulties, discoveries, builders, libraries, messages, stakes, strategies, solvers, delegates and stakers, which Gemini did not flag but whose plural is dominated by another sense in ethereum.org prose ("the spec states", "security tips", "false claims", "web3 builders", "JavaScript libraries", "high stakes", "sync strategies", "SMT solvers"); skipping `proper` and `uppercase` entries; zk-SNARKs, zk-STARKs, zkEVMs and zkVMs as acronym plurals.

### Plural duplicates merged

`rollups`, `public goods` and `state channels` were confirmed entries next to their singulars, which split their translations (zh rendered rollup as "Rollup" and rollups as 汇总) and blocked the derived plural. Each is now `forms.plural` on the singular, as `events` became on `event`, and is deleted from all 24 translation files. The survivor keeps its definition and translations and takes over the duplicate's `references`, its ethereum.org glossary and tooltip flags, and its usage counts where they are higher. The duplicates' translated terms and aliases were carried over as aliases of the survivor wherever the survivor did not already hold them as its term, an alias or a `plurals` form (zh-tw 卷積, which means convolution, was dropped). In ar, bn, ta, te and ur the deleted `public goods` entry had the economics term (سلع عامة, সর্বজনীন সম্পদ, பொதுப் பொருட்கள், ప్రజా వస్తువులు, عوامی اشیاء) where the survivor reads as "public welfare"; those are now aliases, and promoting them to the term is a translation review item. `public-goods` and `state-channels` are in `RETIRED_IDS`; `rollups` cannot go there (the load check refuses a live surface form), so `/style-guide/rollups` serves the rollup page under its own URL rather than a 301, as `/style-guide/events` already did. No other singular/plural pair exists; `liquidity tokens`, `verkle trees`, `trust assumptions`, `consensus rules` and `withdrawal-credentials` are plural-only keys with no singular entry.

### zh and zh-tw: rollup stays Latin

Decided 2026-12-14 with Gemini 3.1 Pro. zh and zh-tw both use Latin `Rollup` for rollup, `乐观 Rollup` / `樂觀 Rollup` and `零知识 Rollup` / `零知識 Rollup`, as per-term `keep_latin` overrides of the `translate` rule, documented in each entry's note. 汇总/匯總 and 卷叠/卷疊 stay as aliases; 聚合 and 卷積 (convolution) are dropped. Compounds, morphology and examples in other entries (zh: zero-knowledge, zero-knowledge proof, prover, fraud proof, fault proof, batching, validium; zh-tw: zero-knowledge, zero-knowledge proof, fraud proof, fault proof, validity proof, danksharding) now use the same forms with one space between Han and Latin, and a unit test keeps every entry with a master key that way. The orphan `zk` key (no master entry, never served) keeps "ZK Rollup", an accepted alias, because that entry is the Latin ZK. `zero-knowledge rollup` gained the English aliases "ZK-rollup" and "ZK rollup": before, "ZK-rollups" matched only the `zk` alias of zero-knowledge proof plus `rollup`, so zh prompts got 零知识证明 + Rollup. Evidence on ethereum.org dev, counted by line with URLs and code removed: zh has 529 lines of bare "Rollup" against roughly 165-230 rollup-sense lines of 汇总 (which also means "summary") and 31 of 卷叠; zh-tw is closer, about 268 bare "Rollup" against roughly 330-500 rollup-sense 匯總 and 92 卷疊, but its compounds were already 樂觀 Rollup (118 lines) and ZK Rollup (137), and 匯總 carries the same "summary" ambiguity. pq-website writes "Rollup" throughout zh. Choosing one form per language keeps the base term and its compounds consistent, which is what the translation models need.

## "Do not relitigate" list

If you find yourself proposing one of these, stop and ask:

- Switching stacks (Next.js, NestJS, FastAPI, etc.)
- Adding React or a component library to get one interactive widget
- Reintroducing a per-term `code` translation form
- Moving to a database for read data
- Adding Google, OpenAI, Amazon, or Microsoft dependencies
- Removing the `/api/v1/` prefix
- Adding telemetry or analytics
- Hardcoding a domain
- Adding a CLA
- Relicensing
- Re-debating any of the five resolved policy disagreements

If new evidence genuinely warrants reconsideration, present it to the user. Do not silently change.
