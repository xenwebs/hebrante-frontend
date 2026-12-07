// netlify/functions/lib/google.js
import crypto from "node:crypto"

const SA_EMAIL =
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || process.env.GOOGLE_CLIENT_EMAIL
const SA_PRIVATE_KEY = (
  process.env.GOOGLE_PRIVATE_KEY ||
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ||
  ""
).replace(/\\n/g, "\n")

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
}

export async function getAccessToken() {
  if (!SA_EMAIL || !SA_PRIVATE_KEY) {
    throw new Error("Faltan credenciales de la cuenta de servicio")
  }

  const now = Math.floor(Date.now() / 1000)
  const header = { alg: "RS256", typ: "JWT" }
  const claims = {
    iss: SA_EMAIL,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }

  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`
  const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(SA_PRIVATE_KEY)
  const jwt = `${unsigned}.${base64url(signature)}`

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  })

  const data = await res.json()
  if (!res.ok || !data.access_token) {
    throw new Error(`No se pudo obtener access_token: ${res.status} ${JSON.stringify(data)}`)
  }
  return data.access_token
}