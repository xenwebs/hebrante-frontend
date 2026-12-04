// netlify/functions/create-order.js
//
// Создаёт заказ в Strapi на сервере.
//
// Браузер присылает только: какие товары (slug), какой размер, сколько штук,
// способ доставки, промокод и данные покупателя. Всё, что касается денег —
// цены, скидку, доставку, итог — функция считает сама по данным из Strapi.
// Статус заказа всегда "pending": оплаченным его делает только вебхук Bold.
//
// Публичное право create у Order в Strapi после этого выключено —
// создать заказ можно только через эту функцию (серверным токеном).

import { json, loadValidPromo, calculateDiscount, subtotalOf } from "./lib/promo.js"
import { getFinalPrice } from "../../js/price.js"

const STRAPI_URL = (process.env.STRAPI_URL || "https://proper-gem-a18dd78c57.strapiapp.com").replace(/\/+$/, "")
const STRAPI_TOKEN = (process.env.STRAPI_API_TOKEN || "").trim()

// ⚠️ Должно совпадать с shippingCosts в js/checkout.js (там — только для показа)
const SHIPPING_COSTS = { standard: 0, express: 15000 }

const SIZES = ["xxs", "xs", "s", "m", "l", "xl", "onesize"]
const SLUG_PATTERN = /^[a-z0-9-]{1,120}$/
const MAX_LINES = 30
const MAX_QTY_PER_LINE = 20

// Поля покупателя: имя → максимальная длина. Обязательные — все, кроме apartment.
const CUSTOMER_FIELDS = {
  email: 200, phone: 40, firstName: 100, lastName: 100,
  street: 200, apartment: 100, city: 100, state: 100, zip: 20
}
const OPTIONAL_FIELDS = new Set(["apartment"])

async function fetchWithTimeout(url, options = {}, ms = 8000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...options, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

// ---------- разбор входных данных ----------

function parseCustomer(raw) {
  const customer = {}
  for (const [field, max] of Object.entries(CUSTOMER_FIELDS)) {
    const value = String(raw?.[field] ?? "").trim()
    if (!value && !OPTIONAL_FIELDS.has(field)) return { error: `missing_${field}` }
    if (value.length > max) return { error: `too_long_${field}` }
    customer[field] = value
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) return { error: "invalid_email" }
  return { customer }
}

// Одинаковые позиции (тот же товар и размер) складываем в одну строку
function parseItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "empty_cart" }
  if (raw.length > MAX_LINES) return { error: "too_many_items" }

  const lines = new Map()
  for (const item of raw) {
    const slug = String(item?.id ?? "").trim()
    // Размер сохраняем в том же виде, что прислала корзина: update-stock ищет
    // строку в Google Sheets по точному совпадению размера (с учётом регистра)
    const size = String(item?.size ?? "").trim()
    const quantity = Number(item?.quantity)

    if (!SLUG_PATTERN.test(slug)) return { error: "invalid_item" }
    if (!SIZES.includes(size.toLowerCase())) return { error: "invalid_size" }
    if (!Number.isInteger(quantity) || quantity < 1) return { error: "invalid_quantity" }

    const key = `${slug}|${size}`
    const line = lines.get(key) || { slug, size, quantity: 0 }
    line.quantity += quantity
    if (line.quantity > MAX_QTY_PER_LINE) return { error: "invalid_quantity" }
    lines.set(key, line)
  }
  return { lines: [...lines.values()] }
}

// ---------- Strapi ----------

// Товары читаем публично — так же, как их видит сайт (только опубликованные)
async function loadProducts(slugs) {
  const q = new URLSearchParams()
  slugs.forEach((slug, i) => q.set(`filters[slug][$in][${i}]`, slug))
  q.set("populate[images][fields][0]", "url")
  q.set("pagination[pageSize]", "100")

  const res = await fetchWithTimeout(`${STRAPI_URL}/api/products?${q}`)
  if (!res.ok) throw new Error(`Strapi products HTTP ${res.status}`)
  const data = await res.json()

  const bySlug = new Map()
  for (const p of data?.data || []) bySlug.set(p.slug, p)
  return bySlug
}

