// js/search.js
// Поиск по товарам в хедере.
//
// Товары берём из той же CDN-кэшированной функции, что и страница «Todo»
// (get-products?context=catalog), один раз за визит, и ищем прямо в браузере:
// без новой серверной логики и мгновенно на каждое нажатие клавиши.
//
// Как ищем:
// • без учёта регистра и ударений («sueter» найдёт «SUÉTER»);
// • слова в любом порядке: каждое слово запроса должно встретиться
//   в названии (ES или EN) или в названии коллекции;
// • распроданные товары — в конце списка;
// • бонус (gift card) тоже ищется: «gift card», «bono», «regalo», «tarjeta».

import { getLanguage, getTranslation } from "./lang.js"
import { getPriceView } from "./price.js"
import { isSoldOutForCard } from "./stock.js"

const MIN_CHARS = 2
const MAX_COLLECTION_LINKS = 6

const FALLBACK = {
  es: {
    search_open: "Buscar", search_placeholder: "Buscar", search_close: "Cerrar",
    search_collections: "Colecciones:", search_all: "Ver todo",
    search_count_one: "1 resultado", search_count_many: "{n} resultados",
    search_empty: "No encontramos «{q}».", search_error: "No pudimos cargar los productos. Intenta de nuevo.",
    search_sold_out: "Agotado", search_see_all: "Ver todos", search_from: "Desde"
  },
  en: {
    search_open: "Search", search_placeholder: "Search", search_close: "Close",
    search_collections: "Collections:", search_all: "View all",
    search_count_one: "1 result", search_count_many: "{n} results",
    search_empty: "No results for “{q}”.", search_error: "We couldn't load the products. Try again.",
    search_sold_out: "Sold out", search_see_all: "See all", search_from: "From"
  }
}

function t(key, vars = {}) {
  const lang = getLanguage() === "en" ? "en" : "es"
  const fromFile = getTranslation(key)
  let text = fromFile && fromFile !== key ? fromFile : FALLBACK[lang][key] || key
  for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, v)
  return text
}

const escapeHTML = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]))

