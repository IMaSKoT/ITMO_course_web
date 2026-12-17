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

function mockSearch(t, respond) {
    const points = Array.from({length: 60}, (_, index) => {
        const id = index + 1;
        const text = (id <= 25 ? "Куплю" : "Продам") + " холодильник за " + (1000 + id) + " ₽";
        return {payload: {sources: [{id, date: "2026-12-01", author: "Анна", text}]}};
    });
    const calls = {batches: []};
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
                calls.query = body;
                return Response.json({result: {points: points.slice(0, body.limit)}});
            case "/collections/offers/points/scroll":
                return Response.json({result: {points}});
            case "/api/chat":
                const sent = JSON.parse(body.messages[1].content).sources;
                calls.batches.push(sent.map(source => source.id));
                return Response.json(respond(sent, body.format));
            default:
                assert.fail(url);
        }
    });
    return calls;
}

function decisions(t, decide) {
    return mockSearch(t, (sent, format) => {
        const keys = sent.map(({id}) => "id_" + id);
        assert.deepEqual(format.required, keys);
        assert.deepEqual(Object.keys(format.properties), keys);
        assert.equal(format.additionalProperties, false);
        assert.ok(keys.length <= 8);
        const items = Object.fromEntries(sent.map(({id}) => ["id_" + id, decide(id)]));
        return {message: {content: JSON.stringify(items)}};
    });
}

function offer(id) {
    return {text: "Холодильник за " + (1000 + id) + " ₽", quote: "холодильник за " + (1000 + id) + " ₽"};
}

test("по названию товара выводим все восемь проверенных объявлений и останавливаем поиск", async t => {
    const calls = decisions(t, offer);
    const answer = await answerQuestion("холодильник");
    const ids = [26, 27, 28, 29, 30, 31, 32, 33];
    assert.deepEqual(calls.batches, [ids]);
    assert.deepEqual(answer.sources.map(source => source.id), ids);
    assert.deepEqual(answer.answer.split("\n"), ids.map(id => offer(id).text));
});

test("после трёх подходящих объявлений добираем ещё пять только из ответов LLM", async t => {
    const calls = decisions(t, id => {
        if (id === 29) return offer(26);
        if (id === 30) return {...offer(id), text: "Холодильник за 9000 ₽"};
        return id < 29 || id >= 34 ? offer(id) : null;
    });
    const answer = await answerQuestion(QUESTION);
    const ids = [26, 27, 28, 34, 35, 36, 37, 38];
    assert.deepEqual(calls.batches.flat(), Array.from({length: 16}, (_, i) => i + 26));
    assert.deepEqual(answer.sources.map(source => source.id), ids);
    assert.deepEqual(answer.answer.split("\n"), ids.map(id => offer(id).text));
});

test("если подходящих меньше восьми, показываем все и не подставляем остальные", async t => {
    const ids = [27, 34, 41];
    decisions(t, id => ids.includes(id) ? offer(id) : null);
    const answer = await answerQuestion("Покажи все холодильники");
    assert.deepEqual(answer.sources.map(source => source.id), ids);
    assert.deepEqual(answer.answer.split("\n"), ids.map(id => offer(id).text));
});

test("пропущенное решение по ID отличается от явного отказа модели", async t => {
    mockSearch(t, () => ({message: {content: "{}"}}));
    await assert.rejects(answerQuestion("холодильник"), {status: 502, message: /по каждому/});
});

test("когда модель отклонила все сообщения, сервер не подставляет объявления", async t => {
    decisions(t, () => null);
    const result = await answerQuestion("Холодильник");
    assert.deepEqual(result.sources, []);
    assert.match(result.answer, /нет подтверждения/);
});

test("из 35 предложений в ответ попадает только запрошенный один пример, без дописок при ошибке", async t => {
    const question = "Покажи один холодильник";
    let response;
    const calls = mockSearch(t, () => response);
    const facts = [{text: "Холодильник за 1026 ₽", citations: [{id: 26, quote: "холодильник за 1026 ₽"}]}];
    response = {message: {content: JSON.stringify({facts, missing: []})}};
    const answer = await answerQuestion(question);
    assert.equal(calls.query.limit, 100);
    assert.ok(calls.query.prefetch.some(item => item.query.text === "холодильник холодос"));
    assert.equal(calls.batches[0].length, 16);
    assert.equal(calls.batches[0][0], 26);
    assert.deepEqual(Object.keys(answer).sort(), ["answer", "missing", "questionTokens", "sources"]);
    assert.equal(answer.answer, facts[0].text);
    assert.deepEqual(answer.sources.map(item => item.id), [26]);
    assert.equal(answer.sources[0].quote, "«холодильник за 1026 ₽»\n\nСообщение целиком\nПродам холодильник за 1026 ₽");
    assert.deepEqual(answer.missing, []);

    const entire = "Продам холодильник за 1026 ₽";
    const wholeFact = {text: facts[0].text, citations: [{id: 26, quote: entire}]};
    response = {message: {content: JSON.stringify({facts: [wholeFact], missing: []})}};
    const whole = await answerQuestion(question);
    assert.equal(whole.sources[0].quote, entire);

    response = {message: {content: '{"facts":[],"missing":[]}'}};
    const empty = await answerQuestion(question);
    assert.equal(empty.answer, "В найденных сообщениях нет подтверждения для ответа.");
    assert.deepEqual(empty.sources, []);

    response = {done_reason: "length"};
    await assert.rejects(answerQuestion(question), {status: 502, message: /лимит токенов/});
    response = {message: {content: "invalid"}};
    await assert.rejects(answerQuestion(question), {status: 502, message: /разобрать ответ/});
});
