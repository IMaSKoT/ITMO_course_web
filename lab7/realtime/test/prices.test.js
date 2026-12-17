import assert from "node:assert/strict";
import test from "node:test";
import {verifyAnswer} from "../src/rag/answer.js";

const LISTING = "Стол 3000 рублей, стул 700 рублей";
const QUESTION = "Сколько стоил стол?";

function check(text, quote, question = QUESTION, excerpts = [LISTING]) {
    const sources = new Map([[1, {id: 1, date: "2026-12-01", author: "Анна", excerpts}]]);
    return verifyAnswer({
        facts: [{text, citations: [{id: 1, quote}]}], missing: [],
    }, sources, question);
}

test("цена стула не подтверждает цену стола даже при дословной цитате и верном ID", () => {
    for (const quote of ["стул 700 рублей", "700 рублей", LISTING]) {
        const result = check("Стол стоил 700 рублей.", quote);
        assert.match(result.answer, /нет подтверждения/);
        assert.deepEqual(result.sources, []);
    }
    assert.match(check("Цена стола — 700 ₽.", LISTING, "").answer, /нет подтверждения/);
});

test("проверяем товар из вопроса даже при ответе только суммой или про другой товар", () => {
    for (const text of ["700 рублей.", "Цена 700 ₽.", "Стул стоит 700 рублей."]) {
        assert.match(check(text, "стул 700 рублей").answer, /нет подтверждения/);
    }
    assert.equal(check("Цена 3 000 ₽.", "3000 рублей").answer, "Цена 3 000 ₽.");
});

test("словарь связывает падежи и множественное число, включая стулья и стул", () => {
    const text = "Стоимость стульев — 700 ₽.";
    assert.equal(check(text, "стул 700 рублей", "Почём стулья?").answer, text);
    const fact = "За стол просили 3 000 руб.";
    assert.equal(check(fact, LISTING, "Объявление со столом, какая цена?").answer, fact);
});

test("две цены в одном факте нельзя менять местами", () => {
    const question = "Сколько стоили стол и стул?";
    const listing = "Стол — 3 000 ₽;\nСтул — 700 руб.";
    const pair = "Стол 3000 рублей, стул 700 рублей.";
    assert.equal(check(pair, listing, question, [listing]).answer, pair);
    assert.match(check("Стол 700 ₽, стул 3000 ₽.", listing, question, [listing]).answer, /нет подтверждения/);
});

test("отдельная строка с ценой относится к товару своего объявления", () => {
    const quote = "Цена 12 000 рублей";
    const excerpts = ["Продам горный велосипед Stern.", quote];
    const fact = "Велосипед Stern стоит 12000 руб.";
    assert.equal(check(fact, quote, "Сколько стоил велосипед Stern?", excerpts).answer, fact);
    assert.match(check("Стол стоит 12000 руб.", quote, QUESTION, excerpts).answer, /нет подтверждения/);
});

test("сервер не дописывает к факту о столе цену соседнего стула", () => {
    const text = "Стол в хорошем состоянии.";
    const result = check(text, "Стол в хорошем состоянии", QUESTION, [
        "Стол в хорошем состоянии. Стул. Цена: 700 ₽",
    ]);
    assert.equal(result.answer, text);
    assert.equal(result.sources.length, 1);
});

test("одна марка не подтверждает цену другой модели", () => {
    const listing = "Redmi A3x — 4 499 ₽, Redmi 14C — 4 999 ₽";
    const question = "Укажи цену Redmi A3x.";
    const fact = "Redmi A3x стоит 4499 рублей.";
    assert.equal(check(fact, listing, question, [listing]).answer, fact);
    assert.match(check("Redmi A3x стоит 4999 рублей.", listing, question, [listing]).answer, /нет подтверждения/);
    const phones = "iPhone 14 — 40 000 ₽, iPhone 15 — 50 000 ₽";
    assert.match(check("Цена 40000 ₽.", phones, "Сколько стоит iPhone 15?", [phones]).answer, /нет подтверждения/);
});

test("одной суммы без названия во всех выдержках недостаточно для вопроса о столе", () => {
    const quote = "Цена 700 рублей";
    assert.match(check("Стол стоит 700 рублей.", quote, QUESTION, [quote]).answer, /нет подтверждения/);
});

test("пропуск валюты после слова «стоит» не позволяет обойти проверку", () => {
    assert.match(check("Стол стоит 700.", "стул 700 рублей").answer, /нет подтверждения/);
    assert.match(check("Стол стоит 700, стул стоит 700 ₽.", LISTING, "Почём стол и стул?").answer, /нет подтверждения/);
});

test("при обратном порядке слов сумма относится к товару после «за»", () => {
    const listing = "700 рублей за стул, 3000 рублей за стол";
    const fact = "За стол просили 3000 рублей.";
    assert.equal(check(fact, "3000 рублей", QUESTION, [listing]).answer, fact);
    assert.match(check("700 рублей за стол.", "стул 700 рублей", "Почём стол и стул?").answer, /нет подтверждения/);
});

test("описание назначения и размеры в контрольных примерах не подменяют товар", () => {
    const cases = [
        ["Почём устройство Xiaomi для раздачи интернета?", "Роутер Xiaomi Mi Router 4A.", "1 000 рублей"],
        ["Сколько стоил велосипед Stern?", "Велосипед Stern, рама 18 дюймов, колёса 26 дюймов.", "12 000 рублей"],
        ["За сколько выставляли подставку для телефона Hoco?", "Новая подставка для телефона Hoco.", "999 рублей"],
    ];
    for (const [question, title, amount] of cases) {
        const quote = "Цена " + amount;
        assert.equal(check(amount, quote, question, [title + "\n" + quote]).answer, amount);
    }
});
