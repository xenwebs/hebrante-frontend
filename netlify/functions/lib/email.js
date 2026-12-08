// netlify/functions/lib/email.js
//
// Письмо покупателю после оплаты — через Resend (https://resend.com).
// Вызывается из lib/fulfill.js (afterPayment) напрямую, без отдельного
// публичного эндпоинта: снаружи письмо отправить нельзя.
//
// Переменные окружения в Netlify:
//   RESEND_API_KEY      — ключ Resend (обязательно)
//   EMAIL_FROM          — от кого; по умолчанию "HEBRANTE <pedidos@hebrantecolombia.com>"
//   EMAIL_REPLY_TO      — куда уходит «Ответить»; по умолчанию hebrantecolombia@gmail.com
//                         (на домене нет почтового ящика, ответ туда бы пропал)
//   ORDER_NOTIFY_EMAIL  — необязательно: скрытая копия каждого письма магазину
//
// Письмо отправляется только для оплаченного заказа. Повтор с тем же заказом
// в течение суток Resend не отправит второй раз (Idempotency-Key).

import { strapiGet } from "./promo.js"

const RESEND_URL = "https://api.resend.com/emails"
const FROM = process.env.EMAIL_FROM || "HEBRANTE <pedidos@hebrantecolombia.com>"
const REPLY_TO = process.env.EMAIL_REPLY_TO || "hebrantecolombia@gmail.com"
const NOTIFY = (process.env.ORDER_NOTIFY_EMAIL || "").trim()
const WHATSAPP = "573502245614"

// ---------- данные ----------

async function loadOrder(documentId) {
  const data = await strapiGet(`/orders/${encodeURIComponent(documentId)}`)
  return data?.data || null
}

// Коды бонусов, выпущенных этим заказом (их создаёт bold-webhook до оплаты)
async function loadIssuedGiftCards(documentId) {
  const q = new URLSearchParams()
  q.set("filters[order_id][$eq]", documentId)
  q.set("sort", "id:asc")
  q.set("pagination[pageSize]", "100")
  const data = await strapiGet(`/gift-cards?${q}`)
  return data?.data || []
}

// Фото в заказе — оригинал из Strapi (до нескольких МБ). Для письма берём
// уменьшенную версию small_… (500px), если она есть; иначе оригинал.
async function emailImage(url) {
  if (!url) return ""
  const m = /^(https:\/\/[^/]+\.media\.strapiapp\.com\/)([^/]+)$/.exec(url)
  if (!m) return url
  const small = `${m[1]}small_${m[2]}`
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 3000)
    const res = await fetch(small, { method: "HEAD", signal: ctrl.signal })
    clearTimeout(timer)
    return res.ok ? small : url
  } catch {
    return url
  }
}

// ---------- форматирование ----------

const esc = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;")

const money = (n) => `$${new Intl.NumberFormat("es-CO").format(Math.round(Number(n) || 0))}`

// "2027-12-08" → "8 de diciembre de 2027"
function longDate(iso) {
  const [y, mo, d] = String(iso || "").split("-").map(Number)
  if (!y || !mo || !d) return ""
  const months = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
    "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
  return `${d} de ${months[mo - 1]} de ${y}`
}

const isGiftLine = (item) => item?.type === "gift_card"

function sizeLabel(item) {
  if (isGiftLine(item)) return "Bono de regalo · se envía por correo"
  const size = String(item.size || "").toLowerCase()
  if (!size || size === "onesize") return "Talla única"
  return `Talla: ${size.toUpperCase()}`
}

// ---------- HTML ----------
// Логотип — тёмный с тонкой белой обводкой: Gmail в тёмной теме перекрашивает
// фон письма, но не картинки, и без обводки тёмный логотип пропадал бы.
// На белом фоне обводку не видно.
//
// Табличная вёрстка и инлайновые стили — так письмо одинаково выглядит
// в Gmail, Outlook и Apple Mail. Mohave подгружается там, где клиент умеет
// веб-шрифты (Apple Mail, iOS); остальные показывают Arial.

const C = { black: "#21271B", grey: "#6B6F66", line: "#E2E2E2", bg: "#F2F2F2", white: "#FFFFFF", green: "#3F7D3A" }
const FONT = "'Mohave', 'Arial Narrow', Arial, Helvetica, sans-serif"

const row = (label, value, { strong = false, color = C.black } = {}) => `
  <tr>
    <td style="padding:6px 0;font-family:${FONT};font-size:15px;line-height:20px;color:${C.grey};text-transform:uppercase;letter-spacing:0.5px;${strong ? `color:${C.black};font-size:18px;` : ""}">${label}</td>
    <td align="right" valign="top" style="padding:6px 0 6px 12px;font-family:${FONT};font-size:15px;line-height:20px;color:${color};white-space:nowrap;${strong ? "font-size:18px;" : ""}">${value}</td>
  </tr>`

