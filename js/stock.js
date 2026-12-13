// 🔧 Единый источник правды о наличии товара.
//
// Раньше функция isProductSoldOut() жила внутри js/product.js и была доступна
// только странице товара. Теперь она вынесена сюда, чтобы карточка каталога
// (components/product-card.js) считала «распродано» ровно по тем же правилам.
// Если логика остатков когда-нибудь поменяется — правим только этот файл.

const SIZES = ['xs', 's', 'm', 'l', 'xl']

// Остаток товара без размера (onesize).
// В таблице INVENTARIO клиентка пишет его в колонку XS — туда же его списывает
// сервер после продажи (netlify/functions/lib/stock.js). Исторически сайт читал
// поле xxs, поэтому берём большее из xxs и xs: работает при любом раскладе
// Apps Script, который переносит таблицу в Strapi.
const ONESIZE_KEYS = ['xxs', 'xs']
export function onesizeStock(stockBySize) {
  const stock = stockBySize || {}
  return Math.max(...ONESIZE_KEYS.map(key => Number(stock[key]) || 0))
}

// ✅ Есть ли у объекта товара данные об остатках вообще?
//
// Это защита от ложного «Agotado». Каталог получает товары через
// Netlify-функцию get-products, и если она не отдаёт stock_by_size,
// строгая проверка увидела бы «все размеры = 0» и повесила бейджик
// «Agotado» на ВЕСЬ каталог. Поэтому: нет данных → считаем, что не знаем.
export function hasStockData(product) {
  const stock = product?.stock_by_size
  if (!stock || typeof stock !== 'object') return false

  const keys = product?.onesize ? ONESIZE_KEYS : SIZES
  return keys.some(key => stock[key] !== undefined && stock[key] !== null)
}

// ✅ Строгая проверка: товар полностью распродан?
// onesize → onesizeStock (xxs или xs), многоразмерный → все размеры должны быть <= 0.
// Поведение то же, что было в product.js: нет данных → распродан.
// Использовать там, где данные гарантированно есть (страница товара, populate=*).
export function isProductSoldOut(product) {
  if (product?.onesize) {
    return onesizeStock(product.stock_by_size) <= 0
  }
  return SIZES.every(size => Number(product?.stock_by_size?.[size] || 0) <= 0)
}

// ✅ Безопасная проверка для карточек каталога.
// Если остатков в объекте нет — бейдж не показываем (лучше не показать
// «Agotado» на доступном товаре, чем показать его на всём каталоге).
export function isSoldOutForCard(product) {
  if (!hasStockData(product)) return false
  return isProductSoldOut(product)
}