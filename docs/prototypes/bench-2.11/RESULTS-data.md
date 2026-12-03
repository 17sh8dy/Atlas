# Intent benchmark, raw tables (generated 2026-11-25T17:08:25.213Z)

## Rules alone (no model)

| | n | right action | WRONG action | of which asks first (confirm skill) | no action (falls through / asks) | false action on conversation |
|---|---|---|---|---|---|---|
| dev | 152 | 149 (98.0%) | 3 (2.0%) | 0 | 0 (0.0%) | 2/22 |
| heldout | 548 | 492 (89.8%) | 12 (2.2%) | 2 | 44 (8.0%) | 1/42 |

## Retrieval: right skill among the first K candidates (action sentences only)

| retriever | set | @1 | @3 | @5 | @8 | @12 | @20 |
|---|---|---|---|---|---|---|---|
| bm25 | dev | 81.5% | 90.0% | 91.5% | 94.6% | 95.4% | 95.4% |
| bm25 | heldout | 61.5% | 75.3% | 80.0% | 83.2% | 86.4% | 89.9% |
| emb:all-minilm | dev | 69.2% | 84.6% | 90.8% | 93.8% | 95.4% | 97.7% |
| emb:all-minilm | heldout | 74.1% | 87.7% | 92.3% | 94.3% | 95.5% | 97.4% |
| rrf:all-minilm | dev | 82.3% | 93.8% | 94.6% | 95.4% | 97.7% | 99.2% |
| rrf:all-minilm | heldout | 71.1% | 85.8% | 92.1% | 94.9% | 96.4% | 97.4% |
| emb:embeddinggemma | dev | 76.2% | 91.5% | 94.6% | 97.7% | 97.7% | 98.5% |
| emb:embeddinggemma | heldout | 80.0% | 92.9% | 96.4% | 97.6% | 98.6% | 98.8% |
| rrf:embeddinggemma | dev | 84.6% | 93.1% | 94.6% | 96.2% | 98.5% | 99.2% |
| rrf:embeddinggemma | heldout | 72.1% | 89.3% | 93.3% | 96.8% | 97.4% | 98.0% |
| emb:nomic-embed-text | dev | 66.9% | 83.8% | 87.7% | 90.8% | 94.6% | 94.6% |
| emb:nomic-embed-text | heldout | 68.0% | 82.0% | 85.6% | 87.9% | 91.1% | 92.9% |
| rrf:nomic-embed-text | dev | 79.2% | 89.2% | 93.1% | 94.6% | 95.4% | 96.9% |
| rrf:nomic-embed-text | heldout | 68.6% | 81.8% | 86.4% | 89.3% | 94.1% | 95.8% |
| emb:qwen3-embedding_0.6b | dev | 77.7% | 91.5% | 93.8% | 96.9% | 97.7% | 99.2% |
| emb:qwen3-embedding_0.6b | heldout | 81.8% | 93.5% | 96.8% | 98.0% | 98.6% | 98.8% |
| rrf:qwen3-embedding_0.6b | dev | 81.5% | 93.8% | 95.4% | 97.7% | 99.2% | 100.0% |
| rrf:qwen3-embedding_0.6b | heldout | 71.3% | 89.7% | 93.3% | 95.8% | 97.8% | 99.0% |

## Embedding matching as a classifier (no generation)

Threshold and margin chosen on DEV only: the most right answers with dev wrong-action rate at or under 2%.

| model | theta | margin | dev right | dev WRONG | held-out right | held-out WRONG | held-out false action on conversation | cpu ms/query (median) | gpu ms/query | RAM (cpu) |
|---|---|---|---|---|---|---|---|---|---|---|
| all-minilm | 0.78 | 0 | 34.2% | 2.0% | 33.4% | 1.1% | 0/42 | 13 | 12 | - |
| embeddinggemma | 0.65 | 0 | 46.1% | 2.0% | 46.0% | 1.5% | 0/42 | 27 | 18 | - |
| nomic-embed-text | 0.73 | 0.01 | 42.1% | 2.0% | 37.6% | 1.8% | 0/42 | 27 | 13 | - |
| qwen3-embedding_0.6b | 0.82 | 0 | 50.0% | 1.3% | 43.1% | 1.6% | 0/42 | 88 | 18 | 4429 MB |

## Small model as a constrained intent parser: every sentence, standalone

| run | n | right action | WRONG action | of which asks first (confirm skill) | no action (falls through / asks) | false action on conversation |
|---|---|---|---|---|---|---|

Invalid replies (not one of the offered ids / not JSON) and errors are counted as "no action".

## Arguments: agreement with the rules, where both picked the right skill

| run | compared | agree |
|---|---|---|

## Speed and memory

| run | requests | prompt tokens (median) | prompt ms (median) | prompt tok/s | gen tok/s | end-to-end ms median | p90 | first load ms | memory | of which GPU |
|---|---|---|---|---|---|---|---|---|---|---|

## The ladder on held-out: rules first, then each later tier only sees what earlier tiers left

| ladder | n | right action | WRONG action | of which asks first (confirm skill) | no action (falls through / asks) | false action on conversation |
|---|---|---|---|---|---|---|
| rules | 548 | 492 (89.8%) | 12 (2.2%) | 2 | 44 (8.0%) | 1/42 |
| rules > embed all-minilm | 548 | 504 (92.0%) | 12 (2.2%) | 2 | 32 (5.8%) | 1/42 |
| rules > embed embeddinggemma | 548 | 509 (92.9%) | 12 (2.2%) | 2 | 27 (4.9%) | 1/42 |
| rules > embed nomic-embed-text | 548 | 505 (92.2%) | 13 (2.4%) | 2 | 30 (5.5%) | 1/42 |
| rules > embed qwen3-embedding_0.6b | 548 | 505 (92.2%) | 13 (2.4%) | 2 | 30 (5.5%) | 1/42 |