function itemsHtml(items, images) {
  return items.map((item, i) => `
    <tr>
      <td width="88" valign="top" style="padding:12px 0;">
        ${images[i] ? `<img src="${esc(images[i])}" width="72" alt="" style="display:block;width:72px;height:auto;border:0;background:${C.bg};">` : ""}
      </td>
      <td valign="top" style="padding:12px 0;font-family:${FONT};font-size:15px;line-height:20px;color:${C.black};">
        <div style="text-transform:uppercase;">${esc(item.title)}</div>
        <div style="color:${C.grey};">${esc(sizeLabel(item))}</div>
        <div style="color:${C.grey};">Cantidad: ${Number(item.quantity) || 1}</div>
      </td>
      <td valign="top" align="right" style="padding:12px 0;font-family:${FONT};font-size:15px;line-height:20px;color:${C.black};white-space:nowrap;">
        ${money((Number(item.price) || 0) * (Number(item.quantity) || 1))}
      </td>
    </tr>
    <tr><td colspan="3" style="border-bottom:1px solid ${C.line};font-size:0;line-height:0;">&nbsp;</td></tr>`).join("")
}

function giftCardsHtml(cards, siteUrl) {
  if (!cards.length) return ""
  const many = cards.length > 1
  return `
    <tr><td style="padding:32px 0 8px;font-family:${FONT};font-size:20px;line-height:26px;color:${C.black};text-transform:uppercase;">
      ${many ? "Tus bonos de regalo" : "Tu bono de regalo"}
    </td></tr>
    <tr><td style="padding:0 0 16px;font-family:${FONT};font-size:15px;line-height:21px;color:${C.grey};">
      Para usar${many ? " un bono" : "lo"}, ingresa el código en el checkout de
      <a href="${esc(siteUrl)}" style="color:${C.black};">hebrantecolombia.com</a>.
      Puedes regalar${many ? "los" : "lo"}: reenvía este correo o comparte el código.
      Se puede usar en varias compras hasta agotar el saldo.
    </td></tr>
    ${cards.map(card => `
    <tr><td style="padding:0 0 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.black};border-radius:12px;">
        <tr><td align="center" style="padding:20px 16px 4px;font-family:${FONT};font-size:14px;line-height:18px;color:${C.grey};text-transform:uppercase;letter-spacing:1px;">Gift card · ${money(card.initial_amount)}</td></tr>
        <tr><td align="center" style="padding:4px 16px;font-family:'Courier New', Courier, monospace;font-size:26px;line-height:34px;font-weight:bold;letter-spacing:2px;color:${C.black};">${esc(card.code)}</td></tr>
        <tr><td align="center" style="padding:4px 16px 20px;font-family:${FONT};font-size:14px;line-height:18px;color:${C.grey};">Válido hasta el ${esc(longDate(card.valid_until))}</td></tr>
      </table>
    </td></tr>`).join("")}`
}

