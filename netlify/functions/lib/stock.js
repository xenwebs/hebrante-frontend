// netlify/functions/lib/stock.js
// Descuenta el stock en Google Sheets (pestaña INVENTARIO) después de un pago.
//
// Estructura de la hoja:
//   A     = nombre del producto (el mismo título que en Strapi; así lo busca también el Apps Script)
//   K–O   = XS, S, M, L, XL — cantidades que la clienta edita a mano
//   S–W   = fórmulas (E + K, F + L, ...) que el Apps Script sube a Strapi. NUNCA se escriben.
//
// Los productos onesize guardan su cantidad en la columna XS (K).
import { getAccessToken } from "./google.js"

const SPREADSHEET_ID = process.env.GOOGLE_SHEETS_ID
const TAB = process.env.GOOGLE_SHEETS_TAB || "INVENTARIO"

const FIRST_ROW = 7   // igual que el Apps Script
const LAST_ROW = 450
const COL_NAME = 0    // A
const SIZE_COLUMN = { xs: "K", s: "L", m: "M", l: "N", xl: "O", onesize: "K" }
const COL_INDEX = { K: 10, L: 11, M: 12, N: 13, O: 14 }

// "  Camisa  Lino " y "camisa lino" se consideran el mismo nombre
const normalize = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toUpperCase()

/**
 * items: líneas del pedido [{ title, size, quantity }]
 * Devuelve { updated, changes, warnings }. Lanza error si Google Sheets falla.
 */
export async function decrementStock({ items }) {
  if (!SPREADSHEET_ID) throw new Error("Falta GOOGLE_SHEETS_ID")

  // Agrupar líneas iguales (mismo producto + talla)
  const totals = new Map()
  for (const it of items || []) {
    const name = normalize(it.title)
    const size = String(it.size ?? "").trim().toLowerCase()
    const qty = Number(it.quantity) || 0
    if (!name || qty <= 0) continue
    const key = `${name}|${size}`
    totals.set(key, { name, size, qty: (totals.get(key)?.qty || 0) + qty })
  }
  if (totals.size === 0) return { updated: 0, changes: [], warnings: [] }

  const token = await getAccessToken()
  const auth = { Authorization: `Bearer ${token}` }
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values`

  // Leer A..O desde la fila 7
  const range = encodeURIComponent(`${TAB}!A${FIRST_ROW}:O${LAST_ROW}`)
  const readRes = await fetch(`${base}/${range}`, { headers: auth })
  if (!readRes.ok) throw new Error(`Sheets lectura: ${readRes.status} ${await readRes.text()}`)
  const rows = (await readRes.json()).values || []

  const data = []
  const changes = []
  const warnings = []

  for (const { name, size, qty } of totals.values()) {
    const col = SIZE_COLUMN[size]
    if (!col) {
      warnings.push(`talla_sin_columna:${name}:${size}`)
      continue
    }

    const matches = []
    rows.forEach((r, i) => { if (normalize(r[COL_NAME]) === name) matches.push(i) })
    if (matches.length === 0) {
      warnings.push(`producto_no_en_hoja:${name}`)
      continue
    }
    if (matches.length > 1) {
      // Nombre repetido: no adivinamos cuál descontar
      warnings.push(`nombre_repetido:${name}:filas_${matches.map(i => i + FIRST_ROW).join("_")}`)
      continue
    }

    const i = matches[0]
    const sheetRow = i + FIRST_ROW
    const current = Number(rows[i][COL_INDEX[col]]) || 0
    const next = Math.max(0, current - qty)
    if (current < qty) warnings.push(`stock_insuficiente:${name}:${size}:tenia_${current}:vendido_${qty}`)

    data.push({ range: `${TAB}!${col}${sheetRow}`, values: [[next]] })
    changes.push(`${col}${sheetRow} ${name} ${size}: ${current} -> ${next}`)
  }

  if (data.length === 0) return { updated: 0, changes, warnings }

  const writeRes = await fetch(`${base}:batchUpdate`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ valueInputOption: "RAW", data })
  })
  if (!writeRes.ok) throw new Error(`Sheets escritura: ${writeRes.status} ${await writeRes.text()}`)

  return { updated: data.length, changes, warnings }
}
