// netlify/functions/bold-webhook.js
import crypto from "node:crypto"
import { issueGiftCardsForOrder } from "./lib/gift-card.js"
import { afterPayment, shippingStatusFor } from "./lib/fulfill.js"

const STRAPI_URL = process.env.STRAPI_URL
const STRAPI_API_TOKEN = process.env.STRAPI_API_TOKEN
// ⚠️ Es la LLAVE SECRETA (privada) de la integración "Botón de pagos", ambiente PRODUCCIÓN.
//    NO es la llave de identidad (esa es la pública / API key).
const BOLD_SECRET_KEY = (process.env.BOLD_SECRET_KEY || "").trim()

// fetch con timeout: evita que una llamada lenta a Strapi cuelgue toda la función
// (antes se quedaba esperando hasta el límite de 30s y perdía el pedido).
async function fetchWithTimeout(url, options = {}, ms = 8000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...options, signal: ctrl.signal })
  } finally {
    clearTimeout(t)
  }
}

export const handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" }
  }

  if (!BOLD_SECRET_KEY) {
    console.error("❌ BOLD_SECRET_KEY no está configurada en el entorno")
    return { statusCode: 500, body: "Configuration error" }
  }

  // 1) BYTES crudos del cuerpo
  const rawBytes = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64")
    : Buffer.from(event.body || "", "utf8")

  // 2) Firma con las dos variantes posibles (la documentada es base64)
  const base64Body = rawBytes.toString("base64")
  const sigFromBase64 = crypto.createHmac("sha256", BOLD_SECRET_KEY).update(base64Body).digest("hex")
  const sigFromRaw    = crypto.createHmac("sha256", BOLD_SECRET_KEY).update(rawBytes).digest("hex")

  const signature = event.headers["x-bold-signature"] || ""

  const matches = (a) => {
    const ab = Buffer.from(a, "utf8")
    const sb = Buffer.from(signature, "utf8")
    return ab.length === sb.length && crypto.timingSafeEqual(ab, sb)
  }
  const isValid = matches(sigFromBase64) || matches(sigFromRaw)

  if (!isValid) {
    console.warn("⚠️ Firma inválida. Verifica que BOLD_SECRET_KEY sea la LLAVE SECRETA de 'Botón de pagos' (producción).", JSON.stringify({
      hasSignatureHeader: Boolean(signature),
      bodyBytes: rawBytes.length,
      isBase64Encoded: Boolean(event.isBase64Encoded)
    }))
    return { statusCode: 401, body: "Invalid signature" }
  }

  // 3) Parsear (ya validado)
  let payload
  try {
    payload = JSON.parse(rawBytes.toString("utf8"))
  } catch {
    return { statusCode: 400, body: "Invalid JSON" }
  }

  const data = payload.data || {}

  // Resumen de cada evento (Netlify antepone el request id a cada línea)
  console.log("📩 Evento Bold:", payload.type, JSON.stringify({
    event_id: payload.id,
    subject: payload.subject,
    time: payload.time,
    payment_id: data.payment_id,
    reference: data.metadata?.reference ?? null,
    amount: data.amount,
    payment_method: data.payment_method,
    dataKeys: Object.keys(data)
  }))

  if (payload.type !== "SALE_APPROVED") {
    // Para rechazos/otros eventos guardamos el payload completo (motivo del rechazo, etc.)
    console.log("ℹ️ Evento ignorado, payload:", JSON.stringify(payload).slice(0, 4000))
    return { statusCode: 200, body: "ignored" }
  }

  const reference = String(data.metadata?.reference || "")
  const orderRef = reference.replace("ORD-", "")

  if (!orderRef && data.integration === "POS") {
    // Venta en la tienda física (datáfono Bold): no es un pedido de la web.
    // Su stock lo sigue descontando la clienta a mano en la hoja.
    console.log("ℹ️ Venta en tienda física (POS), se ignora:", data.payment_id)
    return { statusCode: 200, body: "pos sale ignored" }
  }

  if (!orderRef) {
    // Payload completo: aquí se ve dónde (o si) vino la referencia, y quién pagó
    console.error("❌ Sin referencia de pedido (ORD-xxx) en el webhook. Payload:", JSON.stringify(payload).slice(0, 4000))
    return { statusCode: 200, body: "no reference" }
  }

  try {
    // 4) Leer el pedido (idempotencia + items para el stock)
    let order
    try {
      const getRes = await fetchWithTimeout(`${STRAPI_URL}/api/orders/${orderRef}`, {
        headers: { "Authorization": `Bearer ${STRAPI_API_TOKEN}` }
      })
      order = (await getRes.json())?.data || {}
      console.log("ℹ️ Pedido leído de Strapi:", orderRef, JSON.stringify({
        httpStatus: getRes.status,
        found: Boolean(order.id || order.documentId),
        orderStatus: order.orderStatus,
        items: Array.isArray(order.items) ? order.items.length : 0
      }))
    } catch (e) {
      // Strapi lento o caído (p.ej. en pleno redeploy): devolvemos 503 para que
      // Bold REINTENTE el webhook más tarde, en vez de perder el pedido.
      console.error("❌ No se pudo leer el pedido de Strapi (¿caído/redeploy?):", e.message)
      return { statusCode: 503, body: "strapi unavailable, please retry" }
    }

    if (order.orderStatus === "paid") {
      console.log("ℹ️ Pedido ya estaba pagado, no se repite")
      return { statusCode: 200, body: "already processed" }
    }

    // 4.5) Bonos comprados en este pedido: se crean ANTES de marcarlo pagado.
    //      Si falla, devolvemos 503 y Bold reintenta; la emisión es idempotente
    //      (si ya existen bonos de este pedido, no se crean otros).
    try {
      const cards = await issueGiftCardsForOrder({ ...order, documentId: order.documentId || orderRef })
      if (cards.length) console.log("🎁 Bonos emitidos:", orderRef, cards.length)
    } catch (e) {
      console.error("❌ No se pudieron emitir los bonos de", orderRef, e.message)
      return { statusCode: 503, body: "gift card issue failed, please retry" }
    }

    // 5) Marcar como pagado + datos reales del pago
    let putRes
    try {
      putRes = await fetchWithTimeout(`${STRAPI_URL}/api/orders/${orderRef}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${STRAPI_API_TOKEN}`
        },
        body: JSON.stringify({
          data: {
            orderStatus: "paid",
            // shippingStatus (enum en Strapi): awaiting_shipment / label_created / not_required.
            // Pedido solo de bonos → not_required: no hay nada que enviar
            shippingStatus: shippingStatusFor(order.items),
            paymentId: String(data.payment_id || ""),
            paymentMethod: String(data.payment_method || "Bold"),
            payerEmail: data.payer_email ? String(data.payer_email).trim() : null,
            paidAt: data.created_at || new Date().toISOString(),
            paymentDetails: data
          }
        })
      })
    } catch (e) {
      // No se pudo marcar como pagado: 503 para que Bold reintente.
      console.error("❌ Timeout/Error marcando como pagado:", e.message)
      return { statusCode: 503, body: "strapi unavailable, please retry" }
    }

    if (!putRes.ok) {
      console.error("❌ Error actualizando Strapi:", putRes.status, await putRes.text())
      // Antes devolvía 200 (Bold no reintentaba y el pedido quedaba 'pending' para siempre).
      // Ahora 503 para que Bold reintente cuando Strapi esté disponible.
      return { statusCode: 503, body: "strapi update failed, please retry" }
    }
    console.log("✅ Pedido", orderRef, "pagado. payment_id:", data.payment_id)

    // 6–8) Stock, correo (con los códigos de bonos). La guía de Envia se crea
    //      a mano desde /admin/envios.html, ya no aquí.
    await afterPayment({ ...order, documentId: order.documentId || orderRef }, { host: event.headers.host })

    return { statusCode: 200, body: "ok" }

  } catch (e) {
    console.error("❌ Excepción en webhook:", e)
    return { statusCode: 200, body: "error logged" }
  }
}