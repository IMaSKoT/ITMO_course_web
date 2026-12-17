import {matchesProduct, productBeforePrice, requestedProducts} from "./products.js";

const PRICE = /(?<![\p{L}\p{N}.,])(\d+(?:[ \u00a0\u202f.,]\d{3})*(?:[.,]\d{1,2})?)\s*(?:₽|руб(?:л(?:ей|я|ь))?\.?|р\.?)(?!\p{L})/giu;
const BIKE_SIZE = /(?<!\p{L})(рам(?:а|у|ы|е|ой)|кол[её]с(?:а|о|ам|ами|ах)?)(?!\p{L})[^\d\n.;,]{0,45}(\d{1,3}(?:[.,]\d{1,2})?)\s*(дюйм(?:а|ов)?|["″]|см|мм)(?!\p{L})/giu;
const NUMERIC_DATE = /(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/g;
const MONTHS = [
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря",
];
const WRITTEN_DATE = new RegExp(`(?<!\\d)(\\d{1,2})\\s+(${MONTHS.join("|")})\\s+(\\d{4})(?!\\d)`, "giu");
const PRICE_QUESTION = /(?<!\p{L})(?:цен(?:а|ы|у|е|ой)|стоимост[ьи]|сто(?:ит|ят|ил[аио]?)|поч[её]м|за\s+сколько|сколько\s+денег)(?!\p{L})/iu;
const PRICE_LABEL = /(?<!\p{L})(?:цена|стоимость)\s*[:—–-]?\s*$/iu;
const PRICE_CUE = /(?<!\p{L})(?:цена|стоимость|сто(?:ит|ят|ил[аио]?))\s*[:—–-]?\s*(?=\d)/giu;
const SALE_QUESTION = /(?<!\p{L})(?:продавал\p{L}*|прода[её]тся|продают|выставлял\p{L}*)(?!\p{L})/iu;
const BUY_QUESTION = /(?<!\p{L})(?:покупал\p{L}*|купить|купили|арендовал\p{L}*|арендовать)(?!\p{L})/iu;
const SALE_OFFER = /(?<!\p{L})(?:продам|продаю|продан[оаы]?|прода[её]тся)(?!\p{L})/iu;
const BUY_REQUEST = /(?<!\p{L})(?:куплю|купить|ищу|заберу|арендую|арендовать)(?!\p{L})/iu;

function priceValue(value) {
    return Number(value
        .replace(/[ \u00a0\u202f]/g, "")
        .replace(/[.,](?=\d{3}(?:[.,]|$))/g, "")
        .replace(",", "."));
}

function pricePairs(text) {
    let start = 0;
    const pairs = [];
    for (const match of text.matchAll(PRICE)) {
        const prefix = text.slice(start, match.index);
        const end = match.index + match[0].length;
        start = end;
        let item = productBeforePrice(prefix);
        if (!item) {
            // Обратный порядок в формулировке «700 рублей за стул».
            const after = text.slice(start).match(/^\s+за\s+([^,;.!?\n]+)/iu);
            if (after) {
                item = productBeforePrice(after[1]);
                start += after[0].length;
            }
        }
        pairs.push({value: priceValue(match[1]), item, index: match.index, end});
    }
    return pairs;
}

function sourcePrices(excerpts) {
    const pairs = excerpts.flatMap(excerpt => pricePairs(excerpt).map(pair => ({...pair, excerpt})));
    if (pairs.length === 1 && !pairs[0].item) {
        // Если цена вынесена в отдельный чанк, ищем название только у того же Telegram ID.
        const titles = excerpts.filter(text => text !== pairs[0].excerpt)
            .map(productBeforePrice).filter(Boolean);
        if (titles.length === 1) {
            pairs[0].item = titles[0];
        }
    }
    return pairs;
}

function citedPrices({id, quote}, candidates) {
    const excerpts = candidates.get(id).excerpts;
    // У короткой цитаты «700 рублей» товар виден только в исходном тексте.
    return sourcePrices(excerpts).filter(({excerpt, index, end}) => {
        const start = excerpt.lastIndexOf(quote, index);
        // Точка после «руб.» может быть пунктуацией, опущенной в цитате.
        const amountEnd = excerpt[end - 1] === "." ? end - 1 : end;
        return start >= 0 && start + quote.length >= amountEnd;
    });
}

function requestedPrice(item, requested) {
    return !requested.length || requested.some(expected => matchesProduct(expected, item));
}

function bikeSizes(text) {
    return [...text.matchAll(BIKE_SIZE)].map(([, item, value, unit]) => {
        const attribute = item.toLowerCase().startsWith("рам") ? "рама" : "колёса";
        const measure = /^(см|мм)$/iu.test(unit) ? unit.toLowerCase() : "дюйм";
        return [attribute, Number(value.replace(",", ".")), measure].join(" ");
    });
}

function isoDate(day, month, year) {
    return [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
}

function statedDates(text) {
    const dates = new Set();
    for (const [, day, month, year] of text.matchAll(NUMERIC_DATE)) {
        dates.add(isoDate(day, month, year));
    }
    for (const [, day, month, year] of text.matchAll(WRITTEN_DATE)) {
        dates.add(isoDate(day, String(MONTHS.indexOf(month.toLowerCase()) + 1), year));
    }
    return dates;
}

export function hasEvidence(text, citations, question, candidates) {
    const dates = statedDates(text);
    const assertedPrices = pricePairs(text);
    // У «стол стоит 700» нет единицы валюты. Такую сумму нельзя пропускать как обычный текст.
    for (const cue of text.matchAll(PRICE_CUE)) {
        if (!assertedPrices.some(price => price.index === cue.index + cue[0].length)) {
            return false;
        }
    }
    const relevant = dates.size ? citations.filter(source => dates.has(source.date.slice(0, 10))) : citations;
    if (relevant.length === 0 || (dates.size > 1 && assertedPrices.length)
        || [...dates].some(date => !relevant.some(source => source.date.startsWith(date)))) {
        return false;
    }
    if (assertedPrices.length) {
        const requested = requestedProducts(question);
        const prices = relevant.flatMap(citation => citedPrices(citation, candidates));
        if (!assertedPrices.every(claim => prices.some(({value, item}) =>
            value === claim.value && matchesProduct(claim.item, item) && requestedPrice(item, requested)))) {
            return false;
        }
    }
    const sizes = relevant.flatMap(({quote}) => bikeSizes(quote));
    return bikeSizes(text).every(size => sizes.includes(size));
}

export function hasPrice(text) {
    return !text.matchAll(PRICE).next().done;
}

export function asksPrice(text) {
    return PRICE_QUESTION.test(text);
}

export function sourcesForQuestion(question, candidates) {
    if (!SALE_QUESTION.test(question) || BUY_QUESTION.test(question)) {
        return candidates;
    }
    return new Map([...candidates].filter(([, source]) => source.excerpts.some(text =>
        SALE_OFFER.test(text) || (!BUY_REQUEST.test(text) && hasPrice(text)),
    )));
}

export function completePrice(question, facts, citations, candidates) {
    if (!asksPrice(question) || facts.some(hasPrice)) {
        return null;
    }
    const ids = new Set(citations.map(citation => citation.id));
    if (ids.size !== 1) {
        return null;
    }
    const {id, author, date} = citations[0];
    const prices = sourcePrices(candidates.get(id).excerpts);
    if (new Set(prices.map(price => price.value)).size !== 1) {
        return null;
    }
    const requested = requestedProducts(question);
    for (const {excerpt, index, end, item} of prices) {
        const label = excerpt.slice(0, index).match(PRICE_LABEL);
        if (label && requestedPrice(item, requested)) {
            const amount = excerpt.slice(index, end);
            return {amount, source: {id, author, date, quote: label[0] + amount}};
        }
    }
    return null;
}

export function findQuote(excerpts, quote) {
    const pattern = quote.split(/\s+/gu)
        .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s+");
    const start = /^[\p{L}\p{N}]/u.test(quote) ? "(?<![\\p{L}\\p{N}])" : "";
    const end = /[\p{L}\p{N}]$/u.test(quote) ? "(?![\\p{L}\\p{N}])" : "";
    const thousands = /^\d{3}(?!\d)/u.test(quote) ? "(?<!\\d[ \\u00a0\\u202f.,])" : "";
    const match = new RegExp(start + thousands + pattern + end, "iu");
    for (const excerpt of excerpts) {
        const actual = excerpt.match(match)?.[0];
        if (actual && actual.length <= 280) {
            return actual;
        }
    }
    return null;
}