export function renderOrderEmail({ order, cards, images, siteUrl }) {
  const items = Array.isArray(order.items) ? order.items : []
  const giftOnly = items.length > 0 && items.every(isGiftLine)
  const ref = String(order.documentId).toUpperCase()
  const name = esc(order.firstName || "")

  const subtotal = Number(order.subtotal) || items.reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.quantity) || 1), 0)
  const discount = Number(order.discount) || 0
  const shipping = Number(order.shippingCost) || 0
  const giftPaid = Number(order.giftCardAmount) || 0
  const paid = Number(order.total) || 0

  const totals = [
    row("Subtotal", money(subtotal)),
    discount ? row(`Descuento${order.promoCode ? ` <span style="white-space:nowrap;">(${esc(order.promoCode)})</span>` : ""}`, `−${money(discount)}`, { color: C.green }) : "",
    giftOnly ? "" : row("Envío", shipping ? money(shipping) : "Gratis"),
    giftPaid ? row(`Bono de regalo${order.giftCardCode ? ` <span style="white-space:nowrap;">(${esc(order.giftCardCode)})</span>` : ""}`, `−${money(giftPaid)}`, { color: C.green }) : "",
    row("Total pagado", money(paid), { strong: true })
  ].join("")

  const address = giftOnly ? "" : [
    `${esc(order.firstName)} ${esc(order.lastName)}`,
    [order.street, order.apartment].filter(Boolean).map(esc).join(", "),
    [order.city, order.state, order.zip].filter(Boolean).map(esc).join(", "),
    "Colombia"
  ].filter(Boolean).join("<br>")

  const intro = giftOnly
    ? "Recibimos tu pago. Abajo está el código de tu bono de regalo."
    : "Recibimos tu pago y ya estamos preparando tu pedido. El procesamiento toma de 24 a 48 horas hábiles; cuando lo despachemos te enviaremos el número de guía."

  const preheader = giftOnly ? "Aquí está el código de tu bono de regalo HEBRANTE." : `Pedido #${ref} confirmado.`

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>HEBRANTE</title>
<link href="https://fonts.googleapis.com/css2?family=Mohave:wght@300;400&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg};">
  <tr><td align="center" style="padding:32px 12px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${C.white};border-radius:16px;">
      <tr><td style="padding:40px 32px 32px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">

          <tr><td align="center" style="padding:0 0 32px;">
            <a href="${esc(siteUrl)}"><img src="${esc(siteUrl)}/assets/image/email/logo.png" width="124" alt="HEBRANTE" style="display:block;width:124px;height:auto;border:0;"></a>
          </td></tr>

          <tr><td style="font-family:${FONT};font-size:28px;line-height:34px;color:${C.black};text-transform:uppercase;padding:0 0 12px;">
            ¡Gracias por tu compra${name ? `, ${name}` : ""}!
          </td></tr>
          <tr><td style="font-family:${FONT};font-size:16px;line-height:22px;color:${C.black};padding:0 0 8px;">${intro}</td></tr>
          <tr><td style="font-family:${FONT};font-size:14px;line-height:20px;color:${C.grey};padding:0 0 8px;">Pedido #${esc(ref)}</td></tr>

          ${giftCardsHtml(cards, siteUrl)}

          <tr><td style="padding:24px 0 0;font-family:${FONT};font-size:20px;line-height:26px;color:${C.black};text-transform:uppercase;">Resumen del pedido</td></tr>
          <tr><td>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${itemsHtml(items, images)}</table>
          </td></tr>
          <tr><td style="padding:12px 0 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${totals}</table>
          </td></tr>

          ${address ? `
          <tr><td style="padding:32px 0 8px;font-family:${FONT};font-size:20px;line-height:26px;color:${C.black};text-transform:uppercase;">Dirección de envío</td></tr>
          <tr><td style="font-family:${FONT};font-size:15px;line-height:22px;color:${C.black};">${address}</td></tr>` : ""}

          <tr><td style="padding:40px 0 0;font-family:${FONT};font-size:14px;line-height:20px;color:${C.grey};">
            ¿Tienes preguntas? Responde a este correo o escríbenos por
            <a href="https://wa.me/${WHATSAPP}" style="color:${C.black};">WhatsApp</a>.
          </td></tr>
          <tr><td style="padding:16px 0 0;font-family:${FONT};font-size:14px;line-height:20px;color:${C.grey};">
            <a href="${esc(siteUrl)}" style="color:${C.black};">hebrantecolombia.com</a> ·
            <a href="https://www.instagram.com/hebrantecolombia" style="color:${C.black};">Instagram</a>
          </td></tr>

        </table>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`
}

// Текстовая версия — для клиентов без HTML и для спам-фильтров
function renderText({ order, cards }) {
  const items = Array.isArray(order.items) ? order.items : []
  const lines = [
    `¡Gracias por tu compra${order.firstName ? `, ${order.firstName}` : ""}!`,
    `Pedido #${String(order.documentId).toUpperCase()}`,
    ""
  ]
  if (cards.length) {
    lines.push(cards.length > 1 ? "Tus bonos de regalo:" : "Tu bono de regalo:")
    for (const c of cards) lines.push(`  ${c.code} — ${money(c.initial_amount)} — válido hasta el ${longDate(c.valid_until)}`)
    lines.push("Ingresa el código en el checkout de hebrantecolombia.com.", "")
  }
  for (const i of items) lines.push(`${i.title} · ${sizeLabel(i)} · x${Number(i.quantity) || 1} · ${money((Number(i.price) || 0) * (Number(i.quantity) || 1))}`)
  lines.push("", `Total pagado: ${money(order.total)}`, "", "¿Tienes preguntas? Responde a este correo.")
  return lines.join("\n")
}

// ---------- отправка ----------

export async function sendOrderEmail(documentId, { siteUrl }) {
  const key = (process.env.RESEND_API_KEY || "").trim()
  if (!key) throw new Error("RESEND_API_KEY no está configurado")

  const order = await loadOrder(documentId)
  if (!order) throw new Error(`Pedido ${documentId} no encontrado`)
  if (order.orderStatus !== "paid") throw new Error(`Pedido ${documentId} no está pagado (${order.orderStatus})`)
  if (!order.email) throw new Error(`Pedido ${documentId} sin email`)

  const items = Array.isArray(order.items) ? order.items : []
  const hasGift = items.some(isGiftLine)
  const giftOnly = items.length > 0 && items.every(isGiftLine)

  const [cards, images] = await Promise.all([
    hasGift ? loadIssuedGiftCards(documentId) : Promise.resolve([]),
    Promise.all(items.map(i => {
      const src = String(i.image || "")
      return src.startsWith("/") ? Promise.resolve(siteUrl + src) : emailImage(src)
    }))
  ])

  const ref = String(documentId).toUpperCase()
  const payload = {
    from: FROM,
    to: [order.email],
    reply_to: REPLY_TO,
    subject: giftOnly ? "Tu bono de regalo HEBRANTE" : `Confirmación de pedido #${ref}`,
    html: renderOrderEmail({ order, cards, images, siteUrl }),
    text: renderText({ order, cards })
  }
  if (NOTIFY) payload.bcc = [NOTIFY]

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 10000)
  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `order-${documentId}`
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`Resend ${res.status}: ${body?.message || body?.name || "error"}`)
    return { id: body.id, giftCards: cards.length }
  } finally {
    clearTimeout(timer)
  }
}
