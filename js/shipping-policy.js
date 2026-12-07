// ============= КОНФИГУРАЦИЯ =============

// 👇 ОБНОВИ ЭТИ ЗНАЧЕНИЯ 👇
const STRAPI_URL = "https://proper-gem-a18dd78c57.strapiapp.com";  // Замени на URL Cloud
// Токен не нужен: shipping-policy читается публично (Strapi → Roles → Public → find)

// Кэширование
const CACHE_DURATION = 5 * 60 * 1000; // 5 минут

// ============= ПЕРЕМЕННЫЕ =============

let currentLanguage = localStorage.getItem('selectedLanguage') || 'es';
let pageContent = null;

// ============= ИНИЦИАЛИЗАЦИЯ =============

document.addEventListener('DOMContentLoaded', () => {
    console.log('🚀 Инициализация страницы (shipping-policy.js)');
    
    // Проверь конфигурацию
    if (!isConfigValid()) {
        showError('error');
        hidePreloader();
        return;
    }

    // Загрузи контент
    loadContent();
    
    // 🔧 УНИВЕРСАЛЬНОЕ РЕШЕНИЕ: Отслеживаем изменения localStorage
    observeLanguageChanges();
    
    // 🔧 Также слушаем события от lang.js если они есть (для совместимости)
    document.addEventListener('languageChanged', (event) => {
        console.log(`🔔 Событие languageChanged получено: ${event.detail.language}`);
        const newLang = event.detail.language;
        if (newLang !== currentLanguage) {
            currentLanguage = newLang;
            if (pageContent) {
                renderContent();
            }
        }
    });
});

// ============= ПРОВЕРКА КОНФИГУРАЦИИ =============

function isConfigValid() {
    if (!STRAPI_URL) {
        console.error('❌ STRAPI_URL не настроен');
        return false;
    }
    return true;
}

// ============= ОТСЛЕЖИВАНИЕ ИЗМЕНЕНИЙ ЯЗЫКА =============

function observeLanguageChanges() {
    console.log('👁️ Начинаю отслеживать изменения языка в localStorage');
    
    // Используем Polling каждые 100ms для проверки изменений (надежный способ)
    let lastLanguage = currentLanguage;
    
    setInterval(() => {
        const storedLanguage = localStorage.getItem('selectedLanguage');
        
        // Если язык в localStorage изменился
        if (storedLanguage && storedLanguage !== lastLanguage) {
            console.log(`🔄 Обнаружено изменение языка: ${lastLanguage} → ${storedLanguage}`);
            lastLanguage = storedLanguage;
            currentLanguage = storedLanguage;
            
            // Перерендеривай контент если он загружен
            if (pageContent) {
                console.log(`✅ Перерендеривается контент на языке: ${currentLanguage}`);
                renderContent();
            } else {
                console.warn('⚠️ Контент еще не загружен');
            }
        }
    }, 100); // Проверяем каждые 100ms (не нагружает браузер)
}

// ============= ЗАГРУЗКА КОНТЕНТА ИЗ STRAPI =============

async function loadContent() {
    try {
        const contentDiv = document.getElementById('content');
        
        // Проверь кэш
        const cacheKey = 'shipping-policy-content';
        const cachedData = localStorage.getItem(cacheKey);
        const cachedTime = localStorage.getItem(`${cacheKey}-time`);

        if (cachedData && cachedTime && (Date.now() - parseInt(cachedTime)) < CACHE_DURATION) {
            console.log('✅ Использую кэшированный контент');
            pageContent = JSON.parse(cachedData);
            renderContent();
            return;
        }

        // Пока грузится — на экране общий прелоадер сайта
        console.log('📥 Загружаю контент из Strapi...');

        // Загрузи с Strapi
        const response = await fetch(
            `${STRAPI_URL}/api/shipping-policies?populate=*`,
            {
                headers: {
                    'Content-Type': 'application/json'
                }
            }
        );

        // 403 = у роли Public не включён find для shipping-policy
        if (!response.ok) throw new Error(`Strapi HTTP ${response.status}`);

        const data = await response.json();

        console.log('📦 Ответ от Strapi:', data);

        if (data.data && data.data.length > 0) {

            // STRAPI V5

            pageContent = data.data[0];

            localStorage.setItem(cacheKey, JSON.stringify(pageContent));

            localStorage.setItem(`${cacheKey}-time`, Date.now());

            renderContent();  // Это должно быть ПОСЛЕ присвоения!
        } else {
            console.error('❌ Контент не найден');
            showError('unavailable');
        }

    } catch (error) {
        console.error('❌ Ошибка загрузки:', error.message);
        showError('error');
    } finally {
        // И при успехе (в том числе из кэша), и при ошибке — убираем прелоадер
        hidePreloader();
    }
}

