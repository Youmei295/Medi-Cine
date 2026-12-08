import type { CursorPage, Id, PriceRule, PriceRuleInput, PriceRuleUpdate } from '../types/api'
import { apiRequest, generateIdempotencyKey } from './client'

const priceRulesPath = '/admin/price-rules'

export async function listAdminPriceRules(signal?: AbortSignal): Promise<PriceRule[]> {
  const rules: PriceRule[] = []
  let cursor: string | null = null
  do {
    const page: CursorPage<PriceRule> = await apiRequest<CursorPage<PriceRule>>(priceRulesPath, {
      query: { limit: 100, cursor },
      signal,
    })
    rules.push(...page.items)
    cursor = page.nextCursor
  } while (cursor !== null)
  return rules
}

export function getAdminPriceRule(id: Id, signal?: AbortSignal): Promise<PriceRule> {
  return apiRequest<PriceRule>(`${priceRulesPath}/${encodeURIComponent(id)}`, { signal })
}

export function createPriceRule(input: PriceRuleInput, idempotencyKey = generateIdempotencyKey('price_create')) {
  return apiRequest<PriceRule>(priceRulesPath, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function updatePriceRule(
  id: Id,
  input: PriceRuleUpdate,
  idempotencyKey = generateIdempotencyKey('price_update'),
) {
  return apiRequest<PriceRule>(`${priceRulesPath}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}