async function saveOrder(order) {
  const res = await fetchWithTimeout(`${STRAPI_URL}/api/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${STRAPI_TOKEN}`
    },
    body: JSON.stringify({ data: order })
  }, 15000)

  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new Error(`Strapi create order HTTP ${res.status}: ${text.slice(0, 300)}`)
  }
  return (await res.json())?.data
}

// ---------- handler ----------

export const handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "method_not_allowed" })
  if (!STRAPI_TOKEN) {
    console.error("❌ STRAPI_API_TOKEN no está configurado")
    return json(500, { error: "server_error" })
  }

  let body
  try {
    body = JSON.parse(event.body || "{}")
  } catch {
    return json(400, { error: "bad_request" })
  }

  // 1) Входные данные
  const { customer, error: customerError } = parseCustomer(body.customer)
  if (customerError) return json(400, { error: customerError })

  const { lines, error: itemsError } = parseItems(body.items)
  if (itemsError) return json(400, { error: itemsError })

  const shippingMethod = String(body.shippingMethod || "standard")
  if (!(shippingMethod in SHIPPING_COSTS)) return json(400, { error: "invalid_shipping" })

  try {
    // 2) Цены — только из Strapi
    const products = await loadProducts([...new Set(lines.map(l => l.slug))])

    const items = []
    for (const line of lines) {
      const product = products.get(line.slug)
      if (!product) return json(409, { error: "product_unavailable", item: line.slug })

      const isOnesize = Boolean(product.onesize)
      if (isOnesize !== (line.size.toLowerCase() === "onesize")) {
        return json(409, { error: "invalid_size", item: line.slug })
      }

      const price = getFinalPrice(product)
      if (!Number.isFinite(price) || price <= 0) {
        return json(409, { error: "product_unavailable", item: line.slug })
      }

      items.push({
        id: product.slug,
        title: product.title,
        price,
        size: line.size,
        quantity: line.quantity,
        image: product.images?.[0]?.url || ""
      })
    }

    // 3) Промокод — та же проверка, что в validate-promo / generate-hash
    let discount = 0
    let promoFields = {}
    const promoCode = String(body.promoCode || "").trim()

    if (promoCode) {
      const result = await loadValidPromo(promoCode)
      if (!result.promo) return json(409, { error: `promo_${result.error}` })

      const { promo } = result
      if (promo.minPurchase && subtotalOf(items) < promo.minPurchase) {
        return json(409, { error: "promo_min_purchase" })
      }
      if (promo.applicableIds && !items.some(i => promo.applicableIds.includes(i.id))) {
        return json(409, { error: "promo_not_applicable" })
      }

      discount = calculateDiscount(items, promo.discountPercent, promo.applicableIds)
      promoFields = { promoCode: promo.code, discountPercent: promo.discountPercent }
    }

    // 4) Итог
    const subtotal = subtotalOf(items)
    const shippingCost = SHIPPING_COSTS[shippingMethod]
    const total = subtotal - discount + shippingCost

    // 5) Сохраняем. orderStatus ставим только здесь — браузер на него не влияет.
    const saved = await saveOrder({
      ...customer,
      shippingMethod,
      orderStatus: "pending",
      items,
      subtotal,
      discount,
      shippingCost,
      total,
      ...promoFields
    })

    if (!saved?.documentId) throw new Error("Strapi no devolvió documentId")

    console.log("✅ Pedido creado:", saved.documentId, JSON.stringify({ total, lines: items.length, promo: promoFields.promoCode || null }))

    // Браузер получает итог отсюда и именно его передаёт в Bold
    return json(200, { documentId: saved.documentId, subtotal, discount, shippingCost, total })

  } catch (error) {
    console.error("❌ create-order:", error.message)
    return json(500, { error: "server_error" })
  }
}
