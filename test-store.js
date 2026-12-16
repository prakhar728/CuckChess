// MongoDB stand-in for the deterministic request budget test. CI also runs
// the round trip, predicates and authorization tests against MongoDB 8.
export function memory() {
  const row = { version: 0, body: '{}' }
  const counts = { snapshots: 0, commits: 0, limits: 0 }
  const buckets = new Map()
  const store = {
    counts,
    row,
    state: {
      async findOne(filter, options) {
        const unless = filter.$nor?.[0]
        if (unless && row.indexVersion === row.version) {
          const matches = Object.entries(unless).every(([name, condition]) => {
            if (name === '$expr') return true
            const value = name.split('.').reduce((o, k) => o?.[k], row)
            return typeof condition === 'string' ? value === condition : value > condition.$gt
          })
          if (matches) return null
        }
        if (options?.projection?.indexVersion)
          return structuredClone({
            version: row.version,
            indexVersion: row.indexVersion,
            wallets: row.wallets,
          })
        counts.snapshots++
        return { version: row.version, body: row.body }
      },
      async updateOne(filter, update) {
        if (filter.version !== row.version) return { matchedCount: 0 }
        Object.assign(row, structuredClone(update.$set))
        row.version++
        counts.commits++
        return { matchedCount: 1 }
      },
    },
    limits: {
      async findOneAndUpdate(filter, change) {
        counts.limits++
        const totals = buckets.get(filter._id) ?? {}
        for (const [k, v] of Object.entries(change.$inc)) totals[k] = (totals[k] || 0) + v
        buckets.set(filter._id, totals)
        return { ...totals }
      },
    },
    history: {
      async findOne() {
        return null
      },
    },
  }
  return async () => store
}
