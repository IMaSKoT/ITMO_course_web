import {promisify} from "node:util";
import Az from "az";

// Словари OpenCorpora из npm-пакета загружаются один раз при старте сервиса.
await promisify(Az.Morph.init)();

const GENERIC = new Set([
    "цена", "стоимость", "рубль", "сумма", "деньги", "продажа", "покупка", "товар", "вещь",
    "объявление", "чат", "сообщение", "продавец", "дата", "год", "состояние", "класс", "влагозащита",
    "размер", "модель", "марка", "устройство", "наличие", "штука", "самовывоз", "торг", "гб",
]);

// Для «подставки для телефона» главным существительным будет «подставка».
function product(phrase) {
    let noun;
    const model = [];
    const words = phrase.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
    for (const [index, word] of words.entries()) {
        // «Xiaomi для раздачи интернета» описывает назначение уже названного устройства.
        if (word === "для" && model.length) {
            break;
        }
        if (/[a-z]/.test(word) || (/^\d+$/.test(word) && /[a-z]$/.test(words[index - 1] ?? ""))) {
            model.push(word);
        } else if (!noun && /^[а-яё]{2,48}$/.test(word)) {
            const [parse] = Az.Morph(word);
            if (parse?.tag.POST === "NOUN") {
                const lemma = parse.normalize()?.word ?? word;
                if (!GENERIC.has(lemma)) {
                    noun = lemma;
                }
            }
        }
    }
    return noun || model.length ? {noun, model} : null;
}

export function requestedProducts(question) {
    return question.split(/[,;?]|\s+(?:и|или)\s+/iu).map(product).filter(Boolean);
}

// Учитываем только текст после предыдущей суммы. У отдельной строки «Цена: ...»
// название может находиться в предыдущем предложении этого же объявления.
export function productBeforePrice(prefix) {
    for (const phrase of prefix.split(/[;,\n.!?]+/).reverse()) {
        if (/^\s*(?:рама|кол[её]са)\s*[:—–-]?\s*\d/iu.test(phrase)) {
            continue;
        }
        const item = product(phrase);
        if (item) {
            return item;
        }
    }
    return null;
}

export function matchesProduct(expected, actual) {
    if (!expected) {
        return true;
    }
    return Boolean(actual && (!expected.noun || expected.noun === actual.noun)
        && expected.model.every(word => actual.model.includes(word)));
}