function hidePreloader() {
    window.globalPreloader?.hide(150);
}

// ============= РЕНДЕРИНГ КОНТЕНТА =============

function renderContent() {
    if (!pageContent) {
        console.warn('⚠️ pageContent is null, cannot render');
        return;
    }

    const contentDiv = document.getElementById('content');

    const titleKey = `title_${currentLanguage}`;
    const contentKey = `content_${currentLanguage}`;

    console.log(`🎨 Рендеринг контента на языке: ${currentLanguage}`);
    console.log(`   Ищу ключи: ${titleKey}, ${contentKey}`);
    console.log(`   Значения найдены:`, {
        title: !!pageContent[titleKey],
        content: !!pageContent[contentKey]
    });

    // 🔧 Проверяем что поля существуют
    if (!pageContent[titleKey] || !pageContent[contentKey]) {
        console.error(`❌ Поля не найдены! Доступные ключи:`, Object.keys(pageContent));
        showError('unavailable');
        return;
    }

    let html = '';

    html += `<h1 class="h1">${escapeHtml(pageContent[titleKey])}</h1>`;

    // Обычные строки — абзацы в том же стиле, что на остальных страницах политик
    // (p.t3 прямо в .text-block). Строки «1. …», «2. …» подряд — нумерованный список.
    // Раньше весь текст заворачивался в <ol>: появлялся отступ слева и другой кегль.
    let listOpen = false;
    pageContent[contentKey]
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .forEach(line => {
            if (/^\d+\./.test(line)) {
                if (!listOpen) { html += '<ol class="t3 policy-list">'; listOpen = true; }
                html += `<li>${escapeHtml(line.replace(/^\d+\.\s*/, ''))}</li>`;
            } else {
                if (listOpen) { html += '</ol>'; listOpen = false; }
                html += `<p class="t3">${escapeHtml(line)}</p>`;
            }
        });
    if (listOpen) html += '</ol>';

    contentDiv.innerHTML = html;
}

// ============= СООБЩЕНИЯ ДЛЯ ПОКУПАТЕЛЯ =============
// Покупатель видит только короткий текст на своём языке.
// Технические подробности (что именно сломалось) — в консоли.

const MESSAGES = {
    es: {
        unavailable: 'La política de envíos no está disponible en este momento.',
        error: 'No pudimos cargar la política de envíos. Intenta de nuevo en unos minutos.'
    },
    en: {
        unavailable: 'The shipping policy isn’t available right now.',
        error: 'We couldn’t load the shipping policy. Please try again in a few minutes.'
    }
};

function t(key) {
    return (MESSAGES[currentLanguage] || MESSAGES.es)[key];
}

// kind: 'unavailable' — в Strapi нет записи / нет текста на этом языке
//       'error'       — не удалось загрузить (сеть, права, конфигурация)
function showError(kind) {
    const content = document.getElementById('content');
    if (!content) return;
    content.innerHTML = `<div class="error"><p>${t(kind)}</p></div>`;
}

// ============= УТИЛИТЫ =============

function escapeHtml(unsafe) {
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    };
    return unsafe.replace(/[&<>"']/g, m => map[m]);
}

// Глобальные функции для отладки
window.clearShippingPolicyCache = () => {
    localStorage.removeItem('shipping-policy-content');
    localStorage.removeItem('shipping-policy-content-time');
    console.log('🗑️ Кэш очищен');
    loadContent();
};

window.checkShippingPolicyConfig = () => {
    console.log('=== Конфигурация Shipping Policy ===');
    console.log('Strapi URL:', STRAPI_URL);
    console.log('Текущий язык:', currentLanguage);
    console.log('Язык в localStorage:', localStorage.getItem('selectedLanguage'));
    console.log('Контент загружен:', !!pageContent);
    if (pageContent) {
        console.log('Доступные языки в контенте:', 
            Object.keys(pageContent).filter(k => k.startsWith('title_'))
        );
    }
};