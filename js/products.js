import { productCard } from "../components/product-card.js"
import { getLanguage } from "./lang.js"
import { mountCatalogSearch, isGiftSearchItem } from "./search.js"
import { isSoldOutForCard } from "./stock.js"

const API_URL = "https://proper-gem-a18dd78c57.strapiapp.com"

// 🔧 Выбираем подходящий размер из Strapi formats
// Порядок: medium (~750px) → large (~1000px) → small → оригинал
// Фоллбэк нужен потому, что Strapi создаёт формат только если
// оригинал шире соответствующего брейкпоинта.
function pickImage(img) {
  if (!img) return null
  const f = img.formats || {}
  return f.medium || f.large || f.small || img
}

function pickImageUrl(img) {
  return pickImage(img)?.url || ""
}

// Пропорция картинки («ширина / высота») из данных Strapi. Карточка резервирует
// под фото место ещё до его загрузки — иначе, пока фото грузится, его высота
// нулевая: названия и цены слипаются в столбик, а потом страница прыгает
function pickImageRatio(img) {
  const picked = pickImage(img)
  const w = picked?.width || img?.width
  const h = picked?.height || img?.height
  return w && h ? `${w} / ${h}` : ""
}

// Сначала товары в наличии, потом распроданные. Внутри каждой группы порядок
// не меняется (ручная сортировка catalog_order / banner_order сохраняется)
function availableFirst(products) {
  const available = []
  const soldOut = []
  for (const p of products) (isSoldOutForCard(p) ? soldOut : available).push(p)
  return [...available, ...soldOut]
}

// 🔧 Общая функция маппинга товаров (каталог, básicos, страница коллекции).
// Распроданные товары всегда идут в конце
export function mapProducts(items, lang) {
  return availableFirst(items.map(item => {
    const imageUrl  = pickImageUrl(item.images?.[0])
    const imageUrl2 = pickImageUrl(item.images?.[1])   // ✅ вторая картинка для hover

    return {
      title: lang === 'en' ? (item.title_en || item.title) : item.title,
      price: item.price,
      formattedPrice: new Intl.NumberFormat("es-CO").format(item.price),
      slug: item.slug,
      image: imageUrl,
      image2: imageUrl2,
      imageRatio: pickImageRatio(item.images?.[0]),
      collectionSlug: item.collection?.slug,
      collectionTitle: item.collection?.name,
      discount_percent: item.discount_percent || 0,     // ✅ скидка
      // ✅ остатки — нужны карточке, чтобы показать бейдж «Agotado».
      // ВАЖНО: оба поля должна отдавать Netlify-функция get-products,
      // иначе бейдж просто не появится (см. js/stock.js → hasStockData).
      stock_by_size: item.stock_by_size,
      onesize: item.onesize || false
    }
  }))
}

// Карточка бонуса — первая в «Todo»: та же разметка, что у товара (product-card),
// только ведёт на /pages/gift-card.html и вместо цены — «Desde 150.000»
function giftCardCatalogCard(lang) {
  const from = lang === "en" ? "From" : "Desde"
  return `
    <a href="/pages/gift-card.html" class="product-card product-card--gift">
      <div class="product-card__media">
        <img
          src="/assets/image/gift-card.png"
          srcset="/assets/image/gift-card.png 1x, /assets/image/gift-card@2x.png 2x"
          class="product-card__image product-card__image--main"
          alt="Gift card"
          loading="eager"
          decoding="async"
          style="aspect-ratio: 1800 / 1984">
      </div>
      <div class="product-card__text">
        <p class="product-card__title">Gift card</p>
        <p class="product-card__price">${from}&nbsp;&nbsp;$150.000</p>
      </div>
    </a>
  `
}

// ✅ Функция для страницы "Все продукты"
export async function renderAllProducts(){
  try {
    const lang = getLanguage()
    const res = await fetch(`/.netlify/functions/get-products?context=catalog`)
    const data = await res.json()

    // Один грид на всю страницу — CSS сам разложит карточки по строкам
    const grid = document.querySelector("[data-all-products]")
    if (!grid) {
      console.warn("⚠️ Грид [data-all-products] не найден")
      return
    }

    // ✅ Результаты поиска: /pages/all.html?q=jersey
    // Та же страница и та же сетка, только вместо заголовка — поле поиска
    const params = new URLSearchParams(window.location.search)
    if (params.has("q")) {
      mountCatalogSearch({
        items: data.data,
        initialQuery: params.get("q") || "",
        renderGrid: (items) => {
          // Бонус приходит из поиска отдельной меткой — рисуем его своей карточкой, первым
          const hasGift = items.some(isGiftSearchItem)
          const list = mapProducts(items.filter(i => !isGiftSearchItem(i)), getLanguage())
          const cards = list.map((p, i) => productCard(p, i))
          if (hasGift) cards.unshift(giftCardCatalogCard(getLanguage()))
          grid.innerHTML = cards.join("")
        }
      })
      return
    }

    const products = mapProducts(data.data, lang)

    // index попадает в productCard вторым аргументом —
    // первые карточки рендерятся с loading="eager"
    // Бонус (gift card) — первой карточкой в «Todo» (по просьбе клиентки)
    const cards = products.map((p, i) => productCard(p, i))
    cards.unshift(giftCardCatalogCard(lang))
    grid.innerHTML = cards.join("")

    console.log(`✅ Все продукты рендерены: ${products.length}`)

  } catch (error) {
    console.error("Ошибка загрузки:", error)
  }
}

// ✅ Функция для рендера продуктов коллекции "Basics"
export async function renderBasicsProducts(){
  try {
    const lang = getLanguage()
    const res = await fetch(`/.netlify/functions/get-products?collection=basics`)
    const data = await res.json()

    const products = mapProducts(data.data, lang)

    // Тоже один грид
    const grid = document.querySelector("[data-basics-products]")
    if (!grid) {
      console.warn("⚠️ Грид [data-basics-products] не найден")
      return
    }

    grid.innerHTML = products.map((p, i) => productCard(p, i)).join("")

    console.log(`✅ Продукты Basics рендерены: ${products.length}`)

  } catch (error) {
    console.error("Ошибка загрузки:", error)
  }
}