// «Suéter  Cordoña» → «sueter cordona»
const normalize = (s) => String(s ?? "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/\s+/g, " ").trim()

function pickImageUrl(img) {
  if (!img) return ""
  const f = img.formats || {}
  return f.small?.url || f.medium?.url || f.thumbnail?.url || img.url || ""
}

// ---------- данные ----------

let productsPromise = null

// Сырой товар из Strapi → объект, по которому удобно искать.
// raw — исходный товар: страница каталога рендерит его обычной карточкой.
function toSearchable(item, order) {
  const product = {
    raw: item,
    order,
    slug: item.slug,
    titleEs: item.title || "",
    titleEn: item.title_en || item.title || "",
    price: item.price,
    discount_percent: item.discount_percent || 0,
    image: pickImageUrl(item.images?.[0]),
    stock_by_size: item.stock_by_size,
    onesize: item.onesize || false,
    collection: item.collection?.slug ? {
      slug: item.collection.slug,
      nameEs: item.collection.name || "",
      nameEn: item.collection.name_en || item.collection.name || ""
    } : null
  }
  product.soldOut = isSoldOutForCard(product)
  product.titleNorm = normalize(`${product.titleEs} ${product.titleEn}`)
  product.haystack = normalize([
    product.titleEs, product.titleEn,
    product.collection?.nameEs, product.collection?.nameEn
  ].join(" "))
  return product
}

// ---------- бонус (gift card) ----------
// Бонуса нет среди товаров Strapi — добавляем его в поиск отдельной записью.
// raw — метка, по которой страница каталога рисует карточку бонуса
// (products.js → isGiftSearchItem).
const GIFT_RAW = Object.freeze({ __giftCard: true })
export const isGiftSearchItem = (raw) => raw?.__giftCard === true

const GIFT_ENTRY = {
  raw: GIFT_RAW,
  gift: true,
  order: -1,
  slug: null,
  titleEs: "Gift card",
  titleEn: "Gift card",
  price: 150000,
  image: "/assets/image/gift-card.png",
  soldOut: false,
  collection: null,
  titleNorm: normalize("gift card bono de regalo"),
  haystack: normalize("gift card giftcard bono bonos de regalo regalos tarjeta tarjeta regalo voucher")
}

const catalogUrl = (query) => `/pages/all.html?q=${encodeURIComponent(query.trim())}`

function loadProducts() {
  if (!productsPromise) {
    productsPromise = fetch("/.netlify/functions/get-products?context=catalog")
      .then(res => {
        if (!res.ok) throw new Error(`get-products ${res.status}`)
        return res.json()
      })
      .then(json => [...(json.data || []).map(toSearchable), GIFT_ENTRY])
      .catch(err => {
        productsPromise = null // при следующем открытии попробуем ещё раз
        throw err
      })
  }
  return productsPromise
}

function search(products, query) {
  const words = normalize(query).split(" ").filter(Boolean)
  if (!words.length) return []

  return products
    .filter(p => words.every(w => p.haystack.includes(w)))
    .map(p => {
      // Чем выше — тем раньше в списке
      let score = 0
      for (const w of words) {
        if (p.titleNorm.includes(w)) score += 2
        if (new RegExp(`(^| )${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(p.titleNorm)) score += 1
      }
      return { p, score }
    })
    .sort((a, b) =>
      (a.p.soldOut - b.p.soldOut) || (b.score - a.score) || (a.p.order - b.p.order))
    .map(r => r.p)
}

// ---------- разметка ----------

function cardHTML(p) {
  const lang = getLanguage()
  if (p.gift) {
    return `
    <a class="search-card" href="/pages/gift-card.html">
      <span class="search-card__media">
        <img src="${p.image}" srcset="${p.image} 1x, /assets/image/gift-card@2x.png 2x" alt="" loading="lazy" decoding="async">
      </span>
      <span class="search-card__title">${escapeHTML(p.titleEs)}</span>
      <span class="search-card__price">${escapeHTML(t("search_from"))}&nbsp;&nbsp;$${new Intl.NumberFormat("es-CO").format(p.price)}</span>
    </a>`
  }
  const title = escapeHTML(lang === "en" ? p.titleEn : p.titleEs)
  const price = getPriceView(p)

  const priceHTML = p.soldOut
    ? `<span class="search-card__price">${escapeHTML(t("search_sold_out"))}</span>`
    : price.discounted
      ? `<span class="search-card__price search-card__price--sale">$${price.finalFormatted} <s>$${price.baseFormatted}</s></span>`
      : `<span class="search-card__price">$${price.baseFormatted}</span>`

  return `
    <a class="search-card${p.soldOut ? " search-card--sold-out" : ""}" href="/pages/product.html?slug=${encodeURIComponent(p.slug)}">
      <span class="search-card__media">
        ${p.image ? `<img src="${escapeHTML(p.image)}" alt="" loading="lazy" decoding="async">` : ""}
      </span>
      <span class="search-card__title">${title}</span>
      ${priceHTML}
    </a>`
}

function collectionLinksHTML(products) {
  const lang = getLanguage()
  const seen = new Map()
  for (const p of products) {
    if (p.collection && !seen.has(p.collection.slug)) seen.set(p.collection.slug, p.collection)
  }
  const links = [...seen.values()].slice(0, MAX_COLLECTION_LINKS).map(c =>
    `<a class="search__link" href="/pages/collection.html?slug=${encodeURIComponent(c.slug)}">${escapeHTML(lang === "en" ? c.nameEn : c.nameEs)}</a>`
  ).join("")

  return `
    <span class="search__label">${escapeHTML(t("search_collections"))}</span>
    ${links}
    <a class="search__link" href="/pages/all.html">${escapeHTML(t("search_all"))}</a>`
}

// ---------- поведение ----------

export function initSearch() {
  const button = document.querySelector(".header__search-btn")
  if (!button || document.getElementById("site-search")) return

  const root = document.createElement("div")
  root.className = "search"
  root.id = "site-search"
  root.setAttribute("role", "dialog")
  root.setAttribute("aria-modal", "true")
  root.innerHTML = `
    <div class="search__overlay"></div>
    <div class="search__panel">
      <div class="search__inner">
        <form class="search__bar" role="search" action="/pages/all.html">
          <input class="search__input" type="search" name="q" autocomplete="off"
                 autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="search">
          <button class="search__close" type="button">
            <span class="search__close-text"></span>
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          </button>
        </form>
        <div class="search__suggestions"></div>
        <p class="search__status" aria-live="polite"></p>
        <div class="search__results"></div>
      </div>
    </div>`
  document.body.appendChild(root)

  const overlay = root.querySelector(".search__overlay")
  const form = root.querySelector(".search__bar")
  const input = root.querySelector(".search__input")
  const closeBtn = root.querySelector(".search__close")
  const suggestions = root.querySelector(".search__suggestions")
  const status = root.querySelector(".search__status")
  const results = root.querySelector(".search__results")

  let products = null
  let lastResults = []
  let timer = null

  function applyTexts() {
    root.setAttribute("aria-label", t("search_open"))
    input.placeholder = t("search_placeholder")
    input.setAttribute("aria-label", t("search_placeholder"))
    closeBtn.setAttribute("aria-label", t("search_close"))
    root.querySelector(".search__close-text").textContent = t("search_close")
  }

  function render() {
    const query = input.value
    const ready = Array.isArray(products)
    const short = normalize(query).length < MIN_CHARS

    suggestions.hidden = !short
    if (short) {
      status.textContent = ""
      results.innerHTML = ""
      lastResults = []
      if (ready) suggestions.innerHTML = collectionLinksHTML(products)
      return
    }
    if (!ready) return // данные ещё грузятся — отрисуем, когда придут

    lastResults = search(products, query)
    if (!lastResults.length) {
      status.innerHTML = `${escapeHTML(t("search_empty", { q: query.trim() }))}
        <a class="search__link" href="/pages/all.html">${escapeHTML(t("search_all"))}</a>`
      results.innerHTML = ""
      return
    }
    const count = lastResults.length === 1
      ? t("search_count_one")
      : t("search_count_many", { n: lastResults.length })
    status.innerHTML = `${escapeHTML(count)}
      <a class="search__link" href="${catalogUrl(query)}">${escapeHTML(t("search_see_all"))}</a>`
    results.innerHTML = lastResults.map(cardHTML).join("")
  }

  function ensureProducts() {
    if (products) return
    loadProducts()
      .then(list => { products = list; render() })
      .catch(err => {
        console.error("❌ Поиск: не удалось загрузить товары", err)
        if (isOpen()) status.textContent = t("search_error")
      })
  }

  const isOpen = () => root.classList.contains("is-open")

  function open() {
    if (isOpen()) return
    // Если открыто мобильное меню — закрываем его, два слоя сразу не нужны
    document.querySelector(".mobile-menu")?.classList.remove("active")
    document.querySelector(".header__burger")?.classList.remove("active")
    document.body.classList.remove("menu-open")

    applyTexts()
    root.classList.add("is-open")
    document.body.classList.add("search-open")
    button.setAttribute("aria-expanded", "true")
    // focus() — синхронно в обработчике клика, иначе iOS не откроет клавиатуру
    input.focus()
    input.select()
    ensureProducts()
    render()
  }

  function close() {
    if (!isOpen()) return
    root.classList.remove("is-open")
    document.body.classList.remove("search-open")
    button.setAttribute("aria-expanded", "false")
    button.focus({ preventScroll: true })
  }

  button.setAttribute("aria-controls", "site-search")
  button.setAttribute("aria-expanded", "false")
  button.addEventListener("click", () => (isOpen() ? close() : open()))
  // Подгружаем товары заранее, пока человек только тянется к лупе
  button.addEventListener("pointerenter", ensureProducts, { once: true })
  button.addEventListener("focus", ensureProducts, { once: true })

  overlay.addEventListener("click", close)
  closeBtn.addEventListener("click", close)

  input.addEventListener("input", () => {
    clearTimeout(timer)
    timer = setTimeout(render, 80)
  })

  // Enter — страница каталога со всеми результатами (/pages/all.html?q=…)
  form.addEventListener("submit", (e) => {
    e.preventDefault()
    if (!normalize(input.value)) return
    window.location.href = catalogUrl(input.value)
  })

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) {
      e.preventDefault()
      close()
      return
    }
    // «/» открывает поиск, если человек не печатает в каком-то поле
    const typing = e.target.closest?.("input, textarea, select, [contenteditable='true']")
    if (e.key === "/" && !typing && !isOpen() && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      open()
    }
    // Tab не уходит из открытой панели на страницу под ней
    if (e.key === "Tab" && isOpen()) {
      const focusable = [...root.querySelectorAll("input, button, a[href]")]
        .filter(el => !el.closest("[hidden]"))
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
  })

  // Смена языка: обновляем подписи и перерисовываем результаты
  document.addEventListener("languageChanged", () => {
    applyTexts()
    if (isOpen()) render()
  })

  // Возврат назад из карточки товара (bfcache): панель должна быть закрыта
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      root.classList.remove("is-open")
      document.body.classList.remove("search-open")
      button.setAttribute("aria-expanded", "false")
    }
  })
}


// ============================================
// ПОИСК НА СТРАНИЦЕ КАТАЛОГА (/pages/all.html?q=…)
// ============================================
//
// Вместо заголовка «TODO» показываем большое поле поиска с запросом,
// а сетку товаров рендерит products.js обычными карточками (renderGrid).
// Правка текста в поле фильтрует сетку на месте и обновляет ?q= в адресе.

let catalogState = null

export function mountCatalogSearch({ items, initialQuery, renderGrid }) {
  const section = document.querySelector(".container__catalog")
  const title = section?.querySelector("h1")
  if (!section) return

  const list = [...items.map(toSearchable), GIFT_ENTRY]

  // Повторный вызов (смена языка, двойной вызов renderAllProducts) —
  // только обновляем данные и перерисовываем с тем, что уже в поле
  if (catalogState) {
    catalogState.list = list
    catalogState.renderGrid = renderGrid
    catalogState.applyTexts()
    catalogState.update()
    return
  }

  const box = document.createElement("div")
  box.className = "catalog-search"
  box.innerHTML = `
    <form class="catalog-search__bar" role="search" action="/pages/all.html">
      <input class="catalog-search__input" type="search" name="q" autocomplete="off"
             autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="search">
    </form>
    <p class="catalog-search__status" aria-live="polite"></p>`
  if (title) {
    title.hidden = true
    title.after(box)
  } else {
    section.prepend(box)
  }

  const input = box.querySelector(".catalog-search__input")
  const status = box.querySelector(".catalog-search__status")
  input.value = initialQuery
  let timer = null

  const state = catalogState = {
    list,
    renderGrid,
    applyTexts() {
      input.placeholder = t("search_placeholder")
      input.setAttribute("aria-label", t("search_placeholder"))
    },
    update() {
      const query = input.value
      const q = query.trim()

      // Адрес всегда отражает запрос: им можно поделиться, «назад» работает
      const url = q ? catalogUrl(q) : "/pages/all.html"
      if (location.pathname + location.search !== url) history.replaceState(null, "", url)
      document.title = q ? `HEBRANTE. ${t("search_open")}: ${q}` : "HEBRANTE. All"

      if (!normalize(q)) {
        status.innerHTML = ""
        state.renderGrid(state.list.map(p => p.raw))
        return
      }

      const found = search(state.list, q)
      state.renderGrid(found.map(p => p.raw))

      status.innerHTML = found.length
        ? escapeHTML(found.length === 1 ? t("search_count_one") : t("search_count_many", { n: found.length }))
        : `${escapeHTML(t("search_empty", { q }))}
           <a class="search__link" href="/pages/all.html">${escapeHTML(t("search_all"))}</a>`
    }
  }

  input.addEventListener("input", () => {
    clearTimeout(timer)
    timer = setTimeout(state.update, 150)
  })

  box.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault()
    clearTimeout(timer)
    state.update()
    input.blur() // на телефоне прячем клавиатуру, чтобы были видны результаты
  })

  state.applyTexts()
  state.update()
}
