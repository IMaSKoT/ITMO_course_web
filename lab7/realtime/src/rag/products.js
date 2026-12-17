import {promisify} from "node:util";
import Az from "az";

// Словари OpenCorpora из npm-пакета загружаются один раз при старте сервиса.
await promisify(Az.Morph.init)();

const GENERIC = new Set([
    "цена", "стоимость", "рубль", "сумма", "деньги", "продажа", "покупка", "товар", "вещь",
    "объявление", "чат", "сообщение", "продавец", "дата", "год", "состояние", "класс", "влагозащита",
    "размер", "модель", "марка", "устройство", "наличие", "штука", "самовывоз", "торг", "гб",
    "привет", "вариант", "список", "пример", "предложение", "подборка", "результат", "информация",
    "диапазон", "среднее", "разброс", "минимум", "максимум", "количество", "барахолка",
]);

const ALIASES = new Map([["холодос", "холодильник"]]);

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
                    noun = ALIASES.get(lemma) ?? lemma;
                }
            }
        }
    }
    return noun || model.length ? {noun, model} : null;
}

export function requestedProducts(question) {
    return question.split(/[,;?]|\s+(?:и|или)\s+/iu).map(product).filter(Boolean);
}

// Готовим формы названий один раз на запрос. «Стол» не должен совпадать со «столиком».
export function productSearch(question) {
    const keywords = new Set();
    const products = requestedProducts(question).map(({noun, model}) => {
        const forms = new Set();
        const names = noun ? [noun] : [];
        for (const [alias, name] of ALIASES) {
            if (noun === name) names.push(alias);
        }
        for (const name of names) {
            keywords.add(name);
            forms.add(name);
            const parse = Az.Morph(name).find(item => item.tag.POST === "NOUN");
            for (const NMbr of ["sing", "plur"]) {
                for (const CAse of ["nomn", "gent", "datv", "accs", "ablt", "loct"]) {
                    const form = parse?.inflect({NMbr, CAse});
                    if (form) forms.add(form.word);
                }
            }
        }
        for (const word of model) keywords.add(word);
        return {forms, model};
    });
    function matchIndex(text) {
        const words = new Map();
        for (const match of text.toLowerCase().matchAll(/[\p{L}\d]+/gu)) {
            if (!words.has(match[0])) words.set(match[0], match.index);
        }
        for (const {forms, model} of products) {
            if (!model.every(word => words.has(word))) continue;
            if (!forms.size) return words.get(model[0]);
            for (const [word, index] of words) {
                if (forms.has(word)) return index;
            }
        }
        return -1;
    }
    return {keywords: [...keywords].join(" "), matchIndex};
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
