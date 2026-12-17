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
const SALE_QUESTION = /(?<!\p{L})(?:продавал\p{L}*|прода[её]тся|продают|выставлял\p{L}*)(?!\p{L})/iu;
const BUY_QUESTION = /(?<!\p{L})(?:покупал\p{L}*|купить|купили|арендовал\p{L}*|арендовать)(?!\p{L})/iu;
const SALE_OFFER = /(?<!\p{L})(?:продам|продаю|продан[оаы]?|прода[её]тся)(?!\p{L})/iu;
const BUY_REQUEST = /(?<!\p{L})(?:куплю|купить|ищу|заберу|арендую|арендовать)(?!\p{L})/iu;

function priceValues(text) {
    return [...text.matchAll(PRICE)].map(([, value]) => Number(value
        .replace(/[ \u00a0\u202f]/g, "")
        .replace(/[.,](?=\d{3}(?:[.,]|$))/g, "")
        .replace(",", ".")));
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

export function hasEvidence(text, citations) {
    const dates = statedDates(text);
    const assertedPrices = priceValues(text);
    const relevant = dates.size ? citations.filter(source => dates.has(source.date.slice(0, 10))) : citations;
    if (relevant.length === 0 || (dates.size > 1 && assertedPrices.length)
        || [...dates].some(date => !relevant.some(source => source.date.startsWith(date)))) {
        return false;
    }
    const prices = relevant.flatMap(({quote}) => priceValues(quote));
    const sizes = relevant.flatMap(({quote}) => bikeSizes(quote));
    return assertedPrices.every(price => prices.includes(price))
        && bikeSizes(text).every(size => sizes.includes(size));
}

export function hasPrice(text) {
    return priceValues(text).length > 0;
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
    const prices = new Set();
    let listedPrice = null;
    for (const excerpt of candidates.get(id).excerpts) {
        for (const match of excerpt.matchAll(PRICE)) {
            const amount = match[0];
            prices.add(priceValues(amount)[0]);
            const label = excerpt.slice(0, match.index).match(PRICE_LABEL);
            if (label) {
                listedPrice = {amount, source: {id, author, date, quote: label[0] + amount}};
            }
        }
    }
    return prices.size === 1 ? listedPrice : null;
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
