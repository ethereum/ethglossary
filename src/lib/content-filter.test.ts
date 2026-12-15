import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { filterForContent } from "./content-filter"
import { getSurfaceFormIndex, getTerms } from "./glossary-data"

async function rows(content: string, lang = "zh") {
  const out = await filterForContent(content, "markdown", lang, false)
  return Object.fromEntries(out.map((r) => [r.english, r]))
}

describe("filterForContent with plurals", () => {
  it("matches attesters and attestations to their entries", async () => {
    const r = await rows("The attesters sign attestations.")
    assert.equal(r["attester"]?.translation, "证明人")
    assert.equal(r["attester"]?.occurrences, 1)
    assert.equal(r["attestation"]?.translation, "证明")
    assert.equal(r["attestation"]?.occurrences, 1)
  })

  it("matches derived plurals and reports the singular entry", async () => {
    const r = await rows(
      "Validators run full nodes and verify zero-knowledge proofs and fraud proofs. A validator. Consensus mechanisms need witnesses."
    )
    assert.equal(r["validator"]?.occurrences, 2)
    assert.equal(r["full node"]?.occurrences, 1)
    assert.equal(r["node"], undefined, "full nodes is one match, not node")
    assert.equal(r["zero-knowledge proof"]?.occurrences, 1)
    assert.equal(r["fraud proof"]?.occurrences, 1)
    assert.equal(r["consensus mechanism"]?.occurrences, 1)
    assert.equal(r["witness"]?.occurrences, 1)
  })

  it("matches rollups to the merged rollup entry", async () => {
    const r = await rows("Rollups and a rollup.")
    assert.equal(r["rollup"]?.occurrences, 2)
    assert.equal(r["rollup"]?.translation, "Rollup")
  })

  it("matches ZK-rollups as zero-knowledge rollup, not zero-knowledge proof", async () => {
    const r = await rows("ZK-rollups, ZK rollups and zk-rollups.")
    assert.equal(r["zero-knowledge rollup"]?.occurrences, 3)
    assert.equal(r["zero-knowledge rollup"]?.translation, "零知识 Rollup")
    assert.equal(r["zero-knowledge proof"], undefined)
    assert.equal(r["rollup"], undefined)
  })

  it("matches non-fungible tokens as NFT, not fungible token", async () => {
    const r = await rows("Non-fungible tokens differ from fungible tokens. A non-fungible token.")
    assert.equal(r[getTerms()["non-fungible token (nft)"].term]?.occurrences, 2)
    assert.equal(r["fungible token"]?.occurrences, 1)
  })

  it("matches a consonant+y plural", async () => {
    const r = await rows("DAO treasuries hold cryptocurrencies.")
    assert.equal(r["treasury"]?.occurrences, 1)
    assert.equal(r["cryptocurrency"]?.occurrences, 1)
  })

  it("counts a derived plural as the noun, not the adjective", async () => {
    const r = await rows("Quantum resistances differ. A quantum-resistant scheme.", "de")
    assert.equal(r["quantum resistance"]?.occurrences, 1)
    assert.equal(r["quantum-resistant"]?.occurrences, 1)
  })

  it("does not match excluded plurals", async () => {
    const index = getSurfaceFormIndex()
    const r = await rows(
      "This requires care, the spec states it, here are tips, the claims are false, two slashes, ethers is popular, technical difficulties, new discoveries, it asserts, web3 builders use JavaScript libraries, send messages, high stakes, sync strategies, SMT solvers, it delegates, solo stakers."
    )
    for (const singular of ["require", "state", "tip", "claim", "slash", "ether", "difficulty", "discovery", "assert", "builder", "library", "message", "stake", "strategy", "solver", "delegate", "staker"]) {
      const key = index.get(singular)
      assert.ok(key, singular)
      assert.equal(r[getTerms()[key].term], undefined, singular)
    }
  })

  it("matches acronym plurals only in their exact spellings", async () => {
    const r = await rows("NFTs and DAOs live on L2s, with zkEVMs and zk-SNARKs. TEEs differ from golf tees and nfts.")
    assert.equal(r[getTerms()["non-fungible token (nft)"].term]?.occurrences, 1)
    assert.equal(r[getTerms()["decentralized autonomous organization (dao)"].term]?.occurrences, 1)
    assert.equal(r[getTerms()["layer 2 (l2)"].term]?.occurrences, 1)
    assert.equal(r[getTerms()["zkevm"].term]?.occurrences, 1)
    assert.equal(r[getTerms()["zk-snark"].term]?.occurrences, 1)
    assert.equal(r["TEE"]?.occurrences, 1)
  })
})
