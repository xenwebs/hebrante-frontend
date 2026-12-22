// netlify/functions/resend-order-email.js
//
// Повторная отправка письма о заказе (с кодами бонусов, если они есть).
// Для случая, когда покупатель ошибся в почте или письмо не дошло.
//
// Защищено тем же паролем, что и панель /admin/envios.html
// (заголовок x-admin-password = SHIPPING_ADMIN_PASSWORD).
//
// POST { orderId: "<documentId заказа>", email?: "новый@correo.com" }
//  • если передан email — сначала исправляет почту в заказе и buyer_email
//    у бонусов этого заказа, потом отправляет письмо на неё;
//  • без email — отправляет ещё раз на почту из заказа.

import { sendOrderEmail } from "./lib/email.js"
import { strapiGet } from "./lib/promo.js"
import { strapiPut } from "./lib/gift-card.js"

const SHIPPING_ADMIN_PASSWORD = process.env.SHIPPING_ADMIN_PASSWORD || ""
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
})

export const handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "method_not_allowed" })
  if (!SHIPPING_ADMIN_PASSWORD) return json(500, { error: "SHIPPING_ADMIN_PASSWORD no configurado" })
  if ((event.headers["x-admin-password"] || "") !== SHIPPING_ADMIN_PASSWORD) {
    return json(401, { error: "No autorizado" })
  }

  let body
  try {
    body = JSON.parse(event.body || "{}")
  } catch {
    return json(400, { error: "bad_request" })
  }

  const orderId = String(body.orderId || "").trim().replace(/^ORD-/i, "")
  const email = String(body.email || "").trim()
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(orderId)) return json(400, { error: "invalid_order_id" })
  if (email && !EMAIL_RE.test(email)) return json(400, { error: "invalid_email" })

  try {
    // documentId в Strapi регистрозависим; в письме и на странице он в верхнем регистре
    let order = (await strapiGet(`/orders/${encodeURIComponent(orderId)}`))?.data
    if (!order) {
      const q = new URLSearchParams()
      q.set("filters[documentId][$eqi]", orderId)
      order = (await strapiGet(`/orders?${q}`))?.data?.[0]
    }
    if (!order) return json(404, { error: "order_not_found" })
    if (order.orderStatus !== "paid") return json(409, { error: "order_not_paid", status: order.orderStatus })

    const id = order.documentId

    if (email && email.toLowerCase() !== String(order.email || "").toLowerCase()) {
      await strapiPut(`/orders/${id}`, { email })
      const q = new URLSearchParams()
      q.set("filters[order_id][$eq]", id)
      q.set("pagination[pageSize]", "100")
      const cards = (await strapiGet(`/gift-cards?${q}`))?.data || []
      for (const card of cards) await strapiPut(`/gift-cards/${card.documentId}`, { buyer_email: email })
      console.log("✏️ Email corregido:", id, `${order.email} → ${email}`, `(${cards.length} bonos)`)
    }

    const sent = await sendOrderEmail(id, {
      siteUrl: `https://${event.headers.host || "hebrantecolombia.com"}`,
      idempotencyKey: `order-${id}-resend-${Date.now()}`
    })
    console.log("✅ Email reenviado:", id, sent.id)
    return json(200, { success: true, orderId: id, to: email || order.email, giftCards: sent.giftCards })
  } catch (error) {
    console.error("❌ resend-order-email:", error.message)
    return json(500, { error: "server_error", message: error.message })
  }
}
