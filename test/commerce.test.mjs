import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cartIdle, cartTotal } from '../src/shared/cart.ts'
import { couponSchema, productConfigSchema } from '../src/shared/commerce.ts'
import { verifyZpaySignature } from '../src/shared/zpaySignature.ts'
import { createHmac } from 'node:crypto'

const item = { productId: 'fivem', productName: 'Fivem', offerId: 'one-day', label: '24 horas', durationDays: 1, priceCents: 1000, clientRoleId: '', downloadChannelId: '', tutorialUrl: '' }

test('carrinho expira após duas horas sem atividade e usa criação como fallback', () => {
  const start = '2026-12-18T00:00:00.000Z'
  const cart = { createdAt: start, lastActivityAt: '2026-12-18T01:00:00.000Z' }
  assert.equal(cartIdle(cart, Date.parse('2026-12-18T02:00:00.000Z')), false)
  assert.equal(cartIdle(cart, Date.parse('2026-12-18T03:00:00.000Z')), true)
  assert.equal(cartIdle({ createdAt: start }, Date.parse('2026-12-18T02:00:00.000Z')), true)
})

test('carrinho soma vários itens e aplica desconto percentual sem ficar abaixo do mínimo Pix', () => {
  assert.deepEqual(cartTotal([item, { ...item, priceCents: 3000 }], { type: 'percent', value: 25, active: true, maxUses: 10, uses: 0, expiresAt: null }), { subtotal: 4000, discount: 1000, total: 3000 })
  assert.deepEqual(cartTotal([item], { type: 'percent', value: 100, active: true, maxUses: 10, uses: 0, expiresAt: null }), { subtotal: 1000, discount: 800, total: 200 })
})

test('cupom vencido não altera o valor e percentual acima de cem é rejeitado', () => {
  assert.equal(cartTotal([item], { type: 'fixed', value: 500, active: true, maxUses: 10, uses: 0, expiresAt: '2020-01-01T00:00:00.000Z' }).total, 1000)
  assert.equal(couponSchema.safeParse({ code: 'PROMO', type: 'percent', value: 101, maxUses: 1, expiresAt: null, active: true }).success, false)
})

test('ofertas duplicadas e preço abaixo de R$ 2 são recusados', () => {
  const base = { name: 'Fivem', title: 'Fivem', description: 'Produto', footer: '', imageUrl: '', color: '#8fcf78', channelId: '', cartCategoryId: '', clientRoleId: '', downloadChannelId: '', downloadUrl: '', tutorialUrl: '', active: false }
  assert.equal(productConfigSchema.safeParse({ ...base, offers: [] }).success, true)
  const offer = { id: 'one-day', label: '24 horas', durationDays: 1, priceCents: 1000 }
  assert.equal(productConfigSchema.safeParse({ ...base, offers: [offer, offer] }).success, false)
  assert.equal(productConfigSchema.safeParse({ ...base, offers: [{ ...offer, priceCents: 199 }] }).success, false)
})

test('webhook aceita somente corpo assinado dentro da janela de tempo', () => {
  const raw = Buffer.from('{"event":"payment.paid"}')
  const now = Date.parse('2026-12-16T12:00:00.000Z')
  const timestamp = String(Math.floor(now / 1000))
  const secret = 'zwhsec_teste'
  const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')
  assert.equal(verifyZpaySignature(raw, timestamp, signature, secret, now), true)
  assert.equal(verifyZpaySignature(Buffer.from('{"event":"payment.failed"}'), timestamp, signature, secret, now), false)
  assert.equal(verifyZpaySignature(raw, timestamp, signature, secret, now + 301000), false)
})
