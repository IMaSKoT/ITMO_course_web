import assert from "node:assert/strict";
import test from "node:test";
import {answerQuestion, verifyAnswer} from "../src/rag/answer.js";
import {COLLECTION_ALIAS} from "../src/rag/config.js";
import {hasPrice, selectSources} from "../src/rag/evidence.js";
import {productSearch} from "../src/rag/products.js";

const QUESTION = "Какие холодильники продавали и за сколько?";

function source(id, text, date = "2026-12-01") {
    return {id, date, author: "Анна", excerpts: [text]};
}

function select(question, sources) {
    return selectSources(question, new Map(sources.map(item => [item.id, item])), productSearch(question));
}

test("предложения с разговорными ценами и без валюты идут в контекст раньше запросов покупателей", () => {
    const sources = [
        source(1, "Продам холодильник"),
        source(2, "Холодильник, пользовались год\n9000"),
        source(3, "холодос за 3к, возможен торг"),
        source(4, "Продам холодильник за 4500"),
        source(5, "Холодильник в хорошем состоянии. Цена 5500 руб"),
        source(6, "Куплю холодильник за 8000 ₽"),
        source(7, "У кого есть холодильник за 3000?"),
        source(8, "Продам морозилку за 2000 ₽"),
        source(9, "Продам   холодильник"),
    ];
    for (const question of [QUESTION, "Покажи список холодильников с ценами", "Холодос", "Где купить холодильник?"]) {
        const candidates = select(question, sources);
        assert.deepEqual([...candidates.keys()].slice(0, 5).sort(), [1, 2, 3, 4, 5]);
        assert.equal(candidates.has(9), false);
    }
    assert.equal(select("Кто хотел купить холодильник?", sources).has(6), true);
    assert.equal(hasPrice("Холодильник, пользовались год\n9000"), false);
    assert.equal(hasPrice("Монитор 4K"), false);
    assert.equal(hasPrice("Пробег 50 тыс. км"), false);
});

test("тысячи в краткой записи подтверждают сумму только своего товара", () => {
    const quote = "холодос за 3к";
    const candidates = new Map([[1, source(1, quote)]]);
    function check(text) {
        return verifyAnswer({facts: [{text, citations: [{id: 1, quote}]}], missing: []}, candidates, QUESTION);
    }
    assert.equal(check("Холодильник за 3000 ₽").sources.length, 1);
    assert.equal(check("Холодильник за 3 ₽").sources.length, 0);
    assert.equal(check("Стол за 3000 ₽").sources.length, 0);
});

test("приоритет источников учитывает модель, дату и целые слова", () => {
    const candidates = select("Какие холодильники Indesit продавали 01.12.2026?", [
        source(1, "Продам холодильник Indesit", "2026-12-02"),
        source(2, "Продам холодильник Samsung"),
        source(3, "Продам холодильник Indesit"),
        source(4, "Продам холодильник IndesitPlus"),
    ]);
    assert.deepEqual([...candidates.keys()], [3, 2, 4, 1]);
});

test("из 35 предложений в ответ попадает только факт модели, без дописок при пустом ответе или ошибке", async t => {
    const points = Array.from({length: 60}, (_, index) => {
        const id = index + 1;
        const text = (id <= 25 ? "Куплю" : "Продам") + " холодильник за " + (1000 + id) + " ₽";
        return {payload: {sources: [{id, date: "2026-12-01", author: "Анна", text}]}};
    });
    let response;
    let query;
    let sent;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const body = options.body && JSON.parse(options.body);
        switch (new URL(url).pathname) {
            case "/aliases":
                return Response.json({result: {aliases: [{alias_name: COLLECTION_ALIAS, collection_name: "offers"}]}});
            case "/api/embed":
                return Response.json({embeddings: [[1, 0]]});
            case "/collections/offers":
                return Response.json({result: {payload_schema: {"sources[].text": {}}}});
            case "/collections/offers/points/query":
                query = body;
                return Response.json({result: {points: points.slice(0, body.limit)}});
            case "/collections/offers/points/scroll":
                return Response.json({result: {points}});
            case "/api/chat":
                sent = JSON.parse(body.messages[1].content).sources;
                return Response.json(response);
            default:
                assert.fail(url);
        }
    });
    const facts = [{text: "Холодильник за 1026 ₽", citations: [{id: 26, quote: "холодильник за 1026 ₽"}]}];
    response = {message: {content: JSON.stringify({facts, missing: []})}};
    const answer = await answerQuestion(QUESTION);
    assert.equal(query.limit, 100);
    assert.ok(query.prefetch.some(item => item.query.text === "холодильник холодос"));
    assert.equal(sent.length, 16);
    assert.equal(sent[0].id, 26);
    assert.deepEqual(Object.keys(answer).sort(), ["answer", "missing", "questionTokens", "sources"]);
    assert.equal(answer.answer, facts[0].text);
    assert.deepEqual(answer.sources.map(item => item.id), [26]);
    assert.equal(answer.sources[0].quote, "«холодильник за 1026 ₽»\n\nСообщение целиком\nПродам холодильник за 1026 ₽");
    assert.deepEqual(answer.missing, []);

    const entire = points[25].payload.sources[0].text;
    const wholeFact = {text: facts[0].text, citations: [{id: 26, quote: entire}]};
    response = {message: {content: JSON.stringify({facts: [wholeFact], missing: []})}};
    const whole = await answerQuestion(QUESTION);
    assert.equal(whole.sources[0].quote, entire);

    response = {message: {content: '{"facts":[],"missing":[]}'}};
    const empty = await answerQuestion(QUESTION);
    assert.equal(empty.answer, "В найденных сообщениях нет подтверждения для ответа.");
    assert.deepEqual(empty.sources, []);

    response = {done_reason: "length"};
    await assert.rejects(answerQuestion(QUESTION), {status: 502, message: /лимит токенов/});
    response = {message: {content: "invalid"}};
    await assert.rejects(answerQuestion(QUESTION), {status: 502, message: /разобрать ответ/});
});
