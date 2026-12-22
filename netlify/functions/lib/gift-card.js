// netlify/functions/lib/gift-card.js
//
// Бонусы (gift-card в Strapi).
//
// Остаток бонуса не хранится счётчиком — он считается по заказам, как
// использование промокодов:
//   остаток = initial_amount
//           − сумма giftCardAmount оплаченных заказов с этим кодом
//           − сумма giftCardAmount заказов "pending" моложе RESERVE_MINUTES
//           − used_in_store (потрачено в физическом магазине, вписывают в Strapi)
// Вторая строка — «бронь»: пока человек на странице оплаты Bold, его часть
// бонуса не может потратить кто-то другой с тем же кодом. Неоплаченный заказ
// через RESERVE_MINUTES перестаёт держать бронь сам — ничего чистить не нужно.

import crypto from "node:crypto"
import { strapiGet } from "./promo.js"

const STRAPI_URL = (process.env.STRAPI_URL || "https://proper-gem-a18dd78c57.strapiapp.com").replace(/\/+$/, "")
const STRAPI_TOKEN = (process.env.STRAPI_API_TOKEN || "").trim()

// Правила, согласованные с клиенткой
export const GIFT_CARD = {
  id: "gift-card",          // id строки бонуса в корзине и в заказе
  min: 150000,
  max: 3000000,
  step: 50000,
  maxQuantity: 5,           // одинаковых бонусов в одной строке корзины
  validityYears: 1
}

const RESERVE_MINUTES = 30
const CODE_PATTERN = /^[A-Z0-9-]{4,40}$/
// Без похожих символов (0/O, 1/I/L), чтобы код было легко переписать руками
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

export function isValidGiftAmount(amount) {
  return Number.isInteger(amount) &&
    amount >= GIFT_CARD.min &&
    amount <= GIFT_CARD.max &&
    (amount - GIFT_CARD.min) % GIFT_CARD.step === 0
}

export function normalizeGiftCode(raw) {
  const code = String(raw || "").trim().toUpperCase().replace(/\s+/g, "")
  return CODE_PATTERN.test(code) ? code : null
}

// HB-XXXX-XXXX
export function generateGiftCode() {
  const pick = () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
  const block = () => Array.from({ length: 4 }, pick).join("")
  return `HB-${block()}-${block()}`
}

function todayInBogota() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })
}

// Дата через N лет в формате YYYY-MM-DD (по Боготе)
export function validUntilFromToday(years = GIFT_CARD.validityYears) {
  const [y, m, d] = todayInBogota().split("-").map(Number)
  const date = new Date(Date.UTC(y + years, m - 1, d))
  return date.toISOString().slice(0, 10)
}

// ---------- запись в Strapi ----------

async function strapiWrite(method, path, data, ms = 10000) {
  if (!STRAPI_TOKEN) throw new Error("STRAPI_API_TOKEN no está configurado")
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(`${STRAPI_URL}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${STRAPI_TOKEN}` },
      body: JSON.stringify({ data }),
      signal: ctrl.signal
    })
    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new Error(`Strapi ${method} ${path.split("?")[0]} HTTP ${res.status}: ${text.slice(0, 200)}`)
    }
    return (await res.json())?.data
  } finally {
    clearTimeout(timer)
  }
}

export const strapiPost = (path, data) => strapiWrite("POST", path, data)
export const strapiPut = (path, data) => strapiWrite("PUT", path, data)

// ---------- проверка и остаток ----------

async function loadCard(code) {
  const q = new URLSearchParams()
  q.set("filters[code][$eqi]", code)
  const data = await strapiGet(`/gift-cards?${q}`)
  return (data?.data || []).find(c => String(c.code || "").toUpperCase() === code) || null
}

// Сколько бонуса уже потрачено или забронировано (кроме заказа excludeOrderId)
async function spentAndReserved(code, excludeOrderId) {
  const cutoff = new Date(Date.now() - RESERVE_MINUTES * 60 * 1000).toISOString()
  const q = new URLSearchParams()
  q.set("filters[giftCardCode][$eqi]", code)
  q.set("filters[$or][0][orderStatus][$eq]", "paid")
  q.set("filters[$or][1][orderStatus][$eq]", "pending")
  q.set("filters[$or][1][createdAt][$gt]", cutoff)
  q.set("fields[0]", "giftCardAmount")
  q.set("fields[1]", "orderStatus")
  q.set("pagination[pageSize]", "100")

  const data = await strapiGet(`/orders?${q}`)
  return (data?.data || [])
    .filter(o => o.documentId !== excludeOrderId)
    .reduce((sum, o) => sum + (Number(o.giftCardAmount) || 0), 0)
}

// Возвращает { card, balance } или { error: "invalid" | "inactive" | "expired" | "empty" }
export async function checkGiftCard(rawCode, { excludeOrderId = null } = {}) {
  const code = normalizeGiftCode(rawCode)
  if (!code) return { error: "invalid" }

  const card = await loadCard(code)
  if (!card) return { error: "invalid" }
  if (card.is_active === false) return { error: "inactive" }
  if (card.valid_until && card.valid_until < todayInBogota()) return { error: "expired" }

  // Онлайн-заказы (оплаченные + бронь) и то, что потрачено в физическом магазине
  // (used_in_store клиентка вписывает в Strapi руками) — та же формула, что
  // у поля balance в Strapi (src/utils/gift-card-balance.ts)
  const used = await spentAndReserved(card.code, excludeOrderId)
  const usedInStore = Math.max(0, Number(card.used_in_store) || 0)
  const balance = Math.max(0, Number(card.initial_amount) - used - usedInStore)
  if (balance <= 0) return { error: "empty" }

  return { card, balance }
}

// ---------- выпуск бонусов после оплаты ----------

// Для каждой строки бонуса в заказе × количество создаёт gift-card.
// Идемпотентно: если по этому заказу бонусы уже выпущены — ничего не делает
// и возвращает уже существующие (повторный вебхук, повтор после ошибки).
export async function issueGiftCardsForOrder(order) {
  const giftLines = (order.items || []).filter(i => i.type === "gift_card")
  if (giftLines.length === 0) return []

  const q = new URLSearchParams()
  q.set("filters[order_id][$eq]", order.documentId)
  q.set("pagination[pageSize]", "100")
  const existing = (await strapiGet(`/gift-cards?${q}`))?.data || []
  if (existing.length > 0) return existing

  const validUntil = validUntilFromToday()
  const created = []
  for (const line of giftLines) {
    for (let n = 0; n < (Number(line.quantity) || 1); n++) {
      const card = await strapiPost("/gift-cards", {
        code: generateGiftCode(),
        initial_amount: Number(line.price),
        balance: Number(line.price),
        valid_until: validUntil,
        is_active: true,
        buyer_email: order.email || null,
        order_id: order.documentId
      })
      created.push(card)
    }
  }
  return created
}
