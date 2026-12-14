// "Did you mean …?" suggestions for misspelt names.

/** Levenshtein distance: the fewest single-character edits that turn `a` into `b`. */
export function editDistance(a: string, b: string): number {
  let previousRow = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const substitution = previousRow[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      row.push(Math.min(previousRow[j] + 1, row[j - 1] + 1, substitution))
    }
    previousRow = row
  }
  return previousRow[b.length]
}

/**
 * The candidate `name` was most likely meant to be, or `undefined` if none is
 * close enough.
 *
 * A candidate that differs only in case always wins. Otherwise the closest
 * candidate is suggested if it is at most `min(2, floor(length / 3))` edits
 * away, so very short names never get a guess. Pass `allowed` to set a
 * different number of edits. Ties go to the earlier candidate.
 */
export function closestName(
  name: string,
  candidates: Iterable<string>,
  allowed = Math.min(2, Math.floor(name.length / 3)),
): string | undefined {
  const lower = name.toLowerCase()
  let best: string | undefined
  let bestDistance = Infinity
  for (const candidate of candidates) {
    if (candidate === name) continue
    const candidateLower = candidate.toLowerCase()
    if (candidateLower === lower) return candidate
    const distance = editDistance(lower, candidateLower)
    if (distance <= allowed && distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}
